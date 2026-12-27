import { diff3Merge, diffIndices } from 'node-diff3';
import { frontmatter } from '../notes.js';

const lines = text => text.split('\n');
/** Shared start and end are cut off first: line diffs of long notes are slow otherwise. */
function trimmed(...lists) {
  const shortest = Math.min(...lists.map(list => list.length));
  let head = 0, tail = 0;
  while (head < shortest && lists.every(list => list[head] === lists[0][head])) head++;
  while (tail < shortest - head && lists.every(list => list[list.length - 1 - tail] === lists[0][lists[0].length - 1 - tail])) tail++;
  return { head, tail, middle: lists.map(list => list.slice(head, list.length - tail)) };
}

/** Is one line the other one, before somebody wrote on? */
const grown = (a, b) => a === b || (a.trim().length >= 4 && b.startsWith(a)) || (b.trim().length >= 4 && a.startsWith(b));
/**
 * Both sides put something in at the same place. Whole lines stand one after the other, ours first; what both
 * have is there once. Two pieces inside one line have no order that is right, so the answer is null.
 */
function both(ours, theirs) {
  if (ours === theirs) return ours;
  const inline = text => !/^\n|\n$/.test(text);
  if (inline(ours) && inline(theirs)) return null;
  // " more" at the end of a line and "\nnew line" after it, or "new line\n" before a line and text at its start.
  if (inline(ours) !== inline(theirs)) { const [piece, block] = inline(ours) ? [ours, theirs] : [theirs, ours]; return block.startsWith('\n') ? piece + block : block + piece; }
  if (ours.startsWith('\n') !== theirs.startsWith('\n')) return ours.startsWith('\n') ? theirs + ours : ours + theirs;
  const before = ours.startsWith('\n'), cut = text => (before ? text.slice(1) : text.slice(0, -1)).split('\n'), a = cut(ours), b = cut(theirs), result = []; let i = 0, j = 0;
  if (a.length * b.length > 1e6) return null;
  // Longest list of lines that both have. Blank lines do not count: they stand everywhere.
  const same = (x, y) => a[x].trim() && b[y].trim() && grown(a[x], b[y]), width = b.length + 1, table = new Uint32Array((a.length + 1) * width);
  for (let x = a.length - 1; x >= 0; x--) for (let y = b.length - 1; y >= 0; y--) table[x * width + y] = same(x, y) ? table[(x + 1) * width + y + 1] + 1 : Math.max(table[(x + 1) * width + y], table[x * width + y + 1]);
  let left = [], right = []; const flush = () => { result.push(...left, ...(left.join() === right.join() ? [] : right)); left = []; right = []; };
  while (i < a.length || j < b.length) {
    if (i < a.length && j < b.length && same(i, j) && table[i * width + j] === table[(i + 1) * width + j + 1] + 1) { flush(); result.push(a[i].length >= b[j].length ? a[i] : b[j]); i++; j++; }
    else if (j === b.length || (i < a.length && table[(i + 1) * width + j] >= table[i * width + j + 1])) left.push(a[i++]);
    else right.push(b[j++]);
  }
  flush(); return before ? '\n' + result.join('\n') : result.join('\n') + '\n';
}
// What only means something as a whole: a word, a link, and a number, date or time also when it has spaces in it.
const UNIT = /!?\[\[[^\]\n]*\]\]|!?\[[^\]\n]*\]\([^)\n]*\)|\d+(?:[ \t]?[.,:/~년월일시분초-][ \t]*\d+)+|[^\s|]+/g;
function units(text) {
  const found = [];
  for (const { index, 0: part } of text.matchAll(UNIT)) { const last = found.at(-1); if (last?.to === index) last.to += part.length; else found.push({ from: index, to: index + part.length }); }
  return found;
}
/**
 * Do two different changes make something else of the same word? Then their sum is a word that nobody wrote.
 * Words and changes stand in order and do not overlap, so one walk through the text finds those that meet.
 */
