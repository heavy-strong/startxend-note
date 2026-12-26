import assert from 'node:assert/strict';
import test from 'node:test';
import { around, buildGraph, byRank, cut, distances, findNames, fitNames, namesWanted, part, radius, signature } from '../graph.js';
import { branches, Forces, groups, Layout, LINK } from '../graph-layout.js';
import { buildIndex } from '../notes.js';

const note = (path, content = '') => { const at = path.lastIndexOf('/'); return { id: path, path: path + '.md', title: path.slice(at + 1), folder: at < 0 ? '' : path.slice(0, at), content, tags: [] }; };
const made = (notes, options) => buildGraph(notes, buildIndex(notes), options), names = graph => graph.nodes.map(node => node.title), pairs = graph => graph.links.map(([a, b]) => `${graph.nodes[a].title}-${graph.nodes[b].title}`).sort();
/** Lays out everything and returns a map from key to place, as the page keeps it. */
function laid(graph, options) { const layout = new Layout(graph.nodes.map(node => node.key), graph.links, options); while (layout.work(1000)); const known = new Map(graph.nodes.map((node, i) => [node.key, [layout.x[i], layout.y[i], graph.near[i].length > 0]])); return { layout, known }; }
/** A folder with some groups and many notes without a link. */
function folder(size = 300, linked = 90, more = []) { let s = 5; const r = n => (s = s * 16807 % 2147483647) % n; return [...Array.from({ length: size }, (_, i) => note(`폴더${i % 7}/노트 ${i}`, i < linked && i % 9 ? `[[노트 ${i - i % 9 + r(i % 9)}]]` : i === 50 ? '[[없는 글]]' : '')), ...more]; }

