// Who wrote which characters. Pure: no DOM, Electron, Node or CodeMirror, so the Obsidian plugin can use it too.
//
// A mark is a short string: the kind, and optionally the id of an origin that says more.
//   m  내 글      a:ID  AI      q:ID  인용      u  출처 모름
// An origin is `{ kind, how, tool, model, time, source, text }`; `text` is what the AI originally wrote.
// Runs are [length, mark] pairs that together cover the whole text, in UTF-16 units like the editor's positions.
import { changesBetween } from '../shared/merge.js';
import { canAdd, frontmatter, maskCode } from '../notes.js';

export const UNKNOWN = 'u', MINE = 'm';
export const KINDS = { m: 'me', a: 'ai', q: 'quote', u: 'unknown' };
export const LABELS = { m: '내 글', a: 'AI', q: '인용', u: '출처 모름' };
const LETTERS = Object.fromEntries(Object.entries(KINDS).map(([letter, name]) => [name, letter]));
export const kindOf = mark => mark[0];
export const originOf = mark => mark.slice(2);
export const newId = () => Array.from(globalThis.crypto.getRandomValues(new Uint8Array(6)), byte => byte.toString(16).padStart(2, '0')).join('');

// ── Runs ───────────────────────────────────────────────────────────────────
const push = (runs, length, mark) => { if (length <= 0) return; const last = runs.at(-1); if (last?.[1] === mark) runs[runs.length - 1] = [last[0] + length, mark]; else runs.push([length, mark]); };
export const fill = (length, mark) => length ? [[length, mark]] : [];
export const lengthOf = runs => runs.reduce((sum, [length]) => sum + length, 0);
/** Calls `visit(from, to, mark)` for every part of a run inside the range. */
export function each(runs, from, to, visit) {
  let at = 0;
  for (const [length, mark] of runs) { const end = at + length; if (at >= to) return; if (end > from) visit(Math.max(at, from), Math.min(end, to), mark); at = end; }
}
export function slice(runs, from, to) { const result = []; each(runs, from, to, (start, end, mark) => push(result, end - start, mark)); return result; }
export function markAt(runs, position) { let found = null; each(runs, position, position + 1, (_from, _to, mark) => { found = mark; }); return found; }
/** Replace ranges (sorted, positions before the change) by other runs. */
export function splice(runs, changes) {
  const result = []; let i = 0, used = 0;
  const take = (count, keep) => { while (count > 0 && i < runs.length) { const part = Math.min(count, runs[i][0] - used); if (keep) push(result, part, runs[i][1]); used += part; count -= part; if (used === runs[i][0]) { i++; used = 0; } } };
  let at = 0;
  for (const change of changes) { take(change.from - at, true); take(change.to - change.from, false); for (const [length, mark] of change.runs) push(result, length, mark); at = change.to; }
  take(Infinity, true);
  return result;
}
/** Change marks where they lie. A piece with `expect` only applies where that mark still is. */
export function paint(runs, pieces) {
  for (const { from, to, mark, expect } of pieces) {
    if (to <= from) continue;
    const next = [];
    each(runs, from, to, (start, end, old) => push(next, end - start, expect !== undefined && old !== expect ? old : mark));
    runs = splice(runs, [{ from, to: from + lengthOf(next), runs: next }]);
  }
  return runs;
}

