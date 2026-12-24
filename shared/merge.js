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

function mergeLines(base, ours, theirs) {
  if (ours === theirs || base === theirs) return { text: ours, conflict: false };
  if (base === ours) return { text: theirs, conflict: false };
  const mine = lines(ours);
  const { head, tail, middle: [a, o, b] } = trimmed(mine, lines(base), lines(theirs));
  let conflict = false;
  const merged = diff3Merge(a, o, b, { excludeFalseConflicts: true }).flatMap(part => { if (part.ok) return part.ok; conflict = true; return part.conflict.a; });
  return { text: [...mine.slice(0, head), ...merged, ...mine.slice(mine.length - tail)].join('\n'), conflict };
}

/**
 * Three-way merge by line. Where both sides changed the same lines, `ours` stays
 * in the result and `conflict` is true, so the caller must keep `theirs` elsewhere.
 */
export function merge3(base, ours, theirs) {
  const merged = mergeLines(base, ours, theirs); if (!merged.conflict) return merged;
  // Properties that one side put in stand right above the first line, which the other side may have changed.
  const parts = [base, ours, theirs].map(text => { const { length } = frontmatter(text); return [text.slice(0, length), text.slice(length)]; });
  const front = mergeLines(...parts.map(part => part[0])), body = mergeLines(...parts.map(part => part[1]));
  return front.conflict || body.conflict ? merged : { text: front.text + body.text, conflict: false };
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

/** Characters removed plus characters added: how far one version is from another. */
export const distance = (a, b) => changesBetween(a, b).reduce((sum, change) => sum + change.to - change.from + change.insert.length, 0);
