// Own thoughts next to AI text: what is folded, what was checked, what to ask today (docs/growth.md).
// Pure: no DOM, files or CodeMirror. Positions are UTF-16 units of the note, as in authorship/core.js.
import { each, fill, kindOf, MINE, newId, originOf, paint, sentences, slice, splice, UNKNOWN } from './authorship/core.js';
import { localDay } from './core.js';
import { frontmatter, info, unclosed } from './notes.js';
import { reader } from './reading-marks.js';
import { quickHash } from './shared/growth.js';

/** Days until a passage is asked again. The last one repeats. */
export const INTERVALS = [3, 7, 21, 60, 180];
export const PER_DAY = 5;
export const FOLD_MIN = 20;   // Visible characters; a single AI word in an own sentence is not folded.
export const OWN_MIN = 5;     // Letters typed by the person before a text counts as 내 지식.
export const QUOTE_MAX = 5000;
export const STATES = { unchecked: '미확인', checked: '출처 확인', wrong: '틀림' };
export const RESULTS = { right: '맞았어요', partly: '일부만 맞았어요', wrong: '달랐어요' };
export const HEADINGS = { thought: '내 생각', rewrite: '내 말로', answer: '다시 떠올린 기록', change: '바뀐 생각' };
const HOW = { thought: 'thought', rewrite: 'rewritten', answer: 'recalled', change: 'changed' };

export const entry = (type, data = {}, now = new Date()) => ({ id: newId(), type, time: now.toISOString(), day: localDay(now), ...data });
const visible = text => text.replace(/\s/g, '').length;
const letters = text => text.match(/[\p{L}\p{N}]/gu)?.length ?? 0;

// ── AI text and its state ──────────────────────────────────────────────────
const keys = new WeakMap();
const keyOf = origin => { let key = keys.get(origin); if (key === undefined) keys.set(origin, key = origin.text ? quickHash(origin.text) : ''); return key; };
/** How an entry points to AI text. The id can differ between two programs that read the same notation; the text cannot. */
export const sourceOf = (mark, origins) => { const id = originOf(mark), origin = origins[id]; return kindOf(mark) === 'a' && origin ? { id, key: keyOf(origin) } : null; };
const refers = (item, source) => Boolean(source) && Array.isArray(item.sources) && item.sources.some(one => one?.id === source.id || (one?.key && one.key === source.key));
/** `[{ from, to, mark }]` for the AI text in a range. */
export function aiPieces(text, { runs }, from = 0, to = text.length) { const found = []; each(runs, Math.max(from, frontmatter(text).length), to, (a, b, mark) => { if (kindOf(mark) === 'a') found.push({ from: a, to: b, mark }); }); return found; }
export const sourcesIn = (pieces, origins) => { const found = new Map(); for (const { mark } of pieces) { const source = sourceOf(mark, origins); if (source) found.set(source.id, source); } return [...found.values()]; };
/** The same pieces, cut where the state changes: `{ from, to, mark, state, about }`. AI text starts as 미확인. `about` is the state of the whole text with that mark. */
export function states(text, marks, entries) {
  const checks = entries.filter(item => item.type === 'check' && Object.hasOwn(STATES, item.state)), result = [], known = new Map();
  let lines; const near = piece => (lines ??= sentences(text)).filter(line => line.from < piece.to && line.to > piece.from);
  for (const piece of aiPieces(text, marks)) {
    if (!known.has(piece.mark)) { const source = sourceOf(piece.mark, marks.origins); known.set(piece.mark, checks.filter(item => refers(item, source))); }
    const mine = known.get(piece.mark), whole = mine.findLastIndex(item => !item.quote);
    let runs = [[piece.to - piece.from, mine[whole]?.state ?? 'unchecked']]; const part = text.slice(piece.from, piece.to);
    for (const item of mine.slice(whole + 1)) for (const { from, to } of sentences(String(item.quote))) {
      const words = item.quote.slice(from, to).trim(), found = [];
      for (let at = part.indexOf(words); at >= 0; at = part.indexOf(words, at + words.length)) found.push({ from: at, to: at + words.length, mark: item.state });
      // A wrong sentence that was edited is not checked by that, even if the rest of the text is.
      if (item.state === 'wrong' && !text.includes(words)) for (const line of near(piece)) if (likeness(text.slice(line.from, line.to), words) >= .5) found.push({ from: Math.max(0, line.from - piece.from), to: Math.min(part.length, line.to - piece.from), mark: 'unchecked' });
      runs = paint(runs, found);
    }
    let at = piece.from; for (const [length, state] of runs) result.push({ from: at, to: at += length, mark: piece.mark, state });
  }
  const kinds = new Map(); for (const { from, to, mark, state } of result) if (/\S/.test(text.slice(from, to))) kinds.set(mark, (kinds.get(mark) ?? new Set()).add(state));
  for (const item of result) { const all = kinds.get(item.mark); item.about = !all || all.size === 1 ? [...all ?? [item.state]][0] : all.has('wrong') ? 'somewrong' : 'somechecked'; }
  return result;
}
/** Marks for display only: each state gets an origin of its own, so that labels can name it. */
export function dressed(marks, pieces) {
  if (!pieces.length) return marks;
  const origins = { ...marks.origins }, changes = [], read = reader(marks);
  // A piece can be older than the marks, so it only counts where that AI text still is.
  for (const { from, to, mark, state, about } of pieces) for (const [a, b, now] of read(from, to)) if (now === mark) { const id = `${originOf(mark)}.${state}`; origins[id] ??= { ...marks.origins[originOf(mark)], kind: 'ai', state, about, base: mark }; changes.push({ from: a, to: b, runs: [[b - a, 'a:' + id]] }); }
  return changes.length ? { runs: splice(marks.runs, changes), origins } : marks;
}
/** Whole sentences around a selection, but never beyond the AI text it lies in. */
export function snap(text, from, to) { const lines = sentences(text.slice(0, text.indexOf('\n', to) < 0 ? text.length : text.indexOf('\n', to))).filter(item => item.to > from && item.from < to); return lines.length ? { from: lines[0].from, to: lines.at(-1).to } : { from, to }; }