test('links, missing notes, links to itself and links written twice', () => {
  const graph = made([note('가', '[[나]] [[나|이름]] [[나#제목]] [[가]] [[#제목]] [[없음]]'), note('나', '[[가]] ![[없음]] `[[코드]]`'), note('다', '[[없음/]]')]);
  assert.deepEqual(names(graph).slice(0, 4), ['가', '나', '다', '없음']); assert.deepEqual(pairs(graph).slice(0, 3), ['가-나', '가-없음', '나-없음']); assert.equal(graph.nodes[3].note, null); assert.equal(graph.nodes[0].degree, 2); assert.ok(!names(graph).includes('코드'));
  const plain = made([note('가', '[[나]] [[없음]]'), note('나')], { missing: false }); assert.deepEqual(names(plain), ['가', '나']); assert.deepEqual(pairs(plain), ['가-나']); assert.equal(plain.nodes[0].degree, 1);
});
test('notes of the same name in several folders are different dots, and links go where the editor opens them', () => {
  const graph = made([note('일/회의', '[[메모]]'), note('일/메모'), note('집/메모'), note('집/장보기', '[[메모]]'), note('시작', '[[집/메모]]')]); assert.equal(graph.nodes.length, 5); assert.deepEqual(graph.links, [[0, 1], [3, 2], [4, 2]]); assert.equal(new Set(graph.nodes.map(node => node.key)).size, 5);
});
test('Markdown links count like wiki links; pictures and other files are not missing notes', () => {
  const graph = made([note('일/가', '[글](나.md) [글](../다.md#제목) [글](없음.md) [밖](https://a.b/c.md) `[글](코드.md)`\n<!-- [글](주석.md) -->'), note('일/나', '![[그림.png]] [[문서.PDF#page=2]] ![](사진%20둘.jpg) [표](표.xlsx)'), note('다', '[[Node.js]] [[v1.2]] [[발표.pptx 정리]]'), note('Node.js')]);
  assert.deepEqual(names(graph), ['가', '나', '다', 'Node.js', '없음', 'v1.2', '발표.pptx 정리']); assert.deepEqual(pairs(graph), ['가-나', '가-다', '가-없음', '다-Node.js', '다-v1.2', '다-발표.pptx 정리']);
  const missing = graph.nodes.find(node => node.title === '없음'); assert.equal(missing.target, '없음'); assert.equal(missing.from.title, '가');
  assert.deepEqual(names(made([note('가', '[[그림.png]]'), note('그림.png')])), ['가', '그림.png']); // A note of that name exists.
});
test('names stay clear of the panels', () => {
  const items = [{ x: 100, y: 100, r: 4, width: 60 }, { x: 100, y: 300, r: 4, width: 60 }, { x: 260, y: 100, r: 4, width: 60 }]; assert.deepEqual(fitNames(items), [0, 1, 2]);
  assert.deepEqual(fitNames(items, { boxes: [[120, 220, 90, 140]] }), [1, 2]); assert.deepEqual(fitNames(items, { boxes: [[120, 235, 90, 140], [0, 500, 310, 330]] }), []);
});
test('nothing, one note and notes without any link', () => {
  for (const [notes, count] of [[[], 0], [[note('가')], 1], [[note('가', '[[가]]')], 1], [Array.from({ length: 40 }, (_, i) => note('노트 ' + i)), 40]]) { const graph = made(notes), { layout } = laid(graph); assert.equal(graph.nodes.length, count); assert.equal(graph.links.length, 0); assert.ok([...layout.x, ...layout.y].every(Number.isFinite)); assert.equal(new Set(Array.from(layout.x, (x, i) => `${Math.round(x)},${Math.round(layout.y[i])}`)).size, count); }
});
test('what is around a note, step by step', () => {
  const graph = made([note('가', '[[나]] [[다]]'), note('나', '[[다]] [[라]]'), note('다'), note('라', '[[마]]'), note('마', '[[바]]'), note('바'), note('사')]), at = depth => around(graph, 0, depth);
  assert.deepEqual(names(at(1)), ['가', '나', '다']); assert.deepEqual(pairs(at(1)), ['가-나', '가-다']); // Not 나-다: both are at the edge.
  assert.deepEqual(names(at(2)), ['가', '나', '다', '라']); assert.deepEqual(pairs(at(2)), ['가-나', '가-다', '나-다', '나-라']); assert.deepEqual(names(at(3)), ['가', '나', '다', '라', '마']); assert.equal(at(3).nodes[4].degree, 2); assert.deepEqual([...distances(graph, 6, 3)], [[6, 0]]);
  assert.deepEqual(names(part(graph, i => graph.near[i].length > 0)), ['가', '나', '다', '라', '마', '바']);
});
test('no two names touch, the more linked note goes first, and panning changes nothing', () => {
  let s = 9; const r = n => (s = s * 16807 % 2147483647) % n, items = Array.from({ length: 900 }, () => ({ x: r(1200), y: r(800), r: 2 + r(9), width: 20 + r(140) })), shown = fitNames(items); assert.ok(shown.length > 60 && shown.length < 900); assert.equal(shown[0], 0);
  const box = i => { const { x, y, r: size, width } = items[i]; return [x - width / 2, x + width / 2, y + size + 4, y + size + 19]; };
  for (const i of shown) for (const j of shown) if (i < j) { const a = box(i), b = box(j); assert.ok(a[1] <= b[0] || b[1] <= a[0] || a[3] <= b[2] || b[3] <= a[2], `${i} ${j}`); }
  assert.deepEqual(fitNames(items.map(item => ({ ...item, x: item.x + 48, y: item.y - 96 }))), shown);
  const graph = made(folder()), rank = byRank(graph); assert.ok(rank.every((i, k) => !k || graph.nodes[rank[k - 1]].degree >= graph.nodes[i].degree)); assert.ok(namesWanted(1) < namesWanted(2) && namesWanted(2) < namesWanted(2, 2)); assert.ok(radius(200) > radius(20) && radius(20) > radius(1) && radius(5000) <= 20);
});
test('long names are cut between whole letters', () => { const measure = text => [...text].length * 10; assert.equal(cut('짧은 이름', 100, measure), '짧은 이름'); assert.equal(cut('아주 긴 한글 이름을 가진 노트', 80, measure), '아주 긴 한글…'); assert.equal(cut('👍👍👍👍', 30, measure), '👍👍…'); });
test('finding: every word counts, names that begin with it come first', () => {
  const graph = made([note('큰 회의 기록'), note('회의'), note('회의 계획', '[[회의 정리]]'), note('회의 정리'), note('다른 글')]), found = query => findNames(graph, query).map(i => graph.nodes[i].title);
  assert.deepEqual(found('회의'), ['회의', '회의 계획', '회의 정리', '큰 회의 기록']); assert.deepEqual(found('기록 회의'), ['큰 회의 기록']); assert.deepEqual(found('회의'.normalize('NFD'))[0], '회의'); assert.deepEqual(found(' '), []); assert.deepEqual(found('없음'), []);
});
test('groups stand apart, linked notes are near, and notes without a link lie outside', () => {
  const graph = made(folder()), { layout } = laid(graph), { x, y } = layout, r = i => Math.hypot(x[i], y[i]), all = groups(graph.nodes.length, graph.links); assert.ok(all.length >= 10 && all[0].length >= all.at(-1).length);
  const lengths = graph.links.map(([a, b]) => Math.hypot(x[a] - x[b], y[a] - y[b])).sort((a, b) => a - b); assert.ok(lengths[lengths.length >> 1] < LINK * 1.6 && lengths[0] > LINK * .3, String(lengths[lengths.length >> 1]));
  const of = new Map(all.flatMap((list, g) => list.map(i => [i, g]))); for (const [i, g] of of) for (const [j, h] of of) if (g < h) assert.ok(Math.hypot(x[i] - x[j], y[i] - y[j]) > 50, `${i} ${j}`);
  const linked = [...of.keys()].map(r).sort((a, b) => a - b), single = graph.nodes.map((_, i) => i).filter(i => !of.has(i)); assert.ok(Math.min(...single.map(r)) > linked[Math.floor(linked.length * .9)]); for (const i of single) for (const j of of.keys()) assert.ok(Math.hypot(x[i] - x[j], y[i] - y[j]) > 45);
});
test('the same folder always gives the same picture', () => { const a = laid(made(folder())).layout, b = laid(made(folder())).layout; assert.deepEqual(a.x, b.x); assert.deepEqual(a.y, b.y); });
test('a new, renamed or deleted note or link leaves the rest where it was', () => {
  const before = made(folder()), { known } = laid(before), moved = (graph, layout, skip = new Set()) => graph.nodes.map((node, i) => known.has(node.key) && !skip.has(node.title) ? Math.hypot(layout.x[i] - known.get(node.key)[0], layout.y[i] - known.get(node.key)[1]) : 0), still = (graph, options, skip) => { const { layout } = laid(graph, { known, ...options }); const far = moved(graph, layout, skip); return { layout, far: far.filter(d => d > 1).length, most: Math.max(...far) }; };
  assert.equal(still(before).most, 0);
  const added = made(folder(300, 90, [note('새 노트')])); assert.equal(still(added).far, 0);
  const child = made(folder(300, 90, [note('새 노트', '[[노트 0]]')])), near = still(child), i = child.nodes.findIndex(node => node.title === '새 노트'), hub = child.nodes.findIndex(node => node.title === '노트 0'); assert.ok(near.far <= 12, `${near.far}`); assert.ok(Math.hypot(near.layout.x[i] - near.layout.x[hub], near.layout.y[i] - near.layout.y[hub]) < LINK * 2.2);
  const less = made(folder().filter(item => item.title !== '노트 3')); assert.ok(still(less).far <= 12); assert.equal(still(made(folder().filter(item => item.title !== '노트 200'))).far, 0);
  // Two notes without a link are linked: they come in from the outside, nobody else moves far.
  const joined = folder(); joined[200].content = '[[노트 201]]'; const pair = still(made(joined), {}, new Set(['노트 200', '노트 201'])); assert.ok(pair.far <= 3, `${pair.far}`); const [a, b] = [200, 201]; assert.ok(Math.hypot(pair.layout.x[a] - pair.layout.x[b], pair.layout.y[a] - pair.layout.y[b]) < LINK * 1.5);
  // The last link is gone: out to the others without one.
  const lone = folder(); lone[1].content = ''; const parted = still(made(lone)), out = made(lone).near[1].length === 0; if (out) assert.ok(Math.hypot(parted.layout.x[1], parted.layout.y[1]) > 300);
  assert.equal(signature(before), signature(made(folder()))); assert.notEqual(signature(before), signature(added));
});
test('distance stretches the groups', () => { const graph = made(folder()), { known } = laid(graph), wide = laid(graph, { known, spread: 2, was: 1 }).layout, length = (x, y) => graph.links.reduce((sum, [a, b]) => sum + Math.hypot(x[a] - x[b], y[a] - y[b]), 0), old = length(graph.nodes.map(node => known.get(node.key)[0]), graph.nodes.map(node => known.get(node.key)[1])); assert.ok(Math.abs(length(wide.x, wide.y) / old - 2) < .05); });
test('a dragged note takes its group along and nobody else', () => {
  const graph = made(folder()), { layout, known } = laid(graph), i = graph.nodes.findIndex(node => node.title === '노트 0'), x = layout.x[i] + 600; assert.equal(layout.drag(i, x, layout.y[i]), true); for (let k = 0; k < 60; k++) layout.follow(); assert.ok(Math.abs(layout.x[i] - x) < 1); const j = graph.near[i][0]; assert.ok(layout.x[j] - known.get(graph.nodes[j].key)[0] > 150);
  const group = new Set(groups(graph.nodes.length, graph.links).find(list => list.includes(i))); graph.nodes.forEach((node, k) => { if (!group.has(k)) assert.equal(layout.x[k], known.get(node.key)[0]); }); layout.drop(); let steps = 0; while (layout.follow() && steps++ < 2000); assert.ok(steps < 600);
  const single = graph.nodes.findIndex((_, k) => !graph.near[k].length); assert.equal(layout.drag(single, 5, 6), false); assert.equal(layout.x[single], 5);
});
test('dots pushing each other in cells comes close to counting every pair', () => {
  const n = 400, links = Array.from({ length: n - 1 }, (_, i) => [i + 1, i >> 1]), { x, y } = branches(n, links, links.map((_, i) => String(i)).concat('z')), forces = new Forces(x, y, links); forces.push(1); const fast = Array.from(forces.vx), slow = new Float64Array(n);
  for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) if (i !== j) { const dx = x[j] - x[i], dy = y[j] - y[i], d = Math.max(dx * dx + dy * dy, 25); if (d < (LINK * 9) ** 2) slow[i] -= dx * .09 * LINK * LINK / d * forces.weight[j]; }
  let off = 0, sum = 0; for (let i = 0; i < n; i++) { off += (fast[i] - slow[i]) ** 2; sum += slow[i] ** 2; } assert.ok(Math.sqrt(off / sum) < .3, String(Math.sqrt(off / sum)));
});
test('6,000 notes with 15,000 links are laid out in time', () => {
  let s = 3; const r = n => (s = s * 16807 % 2147483647) % n, n = 6000, links = Array.from({ length: 15000 }, () => [r(n), r(3) ? r(n) : r(12)]).filter(([a, b]) => a !== b), start = performance.now(), layout = new Layout(Array.from({ length: n }, (_, i) => 'n' + i), links); while (layout.work(1000)); const took = performance.now() - start; assert.ok(layout.x.every(Number.isFinite)); assert.ok(took < 15000, `${took.toFixed(0)} ms`); // About 1.5 s; this machine may be busy.
});
