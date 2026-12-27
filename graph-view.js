// The graph on the screen (docs/graph.md): drawing, moving around, finding, settings and the list of the same notes.
import { around, buildGraph, byRank, cut, findNames, fitNames, namesWanted, radius, signature } from './graph.js';
import { escapeHTML } from './markdown.js';

const $ = selector => document.querySelector(selector), esc = value => escapeHTML(String(value ?? '')).replaceAll("'", '&#39;');
const DEFAULTS = { single: true, missing: true, names: 0, dot: 1, line: 1, distance: 1, depth: 1 }, RANGES = { names: [-2, 2], dot: [.5, 2.5], line: [.5, 3], distance: [.6, 2], depth: [1, 3] };
const clamp = (value, low, high) => Math.min(high, Math.max(low, value)), LONGEST = 150, NEAREST = 6;
const calm = matchMedia('(prefers-reduced-motion: reduce)');

/** Where the dots were last time. In a database of the app and not beside the notes, nor in the small store that also keeps unsaved text. */
const places = {
  open: () => new Promise((done, fail) => { const ask = indexedDB.open('folio-graph', 1); ask.onupgradeneeded = () => ask.result.createObjectStore('places'); ask.onsuccess = () => done(ask.result); ask.onerror = () => fail(ask.error); }),
  async use(mode, work) { try { const db = await this.open(); try { return await new Promise((done, fail) => { const ask = work(db.transaction('places', mode).objectStore('places')); ask.onsuccess = () => done(ask.result); ask.onerror = () => fail(ask.error); }); } finally { db.close(); } } catch { return null; } }, // Only a convenience: without it the graph is laid out anew.
  read(root) { return this.use('readonly', store => store.get(root)); },
  write(root, value) { return this.use('readwrite', store => store.put(value, root)); },
};

