// Where the dots of the graph stand (docs/graph.md). Runs in a worker; pure numbers, so it is tested without a screen.
//
// Each group of linked notes is laid out by itself: links pull, dots push. Then the groups are put next to each other,
// the largest in the middle, and the notes without a link lie around them. So groups never run into each other, and a
// change in one group leaves all others where they are.

export const LINK = 100;        // Usual length of a link
const PUSH = .09 * LINK * LINK, REACH = (LINK * 9) ** 2, GAP = 75, DOT = 58; // Room around a group, and between two notes without a link
const GOLDEN = Math.PI * (3 - Math.sqrt(5));

/** A number from 0 to 1 that only depends on the key, so the same folder always gives the same picture. */
function chance(key) { let h = 2166136261; for (let i = 0; i < key.length; i++) h = Math.imul(h ^ key.charCodeAt(i), 16777619); h ^= h >>> 15; h = Math.imul(h, 2246822507); h ^= h >>> 13; return (h >>> 0) / 4294967296; }

/** Groups of linked nodes, largest first. Nodes without a link are not in any. */
export function groups(count, links) {
  const up = Int32Array.from({ length: count }, (_, i) => i), top = i => { while (up[i] !== i) { up[i] = up[up[i]]; i = up[i]; } return i; };
  for (const [a, b] of links) { const x = top(a), y = top(b); if (x !== y) up[Math.max(x, y)] = Math.min(x, y); }
  const found = new Map(), linked = new Uint8Array(count); for (const [a, b] of links) linked[a] = linked[b] = 1;
  for (let i = 0; i < count; i++) if (linked[i]) { const t = top(i), list = found.get(t); if (list) list.push(i); else found.set(t, [i]); }
  return [...found.values()].sort((a, b) => b.length - a.length || a[0] - b[0]);
}