/** AI text that is shown away from its note, with its marks: those of the note where the text is still known, otherwise of its first source. */
export function quoted(text, marks, sources = []) {
  const origins = { ...marks.origins }, ids = sources.map(source => Object.hasOwn(origins, source?.id) ? source.id : Object.keys(origins).find(id => origins[id].kind === 'ai' && source?.key && keyOf(origins[id]) === source.key)).filter(Boolean);
  if (!ids.length) { ids.push('quoted'); origins.quoted = { kind: 'ai' }; }
  let runs = fill(text.length, 'a:' + ids[0]);
  for (const id of ids.slice(1)) for (const { from, to } of sentences(origins[id].text ?? '')) { const line = origins[id].text.slice(from, to).trim(); for (let at = text.indexOf(line); at >= 0; at = text.indexOf(line, at + line.length)) runs = paint(runs, [{ from: at, to: at + line.length, mark: 'a:' + id }]); }
  return { runs, origins };
}

// ── Folding ────────────────────────────────────────────────────────────────
/** Pieces of text joined where only space lies between them, without space at the ends. */
function joined(text, pieces) {
  const found = [];
  for (const { from, to } of pieces) { const last = found.at(-1); if (last && !/\S/.test(text.slice(last.to, from))) last.to = to; else found.push({ from, to }); }
  return found.map(({ from, to }) => { const part = text.slice(from, to), start = part.length - part.trimStart().length; return { from: from + start, to: from + Math.max(start, part.trimEnd().length) }; }).filter(item => item.to > item.from);
}
export const foldingOff = entries => entries.findLast(item => item.type === 'fold')?.value === 'off';
/** Parts of the note to fold: AI text that no thought was written about yet. `opened` holds origin ids unfolded by hand. */
export function folded(text, marks, entries, opened = new Set()) {
  const thoughts = entries.filter(item => item.type === 'thought');
  const closed = aiPieces(text, marks).filter(({ mark }) => !opened.has(originOf(mark)) && !thoughts.some(item => refers(item, sourceOf(mark, marks.origins))));
  return joined(text, closed).filter(({ from, to }) => visible(text.slice(from, to)) >= FOLD_MIN);
}
/** The text with parts replaced by a label. The number of lines stays, because headings and tasks are found by line. */
export function veil(text, marks, parts, label) {
  if (!parts.length) return { text, marks };
  const changes = parts.map(({ from, to }) => ({ from, to, insert: label(text.slice(from, to)) + '\n'.repeat(text.slice(from, to).split('\n').length - 1) }));
  return { text: changes.reduceRight((result, { from, to, insert }) => result.slice(0, from) + insert + result.slice(to), text), marks: { origins: marks.origins, runs: splice(marks.runs, changes.map(({ from, to, insert }) => ({ from, to, runs: fill(insert.length, MINE) }))) } };
}