// ── Following text that changed ────────────────────────────────────────────
const isLow = code => code >= 0xdc00 && code <= 0xdfff;
/** Length of the shared start and end of two texts, never cutting a surrogate pair. */
export function shared(a, b) {
  const most = Math.min(a.length, b.length); let head = 0, tail = 0;
  while (head < most && a[head] === b[head]) head++;
  if (isLow(a.charCodeAt(head)) || isLow(b.charCodeAt(head))) head = Math.max(0, head - 1);
  while (tail < most - head && a[a.length - 1 - tail] === b[b.length - 1 - tail]) tail++;
  if (tail && isLow(a.charCodeAt(a.length - tail))) tail--;
  return { head, tail };
}
/** One mark for all of a range: AI if any of it is AI, 내 글 only if everything is. */
function leastMine(runs, { from, to }) {
  if (to <= from) return markAt(runs, Math.max(0, from - 1)) ?? UNKNOWN;
  const found = []; each(runs, from, to, (_from, _to, mark) => found.push(mark));
  return found.find(mark => kindOf(mark) === 'a') ?? found.find(mark => kindOf(mark) !== MINE) ?? found[0] ?? UNKNOWN;
}
const WORDS = 2000, KEEP = 8;
/** Longer unchanged stretches inside a rewritten passage. Short ones may be chance, so they do not count. */
function common(a, b) {
  const x = a.match(/\s+|[^\s]+/g) ?? [], y = b.match(/\s+|[^\s]+/g) ?? [];
  if (!x.length || !y.length || x.length > WORDS || y.length > WORDS) return [];
  const width = y.length + 1, table = new Uint16Array((x.length + 1) * width);
  for (let i = x.length - 1; i >= 0; i--) for (let j = y.length - 1; j >= 0; j--) table[i * width + j] = x[i] === y[j] ? table[(i + 1) * width + j + 1] + 1 : Math.max(table[(i + 1) * width + j], table[i * width + j + 1]);
  const found = []; let i = 0, j = 0, p = 0, q = 0;
  while (i < x.length && j < y.length) {
    if (x[i] === y[j]) { const last = found.at(-1); if (last && last.a + last.length === p && last.b + last.length === q) last.length += x[i].length; else found.push({ a: p, b: q, length: x[i].length }); p += x[i++].length; q += y[j++].length; }
    else if (table[(i + 1) * width + j] >= table[i * width + j + 1]) p += x[i++].length;
    else q += y[j++].length;
  }
  return found.filter(item => item.length >= KEEP);
}
/** Replacements that turn `before` into `after`, as fine as can be trusted. */
export function edits(before, after) {
  return changesBetween(before, after).flatMap(({ from, to, insert }) => {
    // The line diff may have cut an emoji in half.
    if (isLow(before.charCodeAt(from)) && from) { from--; insert = before[from] + insert; }
    if (isLow(before.charCodeAt(to))) { insert += before[to]; to++; }
    const { head, tail } = shared(before.slice(from, to), insert);
    from += head; to -= tail; insert = insert.slice(head, insert.length - tail);
    const old = before.slice(from, to), result = []; let a = 0, b = 0;
    for (const same of [...common(old, insert), { a: old.length, b: insert.length, length: 0 }]) {
      if (same.a > a || same.b > b) result.push({ from: from + a, to: from + same.a, insert: insert.slice(b, same.b) });
      a = same.a + same.length; b = same.b + same.length;
    }
    return result;
  });
}
/**
 * Marks for `after`, when `marks` describe `before`. Unchanged text keeps its kind and new text is
 * 출처 모름. With `inherit`, new text takes the kind of what it replaces: a renamed link, a filled-in date.
 * It is 내 글 only if all of that was. `like` in a change names another place to take the kind from.
 */
export function follow(marks, before, after, { inherit = false, changes = null } = {}) {
  if (before === after) return marks;
  const steps = changes ?? edits(before, after);
  const runs = splice(marks.runs, steps.map(({ from, to, insert, like = { from, to } }) => ({ from, to, runs: fill(insert.length, inherit ? leastMine(marks.runs, like) : UNKNOWN) })));
  return { runs: inherit ? runs : doubted(runs, after, steps), origins: marks.origins };
}
/**
 * When a sentence is there twice afterwards, the text does not say which one is new. Neither stays
 * 내 글 then, unless a record tells. A few equal letters at the end of two sentences are no such doubt.
 */
function doubted(runs, after, steps) {
  const pieces = []; let moved = 0;
  for (const { from, to, insert } of steps) {
    const at = from + moved, end = at + insert.length; moved += insert.length - (to - from);
    if (to > from || !insert) continue;
    let left = 0, right = 0;
    while (at - left > 0 && after[at - left - 1] === after[end - left - 1]) left++;
    while (end + right < after.length && after[at + right] === after[end + right]) right++;
    if (after.slice(at - left, at).trim().length >= KEEP) pieces.push([at - left, at]);
    if (after.slice(end, end + right).trim().length >= KEEP) pieces.push([end, end + right]);
  }
  const mine = []; for (const [from, to] of pieces) each(runs, from, to, (a, b, mark) => { if (kindOf(mark) === MINE) mine.push({ from: a, to: b, mark: UNKNOWN }); });
  return mine.length ? paint(runs, mine) : runs;
}