/** The forces inside one group. Positions are relative to the group while it is laid out, and moved afterwards. */
export class Forces {
  /** `x`, `y`: where the dots start. `links` are pairs of numbers within the group. `roomy`: few notes, all with their names. */
  constructor(x, y, links, roomy = false) {
    const n = this.n = x.length; this.x = x; this.y = y; this.vx = new Float64Array(n); this.vy = new Float64Array(n); this.links = links; this.alpha = 1; this.held = -1;
    const degree = new Uint32Array(n); for (const [a, b] of links) { degree[a]++; degree[b]++; }
    this.a = Int32Array.from(links, link => link[0]); this.b = Int32Array.from(links, link => link[1]);
    this.pull = Float64Array.from(links, ([a, b]) => Math.min(degree[a], degree[b]) ** -.6); this.share = Float64Array.from(links, ([a, b]) => degree[a] / (degree[a] + degree[b]));
    // What only hangs on a hub stays close to it like the rays of a star, and hubs keep away from each other.
    this.long = Float64Array.from(links, ([a, b]) => { const least = Math.min(degree[a], degree[b]), most = Math.max(degree[a], degree[b]); return LINK * (roomy ? least === 1 ? 1.35 : 1.7 : least === 1 ? .72 : most > 5 ? 1.45 : 1); });
    this.weight = Float64Array.from(degree, d => 1 + Math.min(d, 60) / 25);
    this.wide = n > 1500 ? 2.3 : roomy ? 1.75 : 1; this.room = Float64Array.from(degree, d => Math.min(21 + 1.6 * Math.sqrt(d), 42) * this.wide); this.table = new Int32Array(1 << Math.ceil(Math.log2(n * 2 + 16))); this.after = new Int32Array(n);
    this.middle = n > 1500 ? .02 : n > 40 ? .035 : .02;
    const cells = 2 * n + 64; this.child = new Int32Array(cells * 4); this.mass = new Float64Array(cells); this.mx = new Float64Array(cells); this.my = new Float64Array(cells); this.next = new Int32Array(n); this.stack = new Int32Array(4096); this.sizes = new Float64Array(4096);
  }
  /** One step. Dots far away push together as one (Barnes and Hut), so 6,000 dots take milliseconds. */
  step(decay = .0228) {
    const { n, x, y, vx, vy, a, b, pull, long, share, alpha } = this;
    for (let k = 0; k < a.length; k++) {
      const i = a[k], j = b[k]; let dx = x[j] + vx[j] - x[i] - vx[i] || 1e-3, dy = y[j] + vy[j] - y[i] - vy[i] || 1e-3; const length = Math.sqrt(dx * dx + dy * dy), f = (length - long[k]) / length * alpha * pull[k]; dx *= f; dy *= f;
      vx[j] -= dx * share[k]; vy[j] -= dy * share[k]; vx[i] += dx * (1 - share[k]); vy[i] += dy * (1 - share[k]);
    }
    this.push(alpha);
    for (let i = 0; i < n; i++) {
      if (i === this.held) { vx[i] = vy[i] = 0; x[i] = this.hx; y[i] = this.hy; continue; }
      vx[i] = (vx[i] - x[i] * this.middle * alpha) * .6; vy[i] = (vy[i] - y[i] * this.middle * alpha) * .6; x[i] += vx[i]; y[i] += vy[i];
    }
    this.part(); this.alpha += ((this.held >= 0 ? .25 : 0) - this.alpha) * decay;
  }
  push(alpha) {
    const { n, x, y, vx, vy, weight, child, mass, mx, my, next, stack, sizes } = this;
    if (n < 90) { for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++) { const dx = x[j] - x[i] || 1e-3, dy = y[j] - y[i] || 1e-3, d = Math.max(dx * dx + dy * dy, 25), f = d > REACH ? 0 : PUSH * alpha / d; vx[i] -= dx * f * weight[j]; vy[i] -= dy * f * weight[j]; vx[j] += dx * f * weight[i]; vy[j] += dy * f * weight[i]; } return; }
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity; for (let i = 0; i < n; i++) { if (x[i] < x0) x0 = x[i]; if (x[i] > x1) x1 = x[i]; if (y[i] < y0) y0 = y[i]; if (y[i] > y1) y1 = y[i]; }
    const size = Math.max(x1 - x0, y1 - y0, 1) * 1.0001; let used = 1; child.fill(0, 0, 4); next.fill(-1);
    // child: 0 nothing, > 0 a cell, < 0 the dot -(value + 1)
    for (let i = 0; i < n; i++) {
      let cell = 0, half = size / 2, cx = x0 + half, cy = y0 + half;
      for (let deep = 0; ; deep++) {
        const right = x[i] >= cx ? 1 : 0, low = y[i] >= cy ? 1 : 0, slot = cell * 4 + right + 2 * low, there = child[slot]; half /= 2; cx += right ? half : -half; cy += low ? half : -half;
        if (!there) { child[slot] = -(i + 1); break; }
        if (there > 0) { cell = there; continue; }
        const other = -there - 1; if (deep > 40 || used >= mass.length - 1) { next[i] = next[other]; next[other] = i; break; } // On the same spot
        const made = used++; child.fill(0, made * 4, made * 4 + 4); child[slot] = made; child[made * 4 + (x[other] >= cx ? 1 : 0) + 2 * (y[other] >= cy ? 1 : 0)] = there; cell = made;
      }
    }
    for (let cell = used - 1; cell >= 0; cell--) { // Children always have a higher number.
      let m = 0, sx = 0, sy = 0; for (let k = cell * 4; k < cell * 4 + 4; k++) { const c = child[k]; if (c > 0) { m += mass[c]; sx += mx[c] * mass[c]; sy += my[c] * mass[c]; } else for (let i = -c - 1; i >= 0; i = next[i]) { m += weight[i]; sx += x[i] * weight[i]; sy += y[i] * weight[i]; } }
      mass[cell] = m; mx[cell] = m ? sx / m : 0; my[cell] = m ? sy / m : 0;
    }
    for (let i = 0; i < n; i++) {
      const px = x[i], py = y[i]; let fx = 0, fy = 0, depth = 0; stack[depth] = 0; sizes[depth++] = size;
      while (depth) {
        const cell = stack[--depth], wide = sizes[depth], dx = mx[cell] - px, dy = my[cell] - py, d = dx * dx + dy * dy;
        if (d > REACH && Math.sqrt(d) - wide * 1.5 > LINK * 9) continue; // Far parts of a group do not push each other away.
        if (wide * wide < d * 1.1) { const f = mass[cell] / d; fx -= dx * f; fy -= dy * f; continue; }
        for (let k = cell * 4; k < cell * 4 + 4; k++) { const c = child[k]; if (c > 0) { stack[depth] = c; sizes[depth++] = wide / 2; } else for (let j = -c - 1; j >= 0; j = next[j]) if (j !== i) { const ex = x[j] - px || 1e-3, ey = y[j] - py || 1e-3, f = weight[j] / Math.max(ex * ex + ey * ey, 25); fx -= ex * f; fy -= ey * f; } }
      }
      vx[i] += fx * PUSH * alpha; vy[i] += fy * PUSH * alpha;
    }
  }
  /** No two dots on top of each other: those that touch move apart, whatever pulls at them. */
  part() {
    const { n, x, y, room, table, after, held } = this, WIDE = 84 * this.wide, mask = table.length - 1, slot = (cx, cy) => (Math.imul(cx, 73856093) ^ Math.imul(cy, 19349663)) & mask; table.fill(-1);
    for (let i = 0; i < n; i++) {
      const cx = Math.floor(x[i] / WIDE), cy = Math.floor(y[i] / WIDE);
      for (let gx = cx - 1; gx <= cx + 1; gx++) for (let gy = cy - 1; gy <= cy + 1; gy++) for (let j = table[slot(gx, gy)]; j >= 0; j = after[j]) {
        const least = room[i] + room[j], dx = x[j] - x[i] || 1e-3, dy = y[j] - y[i] || 1e-3, d = dx * dx + dy * dy; if (d >= least * least) continue;
        const length = Math.sqrt(d), f = (least - length) / length * .35, share = i === held ? 0 : j === held ? 1 : room[j] / least; x[i] -= dx * f * share; y[i] -= dy * f * share; x[j] += dx * f * (1 - share); y[j] += dy * f * (1 - share);
      }
      const s = slot(cx, cy); after[i] = table[s]; table[s] = i;
    }
  }
  hold(i, x, y) { this.held = i; this.hx = x; this.hy = y; if (this.alpha < .25) this.alpha = .25; }
  release() { this.held = -1; }
}