// ── Comparing texts ────────────────────────────────────────────────────────
// Letters that are often particles are left out on both sides, wherever they are. That needs no word
// limits, so it also works when the spacing differs.
const PLAIN = /[^\p{L}\p{N}]|[은는이가을를에의도로와과만]/gu;
const pairs = text => { const plain = text.normalize('NFC').toLowerCase().replace(PLAIN, ''), found = new Map(); if (plain.length === 1) found.set(plain, 1); for (let i = 1; i < plain.length; i++) { const pair = plain[i - 1] + plain[i]; found.set(pair, (found.get(pair) ?? 0) + 1); } return { found, size: Math.max(plain.length - 1, plain.length ? 1 : 0) }; };
const overlap = (a, b) => { if (!a.size || !b.size) return 0; let same = 0; for (const [pair, count] of a.found) same += Math.min(count, b.found.get(pair) ?? 0); return 2 * same / (a.size + b.size); };
/** 0 to 1: how much two texts share, whatever their particles and spacing. */
export const likeness = (a, b) => overlap(pairs(a), pairs(b));
const SAME = .75, SHARE = .7;
/** Are most sentences of `own` nearly the same as sentences of `ai`? Rough: it compares letters, not meaning. */
export function isClose(own, ai) {
  const parts = text => sentences(text).map(({ from, to }) => pairs(text.slice(from, to))).filter(item => item.size), theirs = sentences(ai).slice(0, 2000).map(({ from, to }) => ai.slice(from, to));
  const known = theirs.flatMap((line, i) => [pairs(line), ...(theirs[i + 1] ? [pairs(line + theirs[i + 1])] : [])]);
  let total = 0, same = 0; for (const mine of parts(own)) { total += mine.size; if (known.some(item => overlap(mine, item) >= SAME)) same += mine.size; }
  return total > 0 && same / total >= SHARE;
}
/** Where a passage is now: exactly, or the paragraphs most like it. */
export function locate(text, quote) {
  const start = frontmatter(text).length, exact = text.indexOf(quote, start); if (exact >= 0) return { from: exact, to: exact + quote.length, exact: true };
  const blocks = []; for (const match of text.slice(start).matchAll(/[^\n]*\S[^\n]*(?:\n[^\n]*\S[^\n]*)*/g)) blocks.push({ from: start + match.index, to: start + match.index + match[0].length });
  const count = Math.max(1, quote.trim().split(/\n\s*\n/).length), wanted = pairs(quote); let best = null, most = .5;
  for (let i = 0; i < blocks.length; i++) { const last = blocks[Math.min(i + count, blocks.length) - 1], score = overlap(wanted, pairs(text.slice(blocks[i].from, last.to))); if (score > most) { most = score; best = { from: blocks[i].from, to: last.to, exact: false }; } }
  return best;
}