/** `app`: root(), notes(), index(), open(id), create(title, folder), toast(text). */
export function createGraph(app) {
  const box = $('#graph-view'), canvas = $('#graph'), ctx = canvas.getContext('2d', { alpha: false }), input = $('#graph-search');
  const worker = new Worker(new URL('./graph-worker.js', import.meta.url), { type: 'module' });
  let settings = { ...DEFAULTS }, root = null, whole = null, near = null, scene = null, ids = 0, width = 0, height = 0, ratio = 1, colors = {}, frame = 0, last = 0;
  let hover = -1, query = '', matches = [], match = -1, matched = new Set(), glow = 0, lit = -1, flight = null, press = null, listed = 100, loading = null;
  const widths = new Map(), measure = text => { let w = widths.get(text); if (w === undefined) { if (widths.size > 20000) widths.clear(); ctx.font = font(12); widths.set(text, w = ctx.measureText(text).width); } return w; }, font = size => `${size}px -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif`;

  // ── Settings ─────────────────────────────────────────────────────────────
  const settingsKey = () => 'folio-graph:' + root;
  function readSettings() { settings = { ...DEFAULTS }; try { const saved = JSON.parse(localStorage.getItem(settingsKey())) ?? {}; for (const [key, value] of Object.entries(DEFAULTS)) if (typeof saved[key] === typeof value) settings[key] = RANGES[key] ? clamp(saved[key], ...RANGES[key]) : saved[key]; } catch { /* Defaults. */ } showSettings(); }
  function keepSettings() { try { localStorage.setItem(settingsKey(), JSON.stringify(settings)); } catch { /* Only a preference. */ } }
  function showSettings() { for (const field of document.querySelectorAll('#graph-settings [data-graph]')) { const value = settings[field.dataset.graph]; if (field.type === 'checkbox') field.checked = value; else field.value = value; } for (const button of document.querySelectorAll('[data-depth]')) button.setAttribute('aria-pressed', String(Number(button.dataset.depth) === settings.depth)); }

  // ── A scene: the whole graph, or what is around one note ─────────────────
  /** Keeps the places of what is already there. A renamed note is still the same one. */
  function change(name, graph, old, { known = null, center = null, spread = settings.distance, was = old?.spread ?? spread } = {}) {
    const count = graph.nodes.length, next = { name, graph, id: ++ids, center, spread, sign: signature(graph), x: new Float32Array(count), y: new Float32Array(count), tx: new Float32Array(count), ty: new Float32Array(count), rank: byRank(graph), r: Float32Array.from(graph.nodes, node => radius(node.degree)), drawn: false, done: false, names: new Map(), view: old?.view ?? { x: 0, y: 0, scale: 0 }, fit: old?.fit ?? 0, moved: old?.moved ?? false, chosen: -1 };
    known ??= new Map();
    if (old?.drawn) { const before = new Map(); old.graph.nodes.forEach((node, i) => { const at = [old.tx[i], old.ty[i], node.linked]; known.set(node.key, at); if (node.note) before.set(node.note, i); }); graph.nodes.forEach(node => { const i = node.note && before.get(node.note); if (i !== undefined && i !== null) known.set(node.key, [old.tx[i], old.ty[i], old.graph.nodes[i].linked]); }); }
    graph.nodes.forEach((node, i) => { node.linked = graph.near[i].length > 0; const at = known.get(node.key); next.x[i] = at ? at[0] : NaN; next.y[i] = at ? at[1] : NaN; });
    if (old?.chosen >= 0) next.chosen = graph.nodes.findIndex(node => node.key === old.graph.nodes[old.chosen].key || (node.note && node.note === old.graph.nodes[old.chosen].note));
    worker.postMessage({ type: 'layout', name, id: next.id, keys: graph.nodes.map(node => node.key), links: Int32Array.from(graph.links.flat()), known, spread, was, root: center === null ? -1 : findCenter(graph, center) });
    return next;
  }
  const findCenter = (graph, center) => graph.nodes.findIndex(node => center.note ? node.note === center.note : node.key === center.key);
  worker.onmessage = ({ data }) => {
    const target = data.name === 'all' ? whole : near; if (!target || target.id !== data.id) return;
    const first = !target.drawn; if (calm.matches && !data.done && !press) return; // Only the finished picture, no swimming.
    target.tx = data.x; target.ty = data.y; target.done = data.done;
    for (let i = 0; i < data.x.length; i++) if (calm.matches || Number.isNaN(target.x[i])) { target.x[i] = data.x[i]; target.y[i] = data.y[i]; }
    target.drawn = true; if (data.done && !press) { measureFit(target); if (target === whole) keepPlaces(); } if (!target.moved || first) fit(target, false); if (target === scene) { showCount(); draw(); }
  };
  let keeping; function keepPlaces() { const { graph, tx, ty, spread } = whole, folder = root; clearTimeout(keeping); keeping = setTimeout(() => void places.write(folder, { version: 1, spread, keys: graph.nodes.map(node => node.key), linked: graph.nodes.map(node => node.linked), x: tx, y: ty }), 500); }

  /** Called whenever the graph is on the screen and notes may have changed. */
  async function show() {
    if (app.root() !== root) { root = app.root(); whole = near = scene = null; hover = -1; readSettings(); loading = places.read(root); }
    resize(); let known = null, was;
    if (loading) { const stored = await loading; loading = null; if (stored?.version === 1 && stored.keys?.length === stored.x?.length) { known = new Map(stored.keys.map((key, i) => [key, [stored.x[i], stored.y[i], stored.linked[i]]])); was = stored.spread; } } else if (whole === null) return; // Another call is reading them.
    const graph = buildGraph(app.notes(), app.index(), { missing: settings.missing });
    if (!whole || signature(graph) !== whole.sign || whole.spread !== settings.distance) whole = change('all', graph, whole, { known, was }); else { graph.nodes.forEach((node, i) => { node.linked = graph.near[i].length > 0; }); whole.graph = graph; }
    if (near) { const at = findCenter(whole.graph, near.center); if (at < 0) near = null; else { const part = around(whole.graph, at, settings.depth); if (signature(part) !== near.sign || near.spread !== settings.distance) near = change('one', part, near, { center: near.center }); else { near.graph.nodes.forEach((node, i) => { node.note = part.nodes[i].note; }); } } }
    scene = near ?? whole; hover = -1; search(false); showScope(); showCount(); draw();
  }
  /** `center` is `{ note }`, or `{ key }` for a name without a note. */
  async function near_(center, depth = settings.depth) {
    settings.depth = depth; keepSettings(); showSettings(); if (!whole) await show(); const at = findCenter(whole.graph, center); if (at < 0) return app.toast('그래프에서 노트를 찾지 못했습니다.');
    const same = near && findCenter(near.graph, center) >= 0 && findCenter(near.graph, near.center) === findCenter(near.graph, center); near = change('one', around(whole.graph, at, depth), same ? near : null, { center }); near.moved = false; scene = near; hover = -1; flight = null; clearSearch(); showScope(); showCount(); draw();
  }
  function leave() { near = null; scene = whole; hover = -1; flight = null; clearSearch(); showScope(); showCount(); draw(); canvas.focus({ preventScroll: true }); }

  // ── Where we look ────────────────────────────────────────────────────────
  const visible = (target, i) => settings.single || target.graph.nodes[i].linked || target.center !== null;
  function measureFit(target) {
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity; for (let i = 0; i < target.tx.length; i++) if (visible(target, i)) { x0 = Math.min(x0, target.tx[i]); x1 = Math.max(x1, target.tx[i]); y0 = Math.min(y0, target.ty[i]); y1 = Math.max(y1, target.ty[i]); }
    if (x0 === Infinity) x0 = x1 = y0 = y1 = 0; const scale = clamp(Math.min((width - 70) / Math.max(x1 - x0, 1), (height - 130) / Math.max(y1 - y0, 1)), .004, target.center !== null ? 1.5 : 1.2); target.fit = scale; return { x: (x0 + x1) / 2, y: (y0 + y1) / 2 - 12 / scale, scale };
  }
  function fit(target = scene, fly = true) { if (!target || !width) return; const to = measureFit(target); target.moved = false; if (fly && target === scene) flyTo(to); else if (!flight || target !== scene) target.view = to; else flight.to = to; }
  function flyTo(to, time = 260) { if (calm.matches || !scene.view.scale) { scene.view = to; flight = null; } else flight = { from: { ...scene.view }, to, start: performance.now(), time }; draw(); }
  const toScreen = (x, y) => [(x - scene.view.x) * scene.view.scale + width / 2, (y - scene.view.y) * scene.view.scale + height / 2], toWorld = (sx, sy) => [(sx - width / 2) / scene.view.scale + scene.view.x, (sy - height / 2) / scene.view.scale + scene.view.y];
  /** The point under the pointer stays under it. */
  function zoom(factor, sx = width / 2, sy = height / 2, fly = false) {
    if (!scene?.drawn) return; const from = flight && fly ? flight.to : scene.view, scale = clamp(from.scale * factor, Math.min(scene.fit * .4, .05), 8), wx = (sx - width / 2) / from.scale + from.x, wy = (sy - height / 2) / from.scale + from.y, to = { x: wx - (sx - width / 2) / scale, y: wy - (sy - height / 2) / scale, scale };
    scene.moved = true; if (fly) flyTo(to, 140); else { flight = null; scene.view = to; draw(); }
  }
  function pan(dx, dy, fly = false) { if (!scene?.drawn) return; const from = flight && fly ? flight.to : scene.view, to = { ...from, x: from.x + dx / from.scale, y: from.y + dy / from.scale }; scene.moved = true; if (fly) flyTo(to, 120); else { flight = null; scene.view = to; draw(); } }
  /** The dots grow more slowly than the distances, so that zooming in gives room. */
  const size = i => Math.max(scene.r[i] * Math.sqrt(scene.view.scale) * settings.dot, .7);
  function hit(sx, sy) { if (!scene?.drawn) return -1; let best = -1, least = Infinity; for (let i = 0; i < scene.x.length; i++) { if (!visible(scene, i)) continue; const dx = (scene.x[i] - scene.view.x) * scene.view.scale + width / 2 - sx, dy = (scene.y[i] - scene.view.y) * scene.view.scale + height / 2 - sy, away = Math.sqrt(dx * dx + dy * dy) - size(i); if (away < NEAREST && away < least) { least = away; best = i; } } return best; }

  // ── Drawing ──────────────────────────────────────────────────────────────
  function readColors() { const style = getComputedStyle(document.body), of = name => style.getPropertyValue('--' + name).trim(); colors = { back: of('graph-back'), dot: of('graph-dot'), single: of('graph-single'), missing: of('graph-missing'), line: of('graph-line'), ink: of('ink'), accent: of('accent') }; }
  function resize() { const area = canvas.parentElement.getBoundingClientRect(), next = devicePixelRatio || 1; if (!area.width || (area.width === width && area.height === height && ratio === next)) return; width = area.width; height = area.height; ratio = next; panels = null; canvas.width = Math.round(width * ratio); canvas.height = Math.round(height * ratio); if (scene?.drawn && !scene.moved) fit(scene, false); else if (scene?.drawn) { const view = scene.view; measureFit(scene); scene.view = view; } draw(); }
  /** Where boxes lie over the picture. Read again when one of them changes, not in each frame. */
  const over = ['#graph-scope', '#graph-find', '#graph-tools', '#graph-settings', '#graph-list', '#graph-card', '#graph-foot', '#graph-zoom'].map(id => $(id)); let panels = null;
  function readPanels() { const area = canvas.getBoundingClientRect(); return over.map(item => item.getBoundingClientRect()).filter(box => box.width).map(box => [box.left - area.left, box.right - area.left, box.top - area.top, box.bottom - area.top]); }
  const watch = new ResizeObserver(() => { panels = null; draw(); }); for (const item of over) watch.observe(item);
  const draw = () => { if (!frame && !box.hidden) frame = requestAnimationFrame(paint); };
  function dots(list, color, alpha, grow = 0) {
    if (!alpha || !list.length) return; ctx.globalAlpha = alpha; ctx.fillStyle = color; ctx.beginPath();
    for (const i of list) { const r = size(i) + grow, x = (scene.x[i] - scene.view.x) * scene.view.scale + width / 2, y = (scene.y[i] - scene.view.y) * scene.view.scale + height / 2; ctx.moveTo(x + r, y); ctx.arc(x, y, r, 0, 6.2832); } ctx.fill();
  }
  function lines(list, color, alpha, thick) {
    if (!alpha) return; ctx.globalAlpha = alpha; ctx.strokeStyle = color; ctx.lineWidth = thick; let batch = 0; ctx.beginPath(); const { x, y, view } = scene, s = view.scale, ox = width / 2 - view.x * s, oy = height / 2 - view.y * s;
    for (const [a, b] of list) { const ax = x[a] * s + ox, bx = x[b] * s + ox; if ((ax < 0 && bx < 0) || (ax > width && bx > width)) continue; const ay = y[a] * s + oy, by = y[b] * s + oy; if ((ay < 0 && by < 0) || (ay > height && by > height)) continue; ctx.moveTo(ax, ay); ctx.lineTo(bx, by); if (++batch === 400) { ctx.stroke(); ctx.beginPath(); batch = 0; } } ctx.stroke();
  }
  function paint(now) {
    frame = 0; if (box.hidden || !scene || !width) return; const passed = Math.min(now - last, 50); last = now; let again = false;
    ctx.setTransform(ratio, 0, 0, ratio, 0, 0); ctx.globalAlpha = 1; ctx.fillStyle = colors.back; ctx.fillRect(0, 0, width, height); if (!scene.drawn) return;
    if (flight) { const t = clamp((performance.now() - flight.start) / flight.time, 0, 1), e = 1 - (1 - t) ** 3, { from, to } = flight, scale = from.scale * (to.scale / from.scale) ** e, k = Math.abs(to.scale - from.scale) < 1e-9 ? e : (1 / from.scale - 1 / scale) / (1 / from.scale - 1 / to.scale); scene.view = { scale, x: from.x + (to.x - from.x) * k, y: from.y + (to.y - from.y) * k }; if (t < 1) again = true; else { scene.view = to; flight = null; } }
    const { x, y, tx, ty, graph, view } = scene, step = 1 - Math.exp(-passed / 55); let moving = false; for (let i = 0; i < x.length; i++) { const dx = tx[i] - x[i], dy = ty[i] - y[i]; if (dx * dx + dy * dy > .25 / view.scale / view.scale * .1) { x[i] += dx * step; y[i] += dy * step; moving = true; } else { x[i] = tx[i]; y[i] = ty[i]; } } again ||= moving;
    const focus = press?.node >= 0 ? press.node : hover >= 0 ? hover : scene.chosen, aim = focus >= 0 || matched.size ? 1 : 0; if (focus >= 0) lit = focus; if (glow !== aim) { glow = calm.matches ? aim : clamp(glow + Math.sign(aim - glow) * passed / 110, 0, 1); again ||= glow !== aim; }
    const quiet = 1 - glow * .82, held = glow > 0 && lit >= 0 && lit < graph.nodes.length && (focus >= 0 || !matched.size) ? lit : -1, thick = Math.max(.45, Math.min(1.1, .55 * Math.sqrt(view.scale / .35))) * settings.line;
    lines(graph.links, colors.line, 1 - glow * .7, thick);
    const linked = [], single = [], missing = [], bright = []; const by = new Set(held >= 0 ? [held, ...graph.near[held]] : []);
    for (let i = 0; i < x.length; i++) { const node = graph.nodes[i]; if (!node.linked && !visible(scene, i)) continue; const sx = (x[i] - view.x) * view.scale + width / 2, sy = (y[i] - view.y) * view.scale + height / 2; if (sx < -30 || sy < -30 || sx > width + 30 || sy > height + 30) continue; if (by.has(i) || matched.has(i)) bright.push(i); (node.note ? node.linked ? linked : single : missing).push(i); }
    dots(single, colors.single, quiet); dots(missing, colors.missing, quiet); dots(linked, colors.dot, quiet);
    if (held >= 0) { lines(graph.near[held].map(j => [held, j]), colors.accent, glow * clamp(45 / graph.near[held].length, .35, 1), thick * 1.5); }
    if (bright.length) { dots(bright.filter(i => graph.nodes[i].note && !matched.has(i)), colors.dot, glow); dots(bright.filter(i => !graph.nodes[i].note && !matched.has(i)), colors.missing, glow); dots(bright.filter(i => matched.has(i)), colors.accent, glow, 1); }
    const marks = [held, scene.center !== null && scene.graph === graph ? findCenter(graph, scene.center) : -1].filter((i, k, all) => i >= 0 && all.indexOf(i) === k); if (marks.length) { dots(marks, colors.back, 1, 2); dots(marks, colors.accent, 1, held >= 0 ? .6 : 0); }
    if (scene.chosen >= 0 && visible(scene, scene.chosen)) { const [sx, sy] = toScreen(x[scene.chosen], y[scene.chosen]); ctx.globalAlpha = 1; ctx.strokeStyle = colors.accent; ctx.lineWidth = 1.5; ctx.beginPath(); ctx.arc(sx, sy, size(scene.chosen) + 5, 0, 6.2832); ctx.stroke(); }
    again = names(passed, held, by) || again; if (!scene.done && !calm.matches) again = true; ctx.globalAlpha = 1; if (again) draw();
  }
  /** Names in the order of their rank, each only where it touches no other. */
  function names(passed, held, by) {
    const { graph, view, rank, x, y } = scene, text = clamp(11.5 * (view.scale / .5) ** .2, 11, 14), most = graph.nodes.length <= 150 ? Infinity : namesWanted(view.scale / scene.fit, 2 ** settings.names), items = [], who = []; let k = 0;
    const add = (i, long = false) => { const [sx, sy] = toScreen(x[i], y[i]); if (sx < -90 || sx > width + 90 || sy < -30 || sy > height + 20) return; const title = long ? graph.nodes[i].title : cut(graph.nodes[i].title, LONGEST, measure); items.push({ x: sx, y: sy, r: size(i) + (i === scene.chosen ? 6 : 0), width: measure(title) * text / 12 }); who.push([i, title]); };
    const first = held >= 0 ? [held, ...[...graph.near[held]].sort((a, b) => graph.nodes[b].degree - graph.nodes[a].degree).slice(0, 30)] : [...matched].slice(0, 200); for (const i of first) add(i, i === held);
    if (held < 0 || glow < 1) for (const i of rank) { if (k++ >= most || items.length > 700) break; if (first.includes(i) || !visible(scene, i)) continue; add(i); }
    const fits = new Map(fitNames(items, { height: text + 3, boxes: panels ??= readPanels() }).map(n => [who[n][0], [items[n], who[n][1]]])); let again = false; ctx.textAlign = 'center'; ctx.textBaseline = 'top'; ctx.font = font(text); ctx.lineJoin = 'round';
    for (const i of fits.keys()) if (!scene.names.has(i)) scene.names.set(i, calm.matches || scene.names.size === 0 ? 1 : 0);
    for (const [i, was] of [...scene.names].sort((a, b) => (a[0] === held) - (b[0] === held))) { // The one under the pointer on top
      const there = fits.get(i); let alpha = clamp(was + (there ? 1 : -1) * (calm.matches ? 1 : passed / 140), 0, 1); if (!there) alpha = 0; if (alpha <= 0 && !there) { scene.names.delete(i); continue; } scene.names.set(i, alpha); if (alpha < 1) again = true;
      const [item, title] = there, strong = by.has(i) || matched.has(i); ctx.globalAlpha = alpha * (strong ? 1 : (1 - glow * .9) * (graph.nodes[i].note ? 1 : .65)); if (ctx.globalAlpha < .03) continue; const top = item.y + item.r + 4;
      ctx.strokeStyle = colors.back; ctx.lineWidth = 3; ctx.strokeText(title, item.x, top); ctx.fillStyle = i === held ? colors.accent : colors.ink; ctx.fillText(title, item.x, top);
    }
    return again;
  }

  // ── Words around the picture ─────────────────────────────────────────────
  function showCount() { const { nodes, links } = scene.graph, notes = nodes.filter(node => node.note).length, number = value => value.toLocaleString('ko-KR'); $('#graph-count').textContent = nodes.length ? `노트 ${number(notes)}개 · 연결 ${number(links.length)}개${scene.done ? '' : ' · 배치하는 중'}${app.incomplete() ? ` · ${app.incomplete()}` : ''}` : app.incomplete(); $('#graph-empty').hidden = nodes.length > 0; if (!$('#graph-list').hidden) showList(); }
  function showScope() { $('#graph-scope').hidden = !near; if (near) { const i = findCenter(near.graph, near.center); $('#graph-center').textContent = near.graph.nodes[i]?.title ?? ''; } showCard(); }
  function showCard() {
    const node = scene && scene.graph.nodes[scene.chosen]; $('#graph-card').hidden = !node; if (!node) return;
    $('#graph-card b').textContent = node.title; $('#graph-card span').textContent = node.note ? `${node.note.folder ? node.note.folder + ' · ' : ''}연결 ${node.degree}개` : '아직 없는 노트'; $('#graph-open').textContent = node.note ? '노트 열기' : '노트 만들기'; $('#graph-near').hidden = !node.degree || (near && findCenter(near.graph, near.center) === scene.chosen);
  }
  function choose(i) { if (!scene) return; scene.chosen = i; showCard(); draw(); }
  function openNode(i) { const node = scene?.graph.nodes[i]; if (!node) return; if (node.note) { hover = -1; void app.open(node.note.id); } else if (scene.chosen !== i) choose(i); else void app.create(node.target, node.from); }
  const centerOf = node => node.note ? { note: node.note } : { key: node.key };

  /** The same notes as text: those that match, or all by their number of links. */
  function showList() {
    const items = (query ? matches : scene.rank).filter(i => visible(scene, i));
    $('#graph-list ul').innerHTML = items.slice(0, listed).map(i => { const node = scene.graph.nodes[i]; return `<li><button data-open="${i}">${esc(node.title)}<small>${node.note ? `연결 ${node.degree}개` : '아직 없는 노트'}</small></button>${node.degree ? `<button data-around="${i}" aria-label="${esc(node.title)} 주변 보기" title="주변 보기">◎</button>` : ''}</li>`; }).join('') || '<li class="quiet">노트가 없습니다.</li>';
    $('#graph-list-more').hidden = items.length <= listed; $('#graph-list-more').textContent = `${(items.length - listed).toLocaleString('ko-KR')}개 더 보기`;
  }

  // ── Finding ──────────────────────────────────────────────────────────────
  function search(reset = true) {
    query = input.value.trim(); const before = scene?.graph.nodes[matches[match]]?.key; matches = query && scene ? findNames(scene.graph, query).filter(i => visible(scene, i)) : []; matched = new Set(matches); match = reset ? -1 : matches.findIndex(i => scene.graph.nodes[i].key === before); if (reset) { listed = 100; if (scene) { scene.chosen = -1; showCard(); } }
    showFound(); if (scene && !$('#graph-list').hidden) showList(); draw();
  }
  function showFound() { $('#graph-found').textContent = !query ? '' : !matches.length ? '없음' : match < 0 ? `${matches.length}개` : `${match + 1}/${matches.length}`; }
  function clearSearch() { input.value = ''; search(); }
  function nextMatch(step) { if (!matches.length) return; match = (match + step + matches.length) % matches.length; if (match < 0) match = matches.length - 1; const i = matches[match]; choose(i); showFound(); scene.moved = true; flyTo({ x: scene.tx[i], y: scene.ty[i], scale: Math.max(scene.view.scale, Math.min(.7, scene.fit * 7)) }, 380); }

  // ── Hand and keys ────────────────────────────────────────────────────────
  const at = event => { const area = canvas.getBoundingClientRect(); return [event.clientX - area.left, event.clientY - area.top]; };
  const point = i => { if (i === hover) return; hover = i; canvas.style.cursor = i >= 0 ? 'pointer' : ''; canvas.title = ''; draw(); };
  canvas.addEventListener('pointerdown', event => { if (event.button || !scene?.drawn) return; const [sx, sy] = at(event); canvas.setPointerCapture(event.pointerId); press = { sx, sy, lx: sx, ly: sy, node: hit(sx, sy), moved: false }; flight = null; });
  canvas.addEventListener('pointermove', event => {
    const [sx, sy] = at(event); if (!press) return point(hit(sx, sy)); if (!press.moved && Math.hypot(sx - press.sx, sy - press.sy) < 4) return;
    if (!press.moved && press.node < 0) canvas.style.cursor = 'grabbing'; press.moved = true; const i = press.node;
    if (i >= 0) { const [x, y] = toWorld(sx, sy); scene.x[i] = scene.tx[i] = x; scene.y[i] = scene.ty[i] = y; scene.moved = true; if (!calm.matches) worker.postMessage({ type: 'drag', name: scene.name, id: scene.id, i, x, y }); draw(); } else pan(press.lx - sx, press.ly - sy); press.lx = sx; press.ly = sy;
  });
  const lift = event => { if (!press) return; const { node, moved } = press; press = null; canvas.style.cursor = ''; if (moved && node >= 0) { worker.postMessage({ type: 'drop', name: scene.name }); if (scene === whole) keepPlaces(); } if (!moved && event.type === 'pointerup') { if (node >= 0) openNode(node); else if (scene.chosen >= 0) choose(-1); } const [sx, sy] = at(event); hover = -2; point(event.type === 'pointerup' && !document.querySelector('dialog[open]') ? hit(sx, sy) : -1); };
  canvas.addEventListener('pointerup', lift); canvas.addEventListener('pointercancel', lift); canvas.addEventListener('pointerleave', () => { if (!press) point(-1); });
  canvas.addEventListener('contextmenu', event => { event.preventDefault(); const i = hit(...at(event)); choose(i); if (i >= 0) $('#graph-near').hidden ? $('#graph-open').focus() : $('#graph-near').focus(); });
  canvas.addEventListener('wheel', event => { event.preventDefault(); const lines_ = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? 400 : 1, by = clamp(event.deltaY * lines_, -240, 240); zoom(Math.exp(-by * (event.ctrlKey ? .012 : .0022)), ...at(event)); }, { passive: false });
  canvas.addEventListener('keydown', event => {
    if (event.metaKey || event.ctrlKey || event.altKey) return; const far = event.shiftKey ? 240 : 80;
    const work = { ArrowLeft: () => pan(-far, 0, true), ArrowRight: () => pan(far, 0, true), ArrowUp: () => pan(0, -far, true), ArrowDown: () => pan(0, far, true), '+': () => zoom(event.shiftKey && event.code !== 'Equal' ? 2 : 1.35, undefined, undefined, true), '=': () => zoom(1.35, undefined, undefined, true), '-': () => zoom(1 / 1.35, undefined, undefined, true), _: () => zoom(1 / 2, undefined, undefined, true), 0: () => fit(), Enter: () => { if (scene?.chosen >= 0) openNode(scene.chosen); }, Escape: () => { if (scene?.chosen >= 0 || query) { clearSearch(); choose(-1); } else if (near) leave(); } }[event.key]; if (work) { event.preventDefault(); work(); }
  });
  input.addEventListener('input', () => search()); input.addEventListener('keydown', event => { if (event.isComposing || event.keyCode === 229) return; if (event.key === 'Enter') { event.preventDefault(); nextMatch(event.shiftKey ? -1 : 1); } if (event.key === 'Escape') { event.preventDefault(); clearSearch(); canvas.focus({ preventScroll: true }); } });
  $('#graph-in').addEventListener('click', () => zoom(1.5, undefined, undefined, true)); $('#graph-out').addEventListener('click', () => zoom(1 / 1.5, undefined, undefined, true)); $('#graph-fit').addEventListener('click', () => fit());
  const toggle = (button, panel, work) => $(button).addEventListener('click', () => { const open = $(panel).hidden; for (const [b, p] of [['#graph-set', '#graph-settings'], ['#graph-text', '#graph-list']]) { $(p).hidden = p !== panel || !open; $(b).setAttribute('aria-expanded', String(!$(p).hidden)); } if (open) work?.(); });
  toggle('#graph-set', '#graph-settings'); toggle('#graph-text', '#graph-list', () => { listed = 100; showList(); });
  $('#graph-settings').addEventListener('input', event => { const field = event.target, name = field.dataset.graph; if (!name) return; settings[name] = field.type === 'checkbox' ? field.checked : Number(field.value); keepSettings(); if (name === 'single') { search(false); fit(); showCount(); } else if (name === 'missing' || name === 'distance') { for (const one of [whole, near]) if (one) one.moved &&= name === 'missing'; void show(); } else draw(); });
  $('#graph-reset').addEventListener('click', () => { settings = { ...DEFAULTS, depth: settings.depth }; keepSettings(); showSettings(); for (const one of [whole, near]) if (one) one.moved = false; void show().then(() => fit()); });
  $('#graph-all').addEventListener('click', leave); $('#graph-scope').addEventListener('click', event => { const depth = Number(event.target.dataset.depth); if (depth && near) void near_(near.center, depth); });
  $('#graph-open').addEventListener('click', () => openNode(scene.chosen)); $('#graph-near').addEventListener('click', () => void near_(centerOf(scene.graph.nodes[scene.chosen]))); $('#graph-unchoose').addEventListener('click', () => { choose(-1); canvas.focus({ preventScroll: true }); });
  $('#graph-list').addEventListener('click', event => { const button = event.target.closest('button'); if (!button) return; if (button.id === 'graph-list-more') { listed += 200; return showList(); } if (button.dataset.open) openNode(Number(button.dataset.open)); if (button.dataset.around) void near_(centerOf(scene.graph.nodes[button.dataset.around])); });
  new ResizeObserver(() => { if (!box.hidden) resize(); }).observe(canvas.parentElement); new MutationObserver(() => { readColors(); draw(); }).observe(document.body, { attributes: true, attributeFilter: ['class'] }); readColors();

  return { show, around: note => near_({ note }), focus: () => canvas.focus({ preventScroll: true }), /** For the tests: where a note is on the screen. */ find(title) { const i = scene?.graph.nodes.findIndex(node => node.title === title) ?? -1; if (i < 0) return null; const [x, y] = toScreen(scene.x[i], scene.y[i]); return { x, y, r: size(i), degree: scene.graph.nodes[i].degree }; }, get state() { return scene && { done: scene.done, drawn: scene.drawn, view: { ...scene.view }, fit: scene.fit, names: [...scene.names.keys()].map(i => scene.graph.nodes[i].title), hover: scene.graph.nodes[hover]?.title ?? null, lit: glow, chosen: scene.graph.nodes[scene.chosen]?.title ?? null, nodes: scene.graph.nodes.length, links: scene.graph.links.length, near: Boolean(near) }; } };
}