/** A first guess without crossings: the hub in the middle, and what hangs on each note in a slice as wide as it needs. */
export function branches(count, links, keys, middle = -1) {
  const near = Array.from({ length: count }, () => []); for (const [a, b] of links) { near[a].push(b); near[b].push(a); }
  let root = 0; for (let i = 1; i < count; i++) if (near[i].length > near[root].length) root = i; if (middle >= 0) root = middle;
  const parent = new Int32Array(count).fill(-1), order = [root], deep = new Int32Array(count); parent[root] = root; for (let k = 0; k < order.length; k++) for (const j of near[order[k]]) if (parent[j] < 0) { parent[j] = order[k]; deep[j] = deep[order[k]] + 1; order.push(j); }
  const leaves = new Float64Array(count); for (let k = count - 1; k > 0; k--) { const i = order[k]; if (!leaves[i]) leaves[i] = 1; leaves[parent[i]] += leaves[i]; }
  const x = new Float64Array(count), y = new Float64Array(count), from = new Float64Array(count); from[root] = chance(keys[root]) * 2 * Math.PI; const all = Math.max(leaves[root], 1);
  for (let k = 1; k < order.length; k++) { const i = order[k], p = parent[i], wide = leaves[i] / all * 2 * Math.PI, angle = from[p] + wide / 2, r = LINK * (count > 1500 ? 1.6 : .7) * deep[i] * (.92 + .16 * chance(keys[i])); from[i] = from[p]; from[p] += wide; x[i] = Math.cos(angle) * r; y[i] = Math.sin(angle) * r; }
  return { x, y };
}