// ── Subjects ───────────────────────────────────────────────────────────────
/** `노트 제목 › 소제목` for a place in a note. A heading written by an AI that nobody checked is not used. */
export function subjectAt(note, marks, entries, position = 0) {
  const { headings } = info(note), line = note.content.slice(0, position).split('\n').length - 1, bad = states(note.content, marks, entries).filter(item => item.state !== 'checked'), starts = [0];
  for (let at = note.content.indexOf('\n'); at >= 0; at = note.content.indexOf('\n', at + 1)) starts.push(at + 1);
  const ours = Object.values(HEADINGS), heading = position > 0 && headings.findLast(item => item.line <= line && !ours.includes(item.text) && !bad.some(piece => piece.from < (starts[item.line + 1] ?? note.content.length) && piece.to > starts[item.line]));
  return heading && heading.text && heading.text !== note.title ? `${note.title} › ${heading.text}` : note.title;
}
export const questionFor = subject => `“${subject}”에 대해 기억나는 것을 써 보세요.`;

// ── Asking again ───────────────────────────────────────────────────────────
export const addDays = (day, count) => { const [y, m, d] = day.split('-').map(Number); return localDay(new Date(y, m - 1, d + count, 12)); };
export const daysBetween = (from, to) => { const at = day => { const [y, m, d] = day.split('-').map(Number); return Date.UTC(y, m - 1, d); }; return Math.round((at(to) - at(from)) / 864e5); };
/** `3, 7, 21` from the settings, or null if that is not a growing list. */
export function parseIntervals(text) { const list = String(text).split(/[\s,]+/).filter(Boolean).map(Number); return list.length && list.length <= 12 && list.every((days, i) => Number.isInteger(days) && days > 0 && days <= 3650 && (!i || days > list[i - 1])) ? list : null; }
/** What was put up for recall in one note, with the day it is next asked. */
export function recalls(entries, intervals = INTERVALS, today = localDay()) {
  const sane = addDays(today, 1); // A later day came from a clock that was wrong. One day can be another time zone.
  const stopped = new Set(entries.filter(item => item.type === 'stop').map(item => item.recall));
  return entries.filter(item => item.type === 'recall' && /^\d{4}-\d{2}-\d{2}$/.test(item.day) && !stopped.has(item.id)).map(item => {
    // Two programs may both have asked on one day; the later answer counts.
    const answers = [...new Map(entries.filter(one => one.type === 'answer' && one.recall === item.id && Object.hasOwn(RESULTS, one.result) && /^\d{4}-\d{2}-\d{2}$/.test(one.day)).map(one => [one.day, one])).values()];
    let step = 0, last = item.day;
    for (const { result, day } of answers) { step = result === 'right' ? step + 1 : result === 'wrong' ? 0 : step; if (day <= sane) last = day; }
    return { item, answers, last, due: last > sane ? today : addDays(last, intervals[Math.min(step, intervals.length - 1)]) };
  });
}
/** How many questions were answered on a day, also those that are not asked any more. */
export const answeredOn = (entries, day) => new Set(entries.filter(item => item.type === 'answer' && item.day === day && Object.hasOwn(RESULTS, item.result)).map(item => item.recall)).size;
/** Up to `most` questions a day, those that wait longest first. `list` holds `{ note, item, due, last, answers }`. */
export function todays(list, day, most = PER_DAY, done = list.filter(one => one.answers.at(-1)?.day === day).length) {
  return list.filter(one => one.due <= day && one.answers.at(-1)?.day !== day).sort((a, b) => a.due < b.due ? -1 : a.due > b.due ? 1 : a.item.id < b.item.id ? -1 : 1).slice(0, Math.max(0, most - done));
}
const without = '*뺀 AI 글*';
/** Text to show after the answer, or null while it must not be asked: AI text that is unchecked or wrong never comes up. */
export function shownFor(note, marks, entries, item) {
  const text = note.content, bad = states(text, marks, entries).filter(piece => piece.state !== 'checked' && visible(text.slice(piece.from, piece.to)));
  if (item.quote) {
    const at = locate(text, item.quote);
    if (at) return bad.some(piece => piece.from < at.to && piece.to > at.from) ? null : { text: text.slice(at.from, at.to), marks: { origins: marks.origins, runs: slice(marks.runs, at.from, at.to) }, changed: !at.exact, left: 0 };
    return item.sources?.length ? null : { text: item.quote, marks: null, gone: true, left: 0 };
  }
  // Earlier answers are not what is being asked about.
  const own = sectionOf(note, HEADINGS.answer), front = frontmatter(text).length, end = own ? own.from : text.length, parts = joined(text, bad).filter(piece => piece.from < end);
  const drop = own ? splice(marks.runs, [{ from: own.from, to: own.to, runs: [] }]) : marks.runs, whole = own ? text.slice(0, own.from) + text.slice(own.to) : text, size = own ? own.to - own.from : 0;
  const moved = [...parts, ...(own ? joined(text, bad).filter(piece => piece.from >= own.to).map(piece => ({ from: piece.from - size, to: piece.to - size })) : [])];
  const shown = veil(whole, { runs: drop, origins: marks.origins }, moved, () => without);
  if (!visible(shown.text.slice(front).replaceAll(without, ''))) return null;
  return { ...shown, left: moved.length };
}

