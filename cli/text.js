// Where the text of an agent goes in a note, and how the note says so itself. Pure functions.
import { distance } from '../shared/merge.js';
import { declared, each, fill, kindOf, KINDS, originOf, propertyChange, propertyFor, splice, UNKNOWN } from '../authorship/core.js';
import { canAdd, frontmatter, info, norm, openAfter, unclosed } from '../notes.js';

export class Refused extends Error { constructor(code, message, more = {}) { super(message); this.code = code; this.more = more; } }

export { unclosed };

const lineStarts = text => { const starts = [0]; for (let at = text.indexOf('\n'); at >= 0; at = text.indexOf('\n', at + 1)) starts.push(at + 1); return starts; };
/** End of the last line with text among `lines[from…to)`, as an offset. */
function lastText(lines, starts, from, to) { for (let i = to - 1; i >= from; i--) if (lines[i].trim()) return starts[i] + lines[i].length; return starts[from] ?? starts.at(-1); }

/** The end of the note, or of the part below a heading. */
export function endOf(text, heading = null) {
  const lines = text.split('\n'), starts = lineStarts(text), front = frontmatter(text), open = openAfter(lines, front.lines); let first = front.lines, last = lines.length;
  if (heading !== null) {
    const [, marks, name] = heading.trim().match(/^(#{1,6}(?=\s))?\s*(.*)$/), list = info({ content: text, title: '', tags: [] }).headings, found = list.filter(item => norm(item.text) === norm(name) && (!marks || item.level === marks.length));
    if (!found.length) throw new Refused('not-found', `노트에 “${heading}” 제목이 없습니다.`, { headings: list.map(item => '#'.repeat(item.level) + ' ' + item.text) });
    if (found.length > 1) throw new Refused('not-found', `“${heading}” 제목이 ${found.length}개라서 어디인지 정할 수 없습니다.`, { lines: found.map(item => item.line + 1) });
    first = found[0].line; last = list.find(item => item.line > first && item.level <= found[0].level)?.line ?? lines.length;
  }
  if (first >= lines.length) return text.length;
  if (open[last - 1]) throw new Refused('not-found', '노트에 닫히지 않은 코드, 주석, 수식 블록이 있어서 그 뒤에 쓸 수 없습니다.');
  return lastText(lines, starts, first, last);
}
/** The end of the paragraph, list, table, callout or code block that holds this position. */
export function blockEnd(text, position) {
  const lines = text.split('\n'), starts = lineStarts(text), front = frontmatter(text), open = openAfter(lines, front.lines);
  let i = Math.max(starts.findLastIndex(start => start <= position), front.lines);
  while (i + 1 < lines.length && (open[i] || lines[i + 1].trim())) i++;
  if (open[i]) throw new Refused('not-found', '노트에 닫히지 않은 코드, 주석, 수식 블록이 있어서 그 뒤에 쓸 수 없습니다.');
  return starts[i] + lines[i].length;
}
/** A block of its own, with empty lines around it. What was there stays as it is. */
export function block(text, at, body) {
  const front = frontmatter(text).length, before = text.slice(front, at), after = text.slice(at);
  // Properties may end without a line break: their last line must stay a line of its own.
  const lead = before.trim() ? '\n\n' : at && text[at - 1] !== '\n' ? '\n' : '', tail = after.trim() ? /^\n[ \t]*\n/.test(after) ? '' : after.startsWith('\n') ? '\n' : '\n\n' : after.startsWith('\n') ? '' : '\n';
  return { from: at, to: at, insert: lead + body + tail };
}
export const callout = (body, { agent, day, proposal = false }) => [`> [!ai]${proposal ? '- AI 수정 제안' : '+ AI 작성'} · ${agent} (${day})`, ...body.split('\n').map(line => line.trim() ? '> ' + line : '>')].join('\n');

/** The one place where the passage stands, word for word. */
export function find(text, passage) {
  const at = text.indexOf(passage);
  if (at < 0) throw new Refused('not-found', '노트에서 이 글을 찾지 못했습니다. folio read로 지금 내용을 다시 읽고 글자 그대로 주세요.');
  const next = text.indexOf(passage, at + 1);
  if (next >= 0) throw new Refused('not-found', '같은 글이 여러 곳에 있습니다. 앞뒤 글까지 넣어 한 곳만 가리키게 해 주세요.', { lines: [at, next].map(from => text.slice(0, from).split('\n').length) });
  return { from: at, to: at + passage.length };
}
/** The new text for a passage. Empty lines around the passage belong to what stands next to it. */
export function swap(text, { from, to }, body) {
  const old = text.slice(from, to), before = old.match(/^(?:[ \t]*\n)*/)[0].length, after = old.match(/\s*$/)[0].length;
  let insert = before ? body.replace(/^(?:[ \t]*\n)+/, '') : body; if (after) insert = insert.trimEnd();
  return { from: from + before, to: to - after, insert };
}
/** Would the text after this change become properties, or stop being them? `---` alone can do that. */
export function shiftsProperties(text, { from, to, insert }) {
  const old = frontmatter(text).length, edge = Math.max(to, old) + insert.length - (to - from), now = frontmatter(text.slice(0, from) + insert + text.slice(to)).length;
  return now > edge || (to <= old && now !== edge);
}
/**
 * What stands in the way of replacing a range. Spaces and line breaks belong to nobody. When only the note itself
 * says AI (`authorship: ai`, `[!ai]`), the person may have edited it since, and nothing shows where.
 */
export function othersIn(text, { runs, origins }, from, to) {
  const found = new Set(); each(runs, from, to, (a, b, mark) => { if (!/\S/.test(text.slice(a, b))) return; const how = origins[originOf(mark)]?.how; if (kindOf(mark) !== 'a') found.add(KINDS[kindOf(mark)]); else if (['property', 'callout', 'inline'].includes(how)) found.add('ai-unrecorded'); }); return [...found];
}
/** New lines inside an `[!ai]` callout stay in it. */
export function inCallout(text, { from, to }, body) {
  const { runs, origins } = declared(text, { property: false }); let inside = false; each(runs, from, Math.max(to, from + 1), (_a, _b, mark) => { inside ||= origins[mark.slice(2)]?.how === 'callout'; });
  if (!inside) return body;
  return body.split('\n').map((line, i) => (i === 0 && from > 0 && text[from - 1] !== '\n') || /^\s*>/.test(line) ? line : line.trim() ? '> ' + line : '>').join('\n');
}

// ── Properties ─────────────────────────────────────────────────────────────
/** Changes only the lines it knows how to write, and leaves every other form alone. */
function agentsChange(text, agent) {
  const front = frontmatter(text), head = text.slice(0, front.length), close = head.lastIndexOf('---'), line = head.match(/^ai_agents:([^\n]*)$/m), known = [].concat(front.props.find(([key]) => key === 'ai_agents')?.[1] ?? []);
  if (!front.length || !canAdd(head) || known.some(name => norm(name) === norm(agent))) return null;
  if (!line) return { from: close, to: close, insert: `ai_agents:\n  - ${agent}\n` };
  const value = line[1].trim(), end = line.index + line[0].length;
  if (!value) { const items = head.slice(end).match(/^(?:\n\s*- [^\n]*)+/)?.[0] ?? ''; return { from: end + items.length, to: end + items.length, insert: `\n${items.match(/^\n(\s*)- /)?.[1] ?? '  '}- ${agent}` }; }
  if (/^\[[^\[\]#]*\]$/.test(value)) { const at = head.lastIndexOf(']', end); return { from: at, to: at, insert: (value.slice(1, -1).trim() ? ', ' : '') + agent }; }
  return /^[\p{L}\p{N}._-]+$/u.test(value) ? { from: line.index, to: end, insert: `ai_agents: [${value}, ${agent}]` } : null;
}
function dayChange(text, day) {
  const front = frontmatter(text), head = text.slice(0, front.length), close = head.lastIndexOf('---'), line = head.match(/^ai_updated:([^\n]*)$/m);
  if (!front.length || !canAdd(head) || line?.[1].trim() === day) return null;
  if (!line) return /^ai_updated\s*:/mi.test(head) ? null : { from: close, to: close, insert: `ai_updated: ${day}\n` };
  return /^\s*(["']?)(\d{4}-\d{2}-\d{2})?\1\s*$/.test(line[1]) ? { from: line.index, to: line.index + line[0].length, insert: `ai_updated: ${day}` } : null;
}
const applied = (note, { from, to, insert }, mark) => ({ text: note.text.slice(0, from) + insert + note.text.slice(to), marks: { runs: splice(note.marks.runs, [{ from, to, runs: fill(insert.length, mark) }]), origins: note.marks.origins } });
export function withProperties(note, { agent, day }) {
  for (const next of [now => propertyChange(now.text, now.marks.runs), now => agentsChange(now.text, agent), now => dayChange(now.text, day)]) { const change = next(note); if (change) note = applied(note, change, UNKNOWN); }
  return note;
}

/**
 * `note` is `{ text, marks }`. Puts in the text of an agent; everything else keeps its kind. `keepTop`: without
 * the properties, for a note that has none and in which somebody may be typing.
 */
export function put(note, change, who) {
  const next = applied(note, change, 'a:' + who.id), body = change.insert.trim();
  next.marks.origins = { ...next.marks.origins, [who.id]: { kind: 'ai', how: 'command', tool: who.agent, model: who.model, time: who.time, text: body } };
  return who.keepTop ? next : withProperties(next, who);
}
/** Text for the end of the note or of a heading. Only a note that is all AI says so without a callout. */
export function append(note, body, heading, who) {
  const at = endOf(note.text, heading), plain = block(note.text, at, body), next = put(note, plain, who);
  if (propertyFor(next.text, next.marks.runs) === 'ai' && canAdd(next.text.slice(0, frontmatter(next.text).length))) return plain;
  const lines = body.split('\n'); return block(note.text, at, /^>\s*\[!ai\]/i.test(lines[0]) && lines.every(line => /^>/.test(line)) ? body : callout(body, who));
}

// ── Is it still there? ─────────────────────────────────────────────────────
const count = (whole, part) => part ? whole.split(part).length - 1 : 0;
const linesOf = text => { const found = new Map(); for (const line of text.slice(frontmatter(text).length).split('\n')) if (line.trim()) found.set(line, (found.get(line) ?? 0) + 1); return found; };
const more = (a, b) => [...a].filter(([line, n]) => n > (b.get(line) ?? 0)).map(([line]) => line);
/** Without properties and empty lines: programs add and drop those by themselves. */
const plain = text => text.slice(frontmatter(text).length).split('\n').map(line => line.trimEnd()).filter(Boolean).join('\n');
/** Is one line a correction of the other? Most of the shorter one stands in the other, in order. Then how much they share, up to 1, else 0. */
function likeness(a, b) {
  const [x, y] = [a, b].map(line => [...line.replace(/^[\s>#*+-]+/, '').replace(/\s/g, '')].slice(0, 2000)).sort((p, q) => p.length - q.length); if (!x.length) return 0;
  let row = new Uint16Array(y.length + 1); for (const letter of x) { const next = new Uint16Array(y.length + 1); for (let i = 0; i < y.length; i++) next[i + 1] = letter === y[i] ? row[i] + 1 : Math.max(row[i + 1], next[i]); row = next; }
  return row[y.length] >= x.length * .7 ? row[y.length] / y.length : 0;
}
const alike = (a, b) => likeness(a, b) > 0, nearest = (line, lines) => Math.max(0, ...lines.map(own => likeness(own, line)));
/** The text without lines that other commands put in after ours: they may look just like it. */
export function withoutLater({ text, marks }, known) {
  const later = new Set(Object.keys(marks.origins).filter(id => marks.origins[id].how === 'command' && !known.origins[id])); if (!later.size) return text;
  const theirs = text.split(''); each(marks.runs, 0, text.length, (from, to, mark) => { if (later.has(originOf(mark))) for (let i = from; i < to; i++) if (theirs[i] !== '\n') theirs[i] = ''; }); return theirs.join('');
}
/** The text without what other commands wrote, where it stands whole. Of two texts that begin alike the longer one is meant; ours stays. */
function withoutOthers(text, own, others) {
  const lines = text.split('\n'), blocks = [own, ...others].map(part => part.split('\n')).sort((a, b) => b.length - a.length), left = [];
  for (let i = 0; i < lines.length;) { const found = blocks.find(block => block.every((line, k) => line === lines[i + k])); if (found && found.join('\n') !== own) i += found.length; else left.push(...lines.slice(i, i += found?.length ?? 1)); }
  return left.join('\n');
}
/** The command may have added properties. They say nothing about whose text is there. */
const inner = text => text.slice(frontmatter(text).length);
/** How often `part` stands there. Inside a longer word it is no more than a part of that word. */
function times(text, part) {
  const joins = (a, b) => /[\p{L}\p{N}]/u.test(a ?? '') && /[\p{L}\p{N}]/u.test(b ?? ''); let n = 0;
  if (part) for (let at = text.indexOf(part); at >= 0; at = text.indexOf(part, at + part.length)) if (!joins(text[at - 1], part[0]) && !joins(part.at(-1), text[at + part.length])) n++;
  return n;
}
const isHead = line => /^>\s*\[!ai\]/i.test(line), wordsOf = text => text.split('\n').filter(line => line.trim() && !isHead(line)), heads = text => text.split('\n').filter(isHead).length;
/** For text that took the place of `passage`. */
function fateOfPassage(before, written, now, body, passage) {
  if (now === written || (body && count(now, body) > count(before, body))) return 'kept';
  if (plain(now) === plain(before)) return plain(written) === plain(before) ? 'kept' : 'undone';
  const old = linesOf(before), ours = linesOf(written), there = linesOf(now), changed = more(old, there), news = more(there, old);
  if (changed.length * news.length > 400) return 'unsure'; // Not a word or two: the whole note is another one.
  if (count(written, passage) < count(before, passage) ? count(now, passage) >= count(before, passage) : more(old, ours).every(line => (there.get(line) ?? 0) >= old.get(line))) return 'lost';
  const other = more(there, ours); return more(ours, there).filter(line => !other.some(own => alike(own, line))).length * 2 > ours.size || distance(inner(now), inner(written)) >= distance(inner(now), inner(before)) ? 'unsure' : 'kept'; // An edit of the new text; not of the old one, and not another note.
}
/** For text that was added. Where the text of another command stands whole, it says nothing about ours. */
function fateOfAdded(before, written, now, body, own, others) {
  if (now === written) return 'kept';
  const was = withoutOthers(before, own, others), is = withoutOthers(now, own, others); if (times(is, body) > times(was, body)) return 'kept';
  if (plain(is) === plain(was)) return plain(written) === plain(before) ? 'kept' : 'undone';
  const old = linesOf(was), there = linesOf(is), changed = more(old, there).filter(line => !isHead(line)), news = more(there, old).filter(line => !isHead(line)); if (changed.length * news.length > 400) return 'unsure';
  // A line that is new belongs to the line it is nearest to: one of ours, one of the note, or one of another command.
  const gone = others.filter(text => !`\n${now}\n`.includes(`\n${text}\n`)), rivals = [...changed, ...gone.flatMap(wordsOf)], added = []; let doubt = heads(is) > heads(was) + gone.filter(isHead).length; // Only the first line of our callout is left.
  for (const line of news) { const mine = nearest(line, wordsOf(body)), theirs = nearest(line, rivals); if (mine > theirs && mine >= .5) return 'kept'; if (mine && mine >= theirs) doubt = true; if (!theirs) added.push(line); }
  // The name is of another note now, or the new text may be what became of ours. A callout would have left its first line.
  return doubt || changed.filter(line => !news.some(other => alike(line, other))).length * 2 > old.size || (added.length > 0 && heads(written) === heads(before)) ? 'unsure' : 'lost';
}
/**
 * What happened to the text of the command since it was written? `lost`: another program put back the text from
 * before, with something of its own. `undone`: exactly the text from before is there again, so somebody took it back.
 * `unsure`: it is not there, and it may have been corrected or replaced by a person. Only `lost` is written again.
 * `own` is the text as it was put in, `others` what other commands put in.
 */
export const fate = (before, written, now, body, passage, own = body, others = []) => passage ? fateOfPassage(before, written, now, body, passage) : fateOfAdded(before, written, now, body, own, others);