/** Long branches of a large group come nearer, so that they do not make everything else small. */
function drawIn({ n, x, y }) {
  let cx = 0, cy = 0; for (let i = 0; i < n; i++) { cx += x[i] / n; cy += y[i] / n; } const far = Float64Array.from(x, (_, i) => Math.hypot(x[i] - cx, y[i] - cy)), edge = far.slice().sort()[Math.floor(n * .93)];
  for (let i = 0; i < n; i++) if (far[i] > edge) { const f = (edge + (far[i] - edge) * .4) / far[i]; x[i] = cx + (x[i] - cx) * f; y[i] = cy + (y[i] - cy) * f; }
}

const CELL = 50;
/** Which places are taken, in squares. */
class Places {
  constructor() { this.taken = new Set(); }
  key(x, y) { return Math.floor(x / CELL) * 1e5 + Math.floor(y / CELL); }
  add(x, y, room) { const steps = Math.ceil(room / CELL); for (let i = -steps; i <= steps; i++) for (let j = -steps; j <= steps; j++) if (i * i + j * j <= steps * steps) this.taken.add(this.key(x + i * CELL, y + j * CELL)); }
  free(x, y) { return !this.taken.has(this.key(x, y)); }
}
/** Points of a group and of its links, so that no other group comes to lie on a line. */
function* outline({ x, y, links }) { const apart = x.length > 1500 ? CELL * 5 : CELL; for (let i = 0; i < x.length; i++) yield [x[i], y[i]]; for (const [a, b] of links) { const steps = Math.ceil(Math.hypot(x[b] - x[a], y[b] - y[a]) / apart); for (let k = 1; k < steps; k++) yield [x[a] + (x[b] - x[a]) * k / steps, y[a] + (y[b] - y[a]) * k / steps]; } }

/**
 * Lays out a graph. `keys[i]` names node `i`; `known` maps a key to `[x, y, linked]` from before. Notes that are known stay
 * where they are, as long as not too much has changed. `spread` stretches the links; `was` is what it was for `known`.
 * `root` is a node that has to be in the middle of its group.
 *
 *   const layout = new Layout(keys, links, { known, spread });
 *   while (layout.work(12)) …;     // milliseconds at a time
 *   layout.x, layout.y
 */
