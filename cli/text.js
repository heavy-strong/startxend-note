// Where the text of an agent goes in a note, and how the note says so itself. Pure functions.
import { declared, each, fill, kindOf, KINDS, originOf, propertyChange, propertyFor, splice, UNKNOWN } from '../authorship/core.js';
import { frontmatter, info, norm } from '../notes.js';

export class Refused extends Error { constructor(code, message, more = {}) { super(message); this.code = code; this.more = more; } }

/** For each line: which block that hides Markdown (code, comment, formula) is still open after it. */
function openAfter(lines, skip = 0) {
  let fence = '', other = '';
  return lines.map((line, i) => {
    if (i < skip) return '';
    const mark = !other && line.match(/^ {0,3}(?:> ?)*(`{3,}|~{3,})(.*)$/);
    if (fence) { if (mark && mark[1][0] === fence[0] && mark[1].length >= fence.length && !mark[2].trim()) fence = ''; return fence; }
    if (mark && !mark[2].includes('`')) return fence = mark[1];
    const text = line.trim();
    if (other) { if (text.includes(other)) other = ''; return other; }
    for (const [start, end] of [['%%', '%%'], ['$$', '$$'], ['<!--', '-->']]) if (text.startsWith(start) && !text.slice(start.length).includes(end)) other = end;
    return other;
  });
}
export const unclosed = text => openAfter(text.split('\n')).at(-1);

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
  const lead = before.trim() ? '\n\n' : before && !before.endsWith('\n') ? '\n' : '', tail = after.trim() ? /^\n[ \t]*\n/.test(after) ? '' : after.startsWith('\n') ? '\n' : '\n\n' : after.startsWith('\n') ? '' : '\n';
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
  if (!front.length || known.some(name => norm(name) === norm(agent))) return null;
  if (!line) return { from: close, to: close, insert: `ai_agents:\n  - ${agent}\n` };
  const value = line[1].trim(), end = line.index + line[0].length;
  if (!value) { const items = head.slice(end).match(/^(?:\n\s*- [^\n]*)+/)?.[0] ?? ''; return { from: end + items.length, to: end + items.length, insert: `\n${items.match(/^\n(\s*)- /)?.[1] ?? '  '}- ${agent}` }; }
  if (/^\[[^\[\]#]*\]$/.test(value)) { const at = head.lastIndexOf(']', end); return { from: at, to: at, insert: (value.slice(1, -1).trim() ? ', ' : '') + agent }; }
  return /^[\p{L}\p{N}._-]+$/u.test(value) ? { from: line.index, to: end, insert: `ai_agents: [${value}, ${agent}]` } : null;
}
function dayChange(text, day) {
  const front = frontmatter(text), head = text.slice(0, front.length), close = head.lastIndexOf('---'), line = head.match(/^ai_updated:([^\n]*)$/m);
  if (!front.length || line?.[1].trim() === day) return null;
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
  if (propertyFor(next.text, next.marks.runs) === 'ai') return plain;
  const lines = body.split('\n'); return block(note.text, at, /^>\s*\[!ai\]/i.test(lines[0]) && lines.every(line => /^>/.test(line)) ? body : callout(body, who));
}

// ── Is it still there? ─────────────────────────────────────────────────────
const count = (whole, part) => part ? whole.split(part).length - 1 : 0;
const lines = text => { const found = new Map(); for (const line of text.slice(frontmatter(text).length).split('\n')) if (line.trim()) found.set(line, (found.get(line) ?? 0) + 1); return found; };
/** Did another program put back the text from before our change? Editing the new text is no loss. */
export function isLost(before, written, now, body) {
  if (now === written || (body && count(now, body) > count(before, body))) return false;
  const old = lines(before), ours = lines(written), there = lines(now), fresh = [...ours].filter(([line, n]) => n > (old.get(line) ?? 0));
  if (fresh.length) return fresh.every(([line]) => (there.get(line) ?? 0) <= (old.get(line) ?? 0));
  const removed = [...old].filter(([line, n]) => n > (ours.get(line) ?? 0)); return removed.length > 0 && removed.every(([line, n]) => (there.get(line) ?? 0) >= n);
}