// ── Writing into the note ──────────────────────────────────────────────────
/** The part below one of our headings, up to the next heading of the same level. */
function sectionOf(note, title) {
  const { headings } = info(note), at = headings.findIndex(item => item.level === 2 && item.text === title); if (at < 0) return null;
  const lines = note.content.split('\n'), start = line => lines.slice(0, line).reduce((sum, text) => sum + text.length + 1, 0), next = headings.slice(at + 1).find(item => item.level <= 2);
  return { from: start(headings[at].line), to: next ? start(next.line) : note.content.length };
}
/**
 * The one insertion that puts own text into a note, below its heading at the end. `value` is `{ text, marks }`
 * from the editor. Only what was typed there gets the id of the entry; pasted text keeps its own origin.
 */
export function insertion(note, type, id, { text, marks }, { subject, day, result = '' }, time) {
  const content = note.content, front = frontmatter(content).length, section = sectionOf(note, HEADINGS[type]);
  const start = text.length - text.trimStart().length, own = text.trim(), limit = section ? section.to : content.length;
  let at = Math.max(front, content.slice(0, limit).trimEnd().length);
  const about = [`**${subject.replace(/[*\n]/g, ' ').trim()}**`, day, RESULTS[result]].filter(Boolean).join(' · ') + '\n\n';
  const gap = position => position > front ? '\n\n' : position && content[position - 1] !== '\n' ? '\n' : '';
  let head = gap(at) + (section ? '' : `## ${HEADINGS[type]}\n\n`) + about, tail = at < content.length && content[at] !== '\n' ? '\n\n' : '';
  // In a comment or code that is still open nobody would see it, so the text goes to the top.
  if (unclosed(content.slice(0, at))) { at = front; head = gap(at) + `## ${HEADINGS[type]}\n\n` + about; tail = '\n\n'; }
  const mark = MINE + ':' + id, runs = slice(marks.runs, start, start + own.length).map(([length, old]) => [length, old === MINE ? mark : old]);
  return { from: at, insert: head + own + tail, runs: [...fill(head.length, UNKNOWN), ...runs, ...fill(tail.length, UNKNOWN)], origins: { ...marks.origins, [id]: { kind: 'me', how: HOW[type], time } } };
}
const typed = (text, runs, wanted) => { const parts = []; let at = 0; for (const [length, mark] of runs) { if (mark === wanted) parts.push(text.slice(at, at + length)); at += length; } return parts.join('').trim(); };
/** What the person typed in a dialog, without anything pasted. */
export const typedText = ({ text, marks }) => typed(text, marks.runs, MINE);
export const countsAsOwn = value => letters(typedText(value)) >= OWN_MIN;
/** 내 지식 of one note: text written in own words that is still there, without versions that were written again later. */
export function knowledge(note, marks, entries) {
  const found = entries.filter(item => item.type === 'rewrite').map(item => ({ note, item, text: typed(note.content, marks.runs, MINE + ':' + item.id) })).filter(({ text }) => letters(text) >= OWN_MIN), before = new Map(entries.map(item => [item.id, item.type === 'rewrite' && item.replaces])), old = new Set();
  for (const { item } of found) for (let id = item.replaces; id && id !== item.id && !old.has(id); id = before.get(id)) old.add(id);
  return found.filter(({ item }) => !old.has(item.id));
}