// ── What a note already says about itself ──────────────────────────────────
const CALLOUT = /^(\s*(?:>\s?)+)\[!ai\][+-]?[ \t]*(.*)$/i;
const INLINE = /\*\(AI(?: 수정)?\s*·\s*([^)]*)\)\*\s*$/;
const depth = line => (line.match(/^\s*((?:>\s?)*)/)[1].match(/>/g) ?? []).length;
const DAY = /\d{4}-\d{2}-\d{2}/;
/**
 * Marks written into the text itself: `authorship: ai`, `[!ai]` callouts and lines ending in
 * `*(AI · date)*`. Everything else is 출처 모름, also with `authorship: human`: that word stays when
 * others add text, and comes along when the file is copied. With `first`, for text that was
 * there when the folder was opened for the first time, it gets an origin that remembers the word, so that
 * it can be confirmed later without the text that came after it. `property: false` ignores the property.
 */
export function declared(text, { property = true, first = false } = {}) {
  const origins = {}; let runs = fill(text.length, UNKNOWN);
  if (!/\[!ai\]|authorship|\(AI/i.test(text)) return { runs, origins };
  const add = origin => { const id = newId(); origins[id] = origin; return id; };
  const front = frontmatter(text), prop = name => front.props.find(([key]) => key.toLowerCase() === name)?.[1];
  const value = property ? String(prop('authorship') ?? '').toLowerCase() : '';
  const time = String(prop('ai_updated') ?? '').match(DAY)?.[0] ?? '';
  if (front.length < text.length) {
    if (value === 'ai') runs = paint(runs, [{ from: front.length, to: text.length, mark: 'a:' + add({ kind: 'ai', how: 'property', tool: [].concat(prop('ai_agents') ?? []).join(', '), time, text: text.slice(front.length) }) }]);
    if (value === 'ai') return { runs, origins };
    if (value === 'human' && first) runs = paint(runs, [{ from: front.length, to: text.length, mark: 'u:' + add({ kind: 'unknown', how: 'human' }) }]);
  }
  const lines = text.split('\n'), masked = (' '.repeat(front.length) + maskCode(text.slice(front.length))).split('\n');
  // Blanking the properties removed their line breaks, so count lines from the first one after them.
  const skip = front.lines; let at = front.length;
  const body = front.length ? masked.slice(0) : masked;
  if (front.length) body[0] = body[0].slice(front.length);
  for (let i = skip; i < lines.length; i++) {
    const line = lines[i], seen = body[i - skip] ?? '', callout = seen.match(CALLOUT), inline = seen.match(INLINE);
    let end = i;
    if (callout) { const level = depth(callout[1]); while (end + 1 < lines.length && depth(lines[end + 1]) >= level) end++; }
    if (callout || inline) {
      const part = lines.slice(i, end + 1).join('\n'), note = callout ? callout[2] : inline[1];
      const tool = callout ? note.match(/·\s*([^·()]+?)\s*(?:\(|$)/)?.[1] ?? '' : note.split('·').map(item => item.trim()).filter(item => item && !DAY.test(item)).join(', ');
      runs = paint(runs, [{ from: at, to: at + part.length, mark: 'a:' + add({ kind: 'ai', how: callout ? 'callout' : 'inline', tool, time: note.match(DAY)?.[0] ?? '', text: part }) }]);
    }
    for (; i < end; i++) at += lines[i].length + 1;
    at += lines[i].length + 1;
  }
  return { runs, origins };
}

/** 출처 모름 from a note that said `authorship: human` when it was first read. A reason to offer 내 글로 확정, no more. */
export const isClaimed = (mark, origins) => kindOf(mark) === UNKNOWN && origins[originOf(mark)]?.how === 'human';
export const hasClaim = (text, { runs, origins }) => { let at = 0; return runs.some(([length, mark]) => { at += length; return isClaimed(mark, origins) && /\S/.test(text.slice(at - length, at)); }); };

// ── Records ────────────────────────────────────────────────────────────────
export const VERSION = 1;
const FIELDS = ['how', 'tool', 'model', 'time', 'source', 'text'];
const clean = origin => Object.fromEntries(FIELDS.filter(key => typeof origin?.[key] === 'string' && origin[key]).map(key => [key, origin[key]]));
/** The record of one note, without the hash that the file layer adds. The original AI text is never dropped. */
export function toRecord({ runs, origins }, text) {
  const used = new Set(runs.map(([, mark]) => originOf(mark)));
  return {
    version: VERSION, text, runs: runs.map(([length, mark]) => originOf(mark) ? [length, KINDS[kindOf(mark)], originOf(mark)] : [length, KINDS[kindOf(mark)]]),
    origins: Object.fromEntries(Object.entries(origins).filter(([id, origin]) => used.has(id) || origin.kind === 'ai').map(([id, origin]) => [id, { kind: origin.kind, ...clean(origin) }])),
  };
}
/** Marks from a record, or null if it is damaged, from a newer version or does not fit its own text. */
export function fromRecord(record, text = record?.text) {
  if (record?.version !== VERSION || typeof text !== 'string' || !Array.isArray(record.runs)) return null;
  const origins = Object.create(null), runs = [];
  for (const [id, origin] of Object.entries(record.origins ?? {})) if (/^[\w-]{1,64}$/.test(id) && id !== '__proto__' && LETTERS[origin?.kind]) origins[id] = { kind: origin.kind, ...clean(origin) };
  for (const run of record.runs) {
    const [length, name, id] = Array.isArray(run) ? run : [], letter = Object.hasOwn(LETTERS, name) ? LETTERS[name] : null;
    if (!Number.isInteger(length) || length <= 0 || !letter) return null;
    push(runs, length, id !== undefined && origins[id] && (origins[id].kind === name) ? `${letter}:${id}` : letter);
  }
  return lengthOf(runs) === text.length ? { runs, origins: { ...origins } } : null;
}
/** The person said that a label was wrong; `how` stays when they confirm that text afterwards. */
const isCorrected = (mark, origins) => origins[originOf(mark)]?.how === 'corrected';
/** AI only because a callout or a property says so. Own text can stand there, too, and the text does not tell. */
const isConcluded = (mark, origins) => ['callout', 'inline', 'property'].includes(origins[originOf(mark)]?.how);
/** Which of two marks for the same character counts: the higher one, on both sides, so that two apps agree. */
const weight = (mark, origins) => { const kind = kindOf(mark), fixed = isCorrected(mark, origins); return kind === MINE ? fixed ? 5 : originOf(mark) ? 2 : 1 : kind === UNKNOWN ? fixed ? 4 : isClaimed(mark, origins) ? .5 : 0 : isConcluded(mark, origins) ? .7 : 3; };
/**
 * Take in marks that another writer recorded. 출처 모름 may become what they declare. AI and 인용
 * change only if the person corrected the label there, or if they were only concluded from the text; `ours.origins` knows corrections undone here.
 */
export function adopt(ours, text, theirs, theirText) {
  const same = theirText === text, pieces = [];
  // Which of two equal passages is meant cannot be known, so only a unique one may become 내 글.
  const unclear = (mark, from, to) => { if (same || (kindOf(mark) !== MINE && !isClaimed(mark, theirs.origins))) return false; const part = text.slice(from, to); return text.indexOf(part) !== text.lastIndexOf(part); };
  const compare = (from, length, theirFrom) => each(theirs.runs, theirFrom, theirFrom + length, (start, end, mark) => {
    const at = from + start - theirFrom, theirWeight = weight(mark, theirs.origins);
    if (!theirWeight || (isCorrected(mark, theirs.origins) && ours.origins[originOf(mark)])) return;
    each(ours.runs, at, at + end - start, (a, b, old) => { if (theirWeight > weight(old, ours.origins) && !unclear(mark, a, b)) pieces.push({ from: a, to: b, mark }); });
  });
  if (same) compare(0, text.length, 0);
  else { let a = 0, b = 0; for (const { from, to, insert } of [...edits(theirText, text), { from: theirText.length, to: theirText.length, insert: '' }]) { compare(b, from - a, a); b += from - a + insert.length; a = to; } }
  if (!pieces.length) return ours;
  const origins = { ...theirs.origins, ...ours.origins };
  return { runs: paint(ours.runs, pieces), origins };
}

/**
 * Another writer's record for `text`, or null if it is damaged. `write`: our own record has to follow, because
 * theirs took its place and lacks something. Only then, or two apps would never stop. `ahead`: it describes
 * other text, which may arrive in a moment.
 */
export function absorbed(ours, text, stored) {
  const theirs = fromRecord(stored); if (!theirs) return null;
  const marks = adopt(ours, text, theirs, stored.text), same = stored.text === text;
  return { marks, ahead: same ? null : stored, write: same ? adopt(theirs, text, marks, text) !== theirs : saysMore(marks) };
}
/** A record without what it says is 내 글 or was marked human. For one that may be about another note. */
export const withoutMine = record => ({ ...record, runs: Array.isArray(record?.runs) ? record.runs.map(run => ['ai', 'quote'].includes(run?.[1]) ? run : [run?.[0], 'unknown']) : null });
/** Is there anything in these marks that a note without a record would not say? */
export const saysMore = ({ runs, origins }) => runs.some(([, mark]) => kindOf(mark) !== UNKNOWN || isClaimed(mark, origins));

// ── Decisions by the person ────────────────────────────────────────────────
/**
 * Make 출처 모름 in a range 내 글. AI and 인용 stay: they become 내 글 only when they are written anew.
 * `kept` is how many characters stayed for that reason. `claimed` takes only text that was marked human.
 */
export function confirmation({ runs, origins }, from, to, time, { claimed = false } = {}) {
  const pieces = [], added = {}, ids = {}; let kept = 0;
  each(runs, from, to, (start, end, old) => {
    if (kindOf(old) === 'a' || kindOf(old) === 'q') kept += end - start;
    if (kindOf(old) !== UNKNOWN || (claimed && !isClaimed(old, origins))) return;
    const how = isCorrected(old, origins) ? 'corrected' : 'confirmed';
    if (!ids[how]) added[ids[how] = newId()] = { kind: 'me', how, time };
    pieces.push({ from: start, to: end, mark: 'm:' + ids[how], expect: old });
  });
  return { pieces, origins: added, kept };
}
/** Take a wrong label off a range. The text is 출처 모름 afterwards, whatever it was. */
export function correction({ runs }, from, to, time) {
  const pieces = [], id = newId();
  each(runs, from, to, (start, end, old) => { if (kindOf(old) !== UNKNOWN) pieces.push({ from: start, to: end, mark: 'u:' + id, expect: old }); });
  return { pieces, origins: pieces.length ? { [id]: { kind: 'unknown', how: 'corrected', time } } : {} };
}

// ── Reading ────────────────────────────────────────────────────────────────
/** Share of each kind in the visible characters below the properties. */
export function shares(text, runs) {
  const count = { m: 0, a: 0, q: 0, u: 0 }; let total = 0;
  each(runs, frontmatter(text).length, text.length, (from, to, mark) => { let seen = 0; for (let i = from; i < to; i++) { const code = text.charCodeAt(i); if (code > 32 && code !== 0xa0 && !isLow(code)) seen++; } count[kindOf(mark)] += seen; total += seen; });
  return { count, total };
}
/** Whole percentages that add up to 100, and never show 0 for something that is there. */
export function percentages({ count, total }) {
  if (!total) return {};
  const exact = Object.entries(count).filter(([, n]) => n).map(([kind, n]) => ({ kind, value: n / total * 100 }));
  for (const item of exact) item.shown = Math.max(1, Math.floor(item.value));
  let rest = 100 - exact.reduce((sum, item) => sum + item.shown, 0);
  const order = [...exact].sort((a, b) => (b.value - b.shown) - (a.value - a.shown));
  for (let i = 0; rest > 0; i++, rest--) order[i % order.length].shown++;
  for (; rest < 0; rest++) exact.reduce((a, b) => b.shown > a.shown ? b : a).shown--;
  return Object.fromEntries(exact.map(item => [item.kind, item.shown]));
}
/** Text of one kind only; the parts are separate lines, so that a search does not match across them. */
export function onlyKind(text, runs, kind) { const parts = []; let last = -1; each(runs, frontmatter(text).length, text.length, (from, to, mark) => { if (kindOf(mark) !== kind) return; if (from === last) parts[parts.length - 1] += text.slice(from, to); else parts.push(text.slice(from, to)); last = to; }); return parts.join('\n'); }

const SENTENCE = /[^\n]*?(?:[.!?。！？…]+["'”’)\]]*(?=\s|$)|(?=\n|$))/gm;
export function sentences(text) { const found = []; for (const match of text.matchAll(SENTENCE)) { if (match[0].trim()) found.push({ from: match.index, to: match.index + match[0].length }); } return found; }
const known = new WeakMap();
const originals = origin => { let set = known.get(origin); if (!set) known.set(origin, set = new Set(sentences(origin.text ?? '').map(({ from, to }) => origin.text.slice(from, to).trim()))); return set; };
/** Sentences in `text` (starting at `offset`) that hold AI text which no longer reads as the AI wrote it. */
export function editedSentences(text, offset, { runs, origins }) {
  const found = []; let first = 0, base = 0; // The run where the current sentence starts; sentences come in order.
  for (const { from, to } of sentences(text)) {
    const spans = new Map();
    while (first < runs.length && base + runs[first][0] <= offset + from) base += runs[first++][0];
    const near = []; for (let i = first, at = base; i < runs.length && at < offset + to; at += runs[i++][0]) near.push(runs[i]);
    if (!near.some(([, mark]) => kindOf(mark) === 'a')) continue;
    each(near, offset + from - base, offset + to - base, (start, end, mark) => { start += base; end += base; if (kindOf(mark) !== 'a') return; const span = spans.get(mark); if (span) span.to = end; else spans.set(mark, { from: start, to: end }); });
    for (const [mark, span] of spans) { const origin = origins[originOf(mark)]; const part = text.slice(span.from - offset, span.to - offset).trim(); if (origin?.text && part && !originals(origin).has(part)) found.push({ from: offset + from, to: offset + to, mark }); }
  }
  return found;
}
/** `AI · claude · 2026-12-09`, for labels. */
export function describe(mark, origins, state = origins[originOf(mark)]?.state) {
  const origin = origins[originOf(mark)] ?? {}, kind = kindOf(mark);
  return [LABELS[kind], origin.tool, origin.model, origin.source, kind === MINE ? { confirmed: '직접 확정', corrected: '출처를 바로잡고 확정', declared: '붙여넣을 때 고름', property: '속성에 표시됨', thought: '내 생각', rewritten: '내 말로 다시 씀', recalled: '다시 떠올림', changed: '바뀐 생각' }[origin.how] : '', origin.time?.slice(0, 10), { unchecked: '미확인', checked: '출처 확인', wrong: '틀림', somewrong: '일부 틀림', somechecked: '일부 확인' }[state]].filter(Boolean).join(' · ');
}
/** The label at the start of a text. Its sentences can differ in state, so it speaks for the whole text. */
export const describeText = (mark, origins) => describe(mark, origins, origins[originOf(mark)]?.about);
/** Marks that differ only in the state shown belong to one text, which gets one label. */
export const textOf = (mark, origins) => mark && (origins[originOf(mark)]?.base ?? mark);

// ── The `authorship` property ──────────────────────────────────────────────
/** The value other apps should see, or null when the note does not need one. */
export function propertyFor(text, runs) {
  const { count, total } = shares(text, runs), current = frontmatter(text).props.find(([key]) => key.toLowerCase() === 'authorship')?.[1];
  if (!total || (current === undefined && !count.a) || (current !== undefined && (Array.isArray(current) || !['ai', 'mixed', 'human', ''].includes(String(current).toLowerCase())))) return null;
  return count.a === total ? 'ai' : count.m === total ? 'human' : 'mixed';
}
/** The one change that brings the property up to date, or null. */
export function propertyChange(text, runs) {
  const value = propertyFor(text, runs); if (!value) return null;
  const front = frontmatter(text);
  if (!front.length) return { from: 0, to: 0, insert: `---\nauthorship: ${value}\n---\n` };
  const head = text.slice(0, front.length), line = head.match(/^(authorship:)([^\n]*)$/mi);
  if (line) { const next = line[1] + ' ' + value; return line[2].trim().toLowerCase() === value ? null : { from: line.index, to: line.index + line[0].length, insert: next }; }
  if (front.props.some(([key]) => key.toLowerCase() === 'authorship') || !canAdd(head)) return null; // Written in a way we do not rewrite.
  const close = head.lastIndexOf('---');
  return { from: close, to: close, insert: `authorship: ${value}\n` };
}
/** Every mark of `extra` that says more than 출처 모름, laid over what is still unknown. */
export function overlay(marks, extra) {
  const pieces = [];
  each(extra.runs, 0, lengthOf(extra.runs), (from, to, mark) => { if (kindOf(mark) !== UNKNOWN) each(marks.runs, from, to, (a, b, old) => { if (kindOf(old) === UNKNOWN && !isCorrected(old, marks.origins)) pieces.push({ from: a, to: b, mark }); }); });
  return pieces.length ? { runs: paint(marks.runs, pieces), origins: { ...extra.origins, ...marks.origins } } : marks;
}
