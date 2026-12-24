// Text rules for the plain-text editor. Each returns the range to replace, or null.
const lineAt = (text, caret) => { const start = text.lastIndexOf('\n', caret - 1) + 1; const end = text.indexOf('\n', caret); return { start, end: end < 0 ? text.length : end }; };
const ITEM = /^(\s*(?:> ?)*)([-*+]|\d+[.)])(\s+)(\[[ xX]\]\s+)?/;

/** What is being typed after `[[`, if the caret is inside an unfinished link. */
export function linkQuery(text, caret) {
  const { start } = lineAt(text, caret);
  const before = text.slice(start, caret);
  const open = before.lastIndexOf('[[');
  if (open < 0 || /[\]|#]/.test(before.slice(open + 2))) return null;
  return { start: start + open + 2, query: before.slice(open + 2) };
}
/** Enter inside a list or quote: continue it, or leave it when the item is empty. */
export function continueList(text, caret) {
  const { start, end } = lineAt(text, caret);
  const line = text.slice(start, end);
  const item = line.match(ITEM);
  const prefix = item?.[0] ?? line.match(/^\s*(?:> ?)+/)?.[0];
  if (!prefix || caret < start + prefix.length) return null;
  if (!line.slice(prefix.length).trim()) return { start, end, text: '' };
  if (!item) return { start: caret, end: caret, text: '\n' + prefix };
  const [, lead, marker, space, task] = item;
  const next = /\d/.test(marker) ? Number.parseInt(marker, 10) + 1 + marker.at(-1) : marker;
  return { start: caret, end: caret, text: '\n' + lead + next + space + (task ? '[ ] ' : '') };
}
export function indentLines(text, from, to, outdent) {
  const start = lineAt(text, from).start;
  const end = lineAt(text, to > from && text[to - 1] === '\n' ? to - 1 : to).end;
  const block = text.slice(start, end);
  const next = block.split('\n').map(line => outdent ? line.replace(/^(\t| {1,4})/, '') : '\t' + line).join('\n');
  return next === block ? null : { start, end, text: next };
}
/** Make the line a task, or switch it between open and done. */
export function toggleTask(text, caret) {
  const { start, end } = lineAt(text, caret);
  const line = text.slice(start, end);
  const next = /^(\s*(?:> ?)*(?:[-*+]|\d+[.)])\s+)\[( |x|X)\]/.test(line)
    ? line.replace(/\[( |x|X)\]/, (_all, mark) => mark === ' ' ? '[x]' : '[ ]')
    : line.match(ITEM) ? line.replace(ITEM, '$1$2$3[ ] ') : line.replace(/^(\s*)/, '$1- [ ] ');
  return { start, end, text: next };
}
