// What the graph shows (docs/graph.md): notes and links as numbers, who is near whom, and which names fit.
// Pure: no DOM and no canvas. Where the dots stand is decided in graph-layout.js.
import { isFile, leadsTo, linksOf } from './links.js';
import { norm } from './notes.js';

/**
 * `{ nodes, links, near }`. A node is `{ key, title, note, degree }`; `note` is null for a name that is only
 * linked to. `links` holds pairs of node numbers, each pair once. `near[i]` lists the neighbours of node `i`.
 * `key` stays the same while the note keeps its place in the folder.
 */
export function buildGraph(notes, index, { missing = true } = {}) {
  const nodes = notes.map(note => ({ key: note.path ?? note.id, title: note.title, note, degree: 0 })), at = new Map(notes.map((note, i) => [note, i])), unknown = new Map(), pairs = new Set(), links = [];
  notes.forEach((from, a) => {
    for (const link of linksOf(from)) {
      const hit = leadsTo(index, link, from); let b = at.get(hit.note);
      if (b === undefined) {
        if (hit.note || !missing || !hit.title || isFile(hit.title)) continue;
        const name = norm(hit.title); b = unknown.get(name);
        if (b === undefined) { unknown.set(name, b = nodes.length); nodes.push({ key: '?' + name, title: hit.title, note: null, target: hit.target, from, degree: 0 }); }
      }
      const pair = a < b ? a * 1e7 + b : b * 1e7 + a; if (a === b || pairs.has(pair)) continue;
      pairs.add(pair); links.push([a, b]);
    }
  });
  return withNear(nodes, links);
}
function withNear(nodes, links) {
  const near = nodes.map(() => []); for (const [a, b] of links) { near[a].push(b); near[b].push(a); }
  nodes.forEach((node, i) => { node.degree = near[i].length; });
  return { nodes, links, near };
}
/** Only some nodes. `keepLink(a, b)` can leave out links, too. Degrees stay those of the whole graph. */
export function part(graph, keep, keepLink = () => true) {
  const now = new Map(), nodes = []; graph.nodes.forEach((node, i) => { if (keep(i)) { now.set(i, nodes.length); nodes.push({ ...node }); } });
  const links = graph.links.filter(([a, b]) => now.has(a) && now.has(b) && keepLink(a, b)).map(([a, b]) => [now.get(a), now.get(b)]), result = withNear(nodes, links);
  let k = 0; graph.nodes.forEach((node, i) => { if (keep(i)) result.nodes[k++].degree = node.degree; }); return result;
}
/** Steps from one node to each other node, up to `depth`. */
export function distances(graph, start, depth) {
  const found = new Map([[start, 0]]); let edge = [start];
  for (let step = 1; step <= depth; step++) { const next = []; for (const i of edge) for (const j of graph.near[i]) if (!found.has(j)) { found.set(j, step); next.push(j); } edge = next; }
  return found;
}
/** One note and what is connected to it. Links between two of the outermost notes are left out, as they say nothing about it. */
export function around(graph, start, depth) { const steps = distances(graph, start, depth); return part(graph, i => steps.has(i), (a, b) => Math.min(steps.get(a), steps.get(b)) < depth); }
/** Is it still the same picture? Then nothing has to be laid out. */
export const signature = ({ nodes, links }) => nodes.map(node => node.key + '\n' + node.title).join('\n') + '\n' + links.join(' ');

/** Radius of a dot at scale 1: grows with the links, but a note with 200 links does not cover its neighbours. */
export const radius = degree => Math.min(20, 3 + 1.35 * Math.sqrt(degree));
/** Numbers of the nodes in the order in which they get a name: most links first, then notes before missing ones. */
export function byRank({ nodes }) { return nodes.map((_, i) => i).sort((a, b) => nodes[b].degree - nodes[a].degree || Number(!nodes[a].note) - Number(!nodes[b].note) || (nodes[a].key < nodes[b].key ? -1 : 1)); }
export const NAMES_AT_FIT = 26;
/**
 * How many names of the ranking may appear. The picture shows a part of the notes that shrinks with the square
 * of the zoom, so this grows with it: about as many names on the screen at every zoom, and none comes or goes while panning.
 */
export const namesWanted = (zoom, more = 1) => Math.round(NAMES_AT_FIT * more * Math.max(1, zoom) ** 2);
/**
 * The names that fit. `items` come in the order of their rank as `{ x, y, r, width }` on the screen; a name stands
 * below its dot, `gap` under it. Returns the numbers of those whose box does not touch another name
 * or one of the `boxes` `[left, right, top, bottom]`, which are the panels over the picture.
 */
export function fitNames(items, { height = 15, gap = 4, margin = 5, boxes: panels = [] } = {}) {
  const CELL = 48, taken = new Map(), shown = [];
  items.forEach((item, i) => {
    const left = item.x - item.width / 2 - margin, right = item.x + item.width / 2 + margin, top = item.y + item.r + gap - 1, bottom = top + height + 1, cells = []; if (panels.some(box => box[0] < right && box[1] > left && box[2] < bottom && box[3] > top)) return;
    for (let cx = Math.floor(left / CELL); cx <= Math.floor(right / CELL); cx++) for (let cy = Math.floor(top / CELL); cy <= Math.floor(bottom / CELL); cy++) {
      const cell = cx * 1e5 + cy, boxes = taken.get(cell); if (boxes?.some(box => box[0] < right && box[1] > left && box[2] < bottom && box[3] > top)) return; cells.push(cell);
    }
    const box = [left, right, top, bottom]; for (const cell of cells) { const boxes = taken.get(cell); if (boxes) boxes.push(box); else taken.set(cell, [box]); } shown.push(i);
  });
  return shown;
}
/** Cuts a long name so that it fits, with `measure(text)` in pixels. */
export function cut(text, most, measure) {
  if (measure(text) <= most) return text;
  const letters = [...text]; let low = 0, high = letters.length; while (low < high) { const middle = (low + high + 1) >> 1; if (measure(letters.slice(0, middle).join('').trimEnd() + '…') <= most) low = middle; else high = middle - 1; }
  return letters.slice(0, low).join('').trimEnd() + '…';
}
/** Nodes whose name holds every word of the query, those that begin with it first. */
export function findNames({ nodes }, query) {
  const words = norm(query).split(' ').filter(Boolean); if (!words.length) return []; const whole = norm(query);
  return nodes.flatMap((node, i) => { const name = norm(node.title); return words.every(word => name.includes(word)) ? [[name === whole ? 0 : name.startsWith(whole) ? 1 : 2, i]] : []; }).sort((a, b) => a[0] - b[0] || nodes[b[1]].degree - nodes[a[1]].degree || a[1] - b[1]).map(([, i]) => i);
}