export class Layout {
  constructor(keys, links, { known = new Map(), spread = 1, was = spread, root = -1 } = {}) {
    this.keys = keys; this.links = links; this.spread = spread; this.was = was; this.root = root; const n = keys.length; this.x = new Float32Array(n); this.y = new Float32Array(n); this.group = new Int32Array(n).fill(-1); this.inside = new Int32Array(n);
    this.groups = groups(n, links).map((nodes, g) => { nodes.forEach((i, k) => { this.group[i] = g; this.inside[i] = k; }); return { nodes, links: [] }; });
    for (const [a, b] of links) this.groups[this.group[a]].links.push([this.inside[a], this.inside[b]]);
    const old = keys.reduce((sum, key) => sum + (known.has(key) ? 1 : 0), 0); this.fresh = old < n * .6; if (this.fresh) known = new Map();
    // A note that lost its last link goes out to the others without one, and one that got its first link comes in.
    known = new Map(known); keys.forEach((key, i) => { const at = known.get(key); if (at && Boolean(at[2]) !== this.group[i] >= 0) known.delete(key); });
    this.stay = Uint8Array.from(keys, key => known.has(key) && was === spread ? 1 : 0); keys.forEach((key, i) => { const at = known.get(key); if (at) { this.x[i] = at[0]; this.y[i] = at[1]; } });
    for (const group of this.groups) this.begin(group, known);
    this.waiting = this.groups.filter(group => group.forces); this.moving = null; if (!this.waiting.length) this.settle();
  }
  begin(group, known) {
    const { nodes, links } = group, keys = nodes.map(i => this.keys[i]), have = keys.filter(key => known.has(key)).length, s = this.was;
    if (have < nodes.length * .5) { const { x, y } = branches(nodes.length, links, keys, nodes.indexOf(this.root)); group.forces = new Forces(x, y, links, this.root >= 0); group.placed = false; return; }
    // Most of it is there already: new notes start beside a neighbour, and only a gentle push follows.
    let cx = 0, cy = 0; for (const key of keys) { const at = known.get(key); if (at) { cx += at[0] / have; cy += at[1] / have; } }
    const x = new Float64Array(nodes.length), y = new Float64Array(nodes.length), done = keys.map((key, k) => { const at = known.get(key); if (!at) return false; x[k] = (at[0] - cx) / s; y[k] = (at[1] - cy) / s; return true; }), near = nodes.map(() => []); for (const [a, b] of links) { near[a].push(b); near[b].push(a); }
    for (let left = done.filter(is => !is).length; left > 0;) { const k = done.findIndex((is, i) => !is && near[i].some(j => done[j])); const j = near[k].find(j => done[j]), angle = chance(keys[k]) * 2 * Math.PI; x[k] = x[j] + Math.cos(angle) * LINK * .8; y[k] = y[j] + Math.sin(angle) * LINK * .8; done[k] = true; left--; }
    group.placed = this.was === this.spread; group.cx = cx; group.cy = cy; group.x = x; group.y = y;
    const apart = links.some(([a, b]) => { const dx = x[a] - x[b], dy = y[a] - y[b]; return dx * dx + dy * dy > (LINK * 9) ** 2; });
    if (have < nodes.length || apart) { group.forces = new Forces(x, y, links, this.root >= 0); group.forces.alpha = apart ? .3 : .12; }
  }
  /** Goes on for some milliseconds. False when everything has its place. */
  work(time = 12, now = () => performance.now()) {
    const end = now() + time;
    while (this.waiting.length) {
      const group = this.waiting[0], { forces } = group, big = forces.n > 1500; do { forces.step(big ? .04 : .03); } while (forces.alpha > (big ? .012 : .02) && now() < end);
      if (forces.alpha > (big ? .012 : .02)) { this.arrange(); return true; } if (big && !group.placed) drawIn(forces); group.x = forces.x; group.y = forces.y; this.waiting.shift(); if (!this.waiting.length) this.settle(); else if (now() >= end) return true;
    }
    return false;
  }
  settle() { this.arrange(true); this.done = true; }
  /** Puts all groups side by side. Before the `last` time only once, so that nothing jumps while a large group still moves. */
  arrange(last = false) {
    const s = this.spread, places = new Places(), shapes = this.groups.map(group => ({ group, x: group.forces?.x ?? group.x, y: group.forces?.y ?? group.y, links: group.links }));
    if (!last && this.slots) { shapes.forEach(shape => this.write(shape)); return; } // While it moves, everything keeps its place.
    for (const shape of shapes) { let cx = 0, cy = 0; if (!shape.group.placed) { const n = shape.x.length; for (let i = 0; i < n; i++) { cx += shape.x[i] / n; cy += shape.y[i] / n; } for (let i = 0; i < n; i++) { shape.x[i] -= cx; shape.y[i] -= cy; } } }
    const put = shape => { const { cx, cy } = shape.group; for (const [px, py] of outline(shape)) places.add(px * s + cx, py * s + cy, shape.x.length > 30 && shape.x.length < 1500 ? GAP * 1.9 : GAP); };
    shapes.filter(shape => shape.group.placed).forEach(put); let tried = 0;
    for (const shape of shapes) {
      if (shape.group.placed) continue; const points = [...outline(shape)], start = chance(this.keys[shape.group.nodes[0]]) * 6.28; let step = Math.floor(tried * .4); // Smaller groups find their gap about where the last one did.
      for (; ; step++) { const r = 26 * Math.sqrt(step), angle = start + step * GOLDEN, cx = Math.cos(angle) * r, cy = Math.sin(angle) * r; if (points.every(([px, py]) => places.free(px * s + cx, py * s + cy))) { shape.group.cx = cx; shape.group.cy = cy; break; } if (step > 60000) { shape.group.cx = cx; shape.group.cy = cy; break; } }
      tried = step; put(shape); if (last) shape.group.placed = true;
    }
    shapes.forEach(shape => this.write(shape)); this.outside(places); this.slots = true;
  }
  write({ group, x, y }) { const { nodes, cx, cy } = group, s = this.spread; for (let k = 0; k < nodes.length; k++) { this.x[nodes[k]] = x[k] * s + cx; this.y[nodes[k]] = y[k] * s + cy; } }
  /** Notes without a link lie outside the groups, evenly spread. */
  outside(places) {
    const under = new Places(); for (let i = 0; i < this.keys.length; i++) if (this.group[i] >= 0) under.add(this.x[i], this.y[i], 0);
    for (let i = 0; i < this.keys.length; i++) if (this.group[i] < 0 && this.stay[i] && !under.free(this.x[i], this.y[i])) this.stay[i] = 0; // A group has come to lie there.
    const single = [], far = []; for (let i = 0; i < this.keys.length; i++) if (this.group[i] >= 0) far.push(Math.hypot(this.x[i], this.y[i])); else if (!this.stay[i]) single.push(i);
    // A round border around nearly everything; a wide ring opens where a long branch goes through it, a thin one lies outside.
    far.sort((a, b) => a - b); const most = far.at(-1) ?? 0, border = !far.length ? 0 : (single.length * DOT * DOT < 25 * most * DOT ? most : far[Math.floor(far.length * .96)]) + GAP;
    const taken = new Set(), spot = (x, y) => Math.round(x / (DOT * .8)) * 1e5 + Math.round(y / (DOT * .8)); if (!this.fresh) for (let i = 0; i < this.keys.length; i++) if (this.group[i] >= 0 || this.stay[i]) taken.add(spot(this.x[i], this.y[i]));
    single.sort((a, b) => chance(this.keys[a]) - chance(this.keys[b]) || (this.keys[a] < this.keys[b] ? -1 : 1)); let step = 0;
    for (const i of single) for (; ; ) { const k = step++, r = DOT * .56 * Math.sqrt(k), angle = k * GOLDEN; if (r < border) continue; const wobble = chance(this.keys[i] + '~') * 2 * Math.PI, x = Math.cos(angle) * r + Math.cos(wobble) * DOT * .16, y = Math.sin(angle) * r + Math.sin(wobble) * DOT * .16; if (!places.free(x, y) || (!this.fresh && taken.has(spot(x, y)))) continue; this.x[i] = x; this.y[i] = y; break; }
  }
  // ── A dot that the person drags ──────────────────────────────────────────
  /** Its group follows. Returns false for a note without a link, which only moves itself. */
  drag(i, x, y) {
    this.x[i] = x; this.y[i] = y; const group = this.groups[this.group[i]]; if (!group) return false;
    const s = this.spread; if (!group.forces) group.forces = new Forces(Float64Array.from(group.nodes, k => (this.x[k] - group.cx) / s), Float64Array.from(group.nodes, k => (this.y[k] - group.cy) / s), group.links, this.root >= 0);
    if (this.moving !== group) { group.forces.alpha = .05; this.moving = group; } group.forces.hold(this.inside[i], (x - group.cx) / s, (y - group.cy) / s); return true;
  }
  drop() { this.moving?.forces.release(); }
  /** One step of the dragged group. False when it rests. */
  follow() { const group = this.moving; if (!group) return false; const { forces } = group; forces.step(.03); this.write({ group, x: forces.x, y: forces.y }); if (forces.held < 0 && forces.alpha < .02) { group.x = forces.x; group.y = forces.y; this.moving = null; return false; } return true; }
}
