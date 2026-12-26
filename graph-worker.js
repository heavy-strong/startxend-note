// Lays out the graph beside the page, so that typing and saving never wait for it.
import { Layout } from './graph-layout.js';

const layouts = new Map(); let busy = false, dragged = null;
const send = (name, id, layout, done) => { const x = layout.x.slice(), y = layout.y.slice(); postMessage({ name, id, x, y, done }, [x.buffer, y.buffer]); };
const soon = work => setTimeout(work, 0);
function run() {
  if (busy) return; busy = true;
  const turn = () => {
    const open = [...layouts].find(([, item]) => !item.done);
    if (open) { const [name, item] = open; item.done = !item.layout.work(45); if (layouts.get(name) === item) send(name, item.id, item.layout, item.done); return soon(turn); }
    if (dragged) { const item = layouts.get(dragged), start = performance.now(); if (item?.layout.follow()) { send(dragged, item.id, item.layout, false); return setTimeout(turn, Math.max(0, 14 - (performance.now() - start))); } if (item) send(dragged, item.id, item.layout, true); dragged = null; }
    busy = false;
  };
  soon(turn);
}
onmessage = ({ data }) => {
  const { type, name } = data, item = layouts.get(name);
  if (type === 'layout') { const { keys, links, known, spread, was, root } = data, pairs = []; for (let i = 0; i < links.length; i += 2) pairs.push([links[i], links[i + 1]]); layouts.set(name, { id: data.id, done: false, layout: new Layout(keys, pairs, { known, spread, was, root }) }); if (dragged === name) dragged = null; run(); }
  if (type === 'drag' && item?.done && item.id === data.id) { if (item.layout.drag(data.i, data.x, data.y)) { dragged = name; run(); } }
  if (type === 'drop') item?.layout.drop();
};