function sameUnit(list, ours, theirs) {
  const alters = ({ from, to, insert }, unit) => from === to
    ? insert !== '' && ((from > unit.from && from < unit.to) || (from === unit.to && /^\S/.test(insert)) || (from === unit.from && /\S$/.test(insert)))
    : (from < unit.to && to > unit.from) || (from === unit.to && /^\S/.test(insert)) || (to === unit.from && /\S$/.test(insert));
  const same = (x, y) => x.from === y.from && x.to === y.to && x.insert === y.insert;
  const walk = changes => { let first = 0; return unit => { while (first < changes.length && changes[first].to < unit.from) first++; const found = []; for (let i = first; i < changes.length && changes[i].from <= unit.to; i++) if (alters(changes[i], unit)) found.push(changes[i]); return found; }; };
  const mine = walk(ours), other = walk(theirs);
  return list.some(unit => { const x = mine(unit), y = other(unit); return x.some(one => y.some(two => !same(one, two))); });
}
/** Lines that both sides changed: put both changes in if they are at different places, or null. */
function mergeInside(base, ours, theirs) {
  const text = list => list.map(line => line + '\n').join(''), old = text(base), a = changesBetween(old, text(ours)), b = changesBetween(old, text(theirs)), result = []; let at = 0, i = 0, j = 0;
  const put = ({ from, to, insert }) => { result.push(old.slice(at, from), insert); at = to; };
  // Changes that touch each other where one side took something out: only whole lines can stand there safely.
  const cuts = change => change.to > change.from;
  const after = (cut, piece) => piece.insert.startsWith('\n') || (piece.insert.endsWith('\n') && (cut.insert ? cut.insert.endsWith('\n') : !cut.from || old[cut.from - 1] === '\n'));
  const before = (piece, cut) => piece.insert.endsWith('\n') || (piece.insert.startsWith('\n') && (cut.insert || old.slice(cut.to, cut.to + 1)).startsWith('\n'));
  const loose = (x, y) => {
    if (!x || !y || (!cuts(x) && !cuts(y)) || (x.from === y.from && x.to === y.to)) return false;
    if (cuts(x) && cuts(y)) return x.to === y.from || y.to === x.from;
    const [piece, cut] = cuts(x) ? [y, x] : [x, y]; return piece.from === cut.to ? !after(cut, piece) : piece.from === cut.from && !before(piece, cut);
  };
  if (sameUnit(units(old), a, b)) return null;
  while (i < a.length || j < b.length) {
    const x = a[i], y = b[j]; if (loose(x, y)) return null;
    if (!y || (x && x.to <= y.from && x.from < y.from)) { put(x); i++; continue; }
    if (!x || (y.to <= x.from && y.from < x.from)) { put(y); j++; continue; }
    if (x.from === y.from && x.to === y.to) { const insert = x.to > x.from && x.insert !== y.insert ? null : both(x.insert, y.insert); if (insert === null) return null; put({ ...x, insert }); i++; j++; continue; }
    // A pure insertion right before a change
    if (x.from === y.from && x.to === x.from) { put(x); i++; continue; }
    if (x.from === y.from && y.to === y.from) { put(y); j++; continue; }
    return null;
  }
  const merged = result.join('') + old.slice(at); return merged && !merged.endsWith('\n') ? null : merged.split('\n').slice(0, -1);
}
function mergeLines(base, ours, theirs) {
  if (ours === theirs || base === theirs) return { text: ours, conflict: false };
  if (base === ours) return { text: theirs, conflict: false };
  const mine = lines(ours);
  const { head, tail, middle: [a, o, b] } = trimmed(mine, lines(base), lines(theirs));
  let conflict = false;
  const merged = diff3Merge(a, o, b, { excludeFalseConflicts: true }).flatMap(part => { if (part.ok) return part.ok; const both = mergeInside(part.conflict.o, part.conflict.a, part.conflict.b); if (both) return both; conflict = true; return part.conflict.a; });
  return { text: [...mine.slice(0, head), ...merged, ...mine.slice(mine.length - tail)].join('\n'), conflict };
}