// ── A month ────────────────────────────────────────────────────────────────
export const GAPS = [['일주일 안', 7], ['한 달 안', 31], ['한 달 넘게 지난 뒤', Infinity]];
/** Counts and subjects of one month (`2026-12`). `all` holds `{ note, entries }`. */
export function monthly(all, month) {
  const inMonth = item => String(item.day).startsWith(month + '-'), gaps = GAPS.map(([name]) => ({ name, right: 0, partly: 0, wrong: 0 })), list = type => all.flatMap(({ note, entries }) => entries.filter(item => item.type === type && inMonth(item)).map(item => ({ note, item }))).sort((a, b) => a.item.time < b.item.time ? 1 : -1);
  for (const { entries } of all) {
    const added = new Map(entries.filter(item => item.type === 'recall').map(item => [item.id, item.day])), last = new Map(added);
    const answers = new Map(entries.filter(item => item.type === 'answer' && added.has(item.recall) && Object.hasOwn(RESULTS, item.result)).map(item => [item.recall + item.day, item]));
    for (const item of answers.values()) { if (inMonth(item)) gaps[GAPS.findIndex(([, days]) => daysBetween(last.get(item.recall), item.day) <= days)][item.result]++; last.set(item.recall, item.day); }
  }
  return { gaps, asked: gaps.reduce((sum, gap) => sum + gap.right + gap.partly + gap.wrong, 0), rewritten: list('rewrite'), changed: list('change') };
}

// ── Finding the note again ─────────────────────────────────────────────────
/** Are these entries of this note, whatever its name? AI text or a passage does not tell: two notes may have the same. */
export const belongs = (value, text, origins) => (/\S/.test(text) && value.seen?.print === quickHash(text)) || value.entries.some(item => Object.hasOwn(origins ?? {}, item.id));
/** Has a file with the same name become another note? Only if no 12 letters in a row are left, and there was enough to tell. */
export function isOther(old, now) {
  const [a, b] = [old, now].map(bare); return a.length >= 2 * RUN && Boolean(b) && !shares(a, b);
}
/** The words alone: ticking a list or making a line a heading makes no other note. */
const RUN = 12, bare = text => text.slice(frontmatter(text).length).replace(/[-*+#\s]/g, '').replace(/\[[xX]?\]/g, '');
/** Do both have the same `RUN` letters in a row, or is all of a shorter one in the other? A few letters say nothing. */
function shares(a, b) {
  const size = Math.min(RUN, a.length), known = new Set(); if (size < 5) return false;
  for (let i = 0; i + size <= a.length; i++) known.add(a.slice(i, i + size)); for (let i = 0; i + size <= b.length; i++) if (known.has(b.slice(i, i + size))) return true; return false;
}
/** Some of the text that entries are about, from all over a long one: without it nobody could tell later whether a note with that name still is the one. */
export const aboutOf = text => { const all = bare(text); return all.length <= 4000 ? all : Array.from({ length: 64 }, (_, i) => all.substr(Math.floor(i * (all.length - 60) / 63), 60)).join(''); };
export const isAbout = (about, text) => typeof about === 'string' && shares(about, bare(text));
/** Can these entries be of a note that has the same name? */
export function mayBelong(value, text, origins) {
  if (belongs(value, text, origins)) return true;
  const known = new Set(), prints = new Set(); for (const [id, origin] of Object.entries(origins ?? {})) { known.add(id); if (origin.kind === 'ai' && origin.text?.length >= FOLD_MIN) prints.add(keyOf(origin)); }
  return value.entries.some(item => known.has(item.id) || (Array.isArray(item.sources) && item.sources.some(one => known.has(one?.id) || prints.has(one?.key))) || (item.type === 'recall' && item.quote?.length >= FOLD_MIN && text.includes(item.quote)));
}