/** Properties as a list of `{ key, text }`, each with the lines below it, or null if they are written in another way. */
function entries(front) {
  const list = [], body = front.replace(/^---[ \t]*\n/, '').replace(/---[ \t]*\n?$/, '');
  for (const line of body.split('\n').slice(0, -1)) {
    const key = line.match(/^([^\s:#\-{[][^:]*):(?:\s|$)/)?.[1].trim().toLowerCase();
    if (key !== undefined) { if (list.some(item => item.key === key)) return null; list.push({ key, text: line + '\n' }); } else if (!list.length) return null; else list.at(-1).text += line + '\n';
  }
  return list;
}
/** By name, whatever the order: a line at the same place may belong to another property on the other side. */
function mergeFronts(base, ours, theirs) {
  const [o, a, b] = [base, ours, theirs].map(entries); if (!o || !a || !b) return mergeLines(base, ours, theirs);
  const of = (list, key) => list.find(item => item.key === key)?.text ?? '', result = []; let conflict = false;
  const merged = key => {
    const [was, mine, other] = [o, a, b].map(list => of(list, key)); if (mine === other || other === was) return mine; if (mine === was) return other;
    const both = was && mine && other ? mergeLines(was, mine, other) : { text: mine, conflict: true }; if (both.conflict) conflict = true; return both.conflict ? mine || other : both.text;
  };
  for (const { key } of a) result.push({ key, text: merged(key) });
  // What only the other side has stands beside the same property as there.
  const place = key => result.findIndex(item => item.key === key);
  b.forEach(({ key }, i) => {
    if (of(a, key)) return; const text = merged(key); if (!text) return;
    const before = place(b[i - 1]?.key), next = b.slice(i + 1).map(item => place(item.key)).find(at => at >= 0); result.splice(before >= 0 ? before + 1 : next ?? result.length, 0, { key, text });
  });
  return { text: '---\n' + result.map(item => item.text).join('') + ours.match(/---[ \t]*\n?$/)[0], conflict };
}
/** Properties that Obsidian can still read: one block, and no name twice that was there once. */
function readable(front, ...sources) {
  const names = text => frontmatter(text).props.map(([key]) => key.toLowerCase()), twice = text => names(text).filter((name, i, all) => all.indexOf(name) !== i).length;
  return frontmatter(front).length === front.length && twice(front) <= Math.max(...sources.map(twice));
}
/**
 * Three-way merge by line, and inside a line where the two changes do not touch each other. Where both
 * sides changed the same place, `ours` stays in the result and `conflict` is true, so the caller must keep
 * `theirs` elsewhere.
 */
export function merge3(base, ours, theirs) {
  const parts = [base, ours, theirs].map(text => { const { length } = frontmatter(text); return [text.slice(0, length), text.slice(length)]; }), fronts = parts.map(part => part[0]);
  if (!fronts.some(Boolean)) return mergeLines(base, ours, theirs);
  // Properties stand right above the first line, but they are no part of the text.
  let front = fronts[0] || !fronts[1] || !fronts[2] || fronts[1] === fronts[2] ? fronts.every(Boolean) ? mergeFronts(...fronts) : mergeLines(...fronts) : mergeFronts('---\n---\n', fronts[1], fronts[2]); const body = mergeLines(...parts.map(part => part[1]));
  if (!readable(front.text, ...fronts)) front = { text: fronts[1], conflict: true };
  if (front.text && body.text && !front.text.endsWith('\n')) front.text += '\n';
  if (!front.conflict && !body.conflict) return { text: front.text + body.text, conflict: false };
  // One side has no properties any more, or is in the middle of writing them.
  if (fronts[0] && !(fronts[1] && fronts[2])) return mergeLines(base, ours, theirs);
  return { text: front.text + body.text, conflict: true };
}

/** Minimal replacements that turn `from` into `to`, as `{ from, to, insert }` character ranges. */
export function changesBetween(from, to) {
  if (from === to) return [];
  const a = lines(from), b = lines(to);
  const { head, middle } = trimmed(a, b);
  const offsets = [0];
  for (const line of a) offsets.push(offsets.at(-1) + line.length + 1);
  return diffIndices(...middle).map(({ buffer1: [start, count], buffer2: [at, length] }) => {
    const first = head + start, last = first + count;
    let insert = b.slice(head + at, head + at + length).join('\n');
    let begin = offsets[first], end = offsets[last];
    // A line owns the break after it; the last line has none, so borrow the one before it.
    if (last < a.length) { if (length) insert += '\n'; }
    else { end = from.length; if (first === a.length || !length) { begin = Math.max(0, begin - 1); if (length) insert = '\n' + insert; } }
    // Narrow to the characters that changed, so a caret on the same line stays put.
    const old = from.slice(begin, end);
    let pre = 0, post = 0;
    while (pre < old.length && pre < insert.length && old[pre] === insert[pre]) pre++;
    while (post < old.length - pre && post < insert.length - pre && old[old.length - 1 - post] === insert[insert.length - 1 - post]) post++;
    return { from: begin + pre, to: end - post, insert: insert.slice(pre, insert.length - post) };
  });
}

/** The lines of `text` that have characters `base` did not have there. Lines that only lost something do not count. */
function newLines(base, text) {
  const found = []; let shift = 0, last = -1;
  for (const { from, to, insert } of changesBetween(base, text)) {
    let at = from + shift; shift += insert.length - (to - from);
    for (const piece of insert.split('\n')) {
      const start = text.lastIndexOf('\n', at - 1) + 1, end = text.indexOf('\n', start), line = text.slice(start, end < 0 ? text.length : end);
      if (piece && line.trim() && start !== last) { found.push(line); last = start; }
      at += piece.length + 1;
    }
  }
  return found;
}
/** Every new line of `late` is a new line of `now` too, or the start of one (from four characters on), in the same order. */
export function alreadyIn(base, now, late) {
  const have = newLines(base, now); let i = 0;
  return newLines(base, late).every(line => { while (i < have.length && !(have[i].length >= line.length && grown(line, have[i]))) i++; return i++ < have.length; });
}

/** Characters removed plus characters added: how far one version is from another. */
export const distance = (a, b) => changesBetween(a, b).reduce((sum, change) => sum + change.to - change.from + change.insert.length, 0);
