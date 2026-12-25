// Keeps marks in step with a CodeMirror 6 editor. Only @codemirror/* is imported, never bundled for the
// Obsidian plugin, because Obsidian provides the same instances.
import { invertedEffects } from '@codemirror/commands';
import { Annotation, EditorState, Facet, StateEffect, StateField, Transaction } from '@codemirror/state';
import { Decoration, EditorView, ViewPlugin } from '@codemirror/view';
import { confirmation, correction, describe, describeText, each, editedSentences, fill, follow, kindOf, lengthOf, markAt, MINE, newId, originOf, paint, shared, slice, splice, textOf, UNKNOWN } from './core.js';

/**
 * Where text came from when the app itself inserted it: `{ kind, runs?, origins? }`.
 * external, template, format, link, task, rename, property. `runs` describe one inserted text exactly.
 */
export const origin = Annotation.define();
/**
 * Says where the text of a transaction came from when the editor belongs to another app: a function that
 * returns `{ kind }` as above or null. `changed` is text from outside: what stayed the same keeps its marks.
 */
const classifiers = Facet.define();
const told = tr => { for (const classify of tr.startState.facet(classifiers)) { const found = classify(tr); if (found) return found; } return null; };
/**
 * What the last DOM event said about the text in this transaction. `typed` is the text of a real key press or
 * the text that the input method handed over: only as much of a transaction as this accounts for is 내 글.
 */
export const evidence = Annotation.define();
/** The text of a key press, for tests and for code that has no DOM events. */
export const typedText = Annotation.define();

/** Replace all marks, for a note that was opened or changed by another program. */
export const setMarks = StateEffect.define();
const addOrigins = StateEffect.define();
const mapPieces = (pieces, change) => {
  const kept = [];
  change.iterGaps((from, to, length) => { for (const piece of pieces) { const start = Math.max(piece.from, from), end = Math.min(piece.to, from + length); if (start < end) kept.push({ ...piece, from: start - from + to, to: end - from + to }); } });
  return kept.sort((a, b) => a.from - b.from);
};
/** Change marks of text that stays. Positions refer to the document after the transaction. */
export const paintMarks = StateEffect.define({ map: (pieces, change) => mapPieces(pieces, change) });

/**
 * Deleted text and its marks, kept with the undo step. It has no positions on purpose: when another
 * change comes in between, the history moves them as if they belonged to a different document.
 */
const deleted = StateEffect.define();
const sameRuns = (a, b) => a.length === b.length && a.every(([length, mark], i) => length === b[i][0] && mark === b[i][1]);
const join = parts => splice([], [{ from: 0, to: 0, runs: parts }]);
/** Two possible answers: 내 글 only where both agree. */
function cautious(a, b) {
  if (sameRuns(a, b)) return a;
  const parts = []; let at = 0;
  for (const [length, mark] of a) { each(b, at, at + length, (from, to, other) => parts.push([to - from, mark === other || kindOf(mark) === 'a' ? mark : kindOf(other) === 'a' ? other : UNKNOWN])); at += length; }
  return join(parts);
}
const isPair = (text, at) => /^[\ud800-\udbff][\udc00-\udfff]$/.test(text.slice(at, at + 2));
function restored(text, effects) {
  if (!text) return [];
  const all = effects.flat(), joined = parts => ({ text: parts.map(part => part.text).join(''), runs: join(parts.flatMap(part => part.runs)) });
  // Backspace leaves the newest deletion first, forward delete the oldest.
  const orders = effects.length > 1 ? [joined(all), joined([...effects].reverse().flat())] : [];
  const whole = [...orders.filter(part => part.text === text), ...all.filter(part => part.text === text)];
  if (whole.length) return whole.map(part => part.runs).reduce(cautious);
  const sources = [...orders, ...all], result = []; let at = 0;
  while (at < text.length) {
    let best = 0;
    for (const { text: source } of sources) { let length = best + 1; while (at + length <= text.length && source.includes(text.slice(at, at + length))) best = length++; }
    if (best && isPair(text, at + best - 1)) best--; // Many characters outside the BMP share their first half.
    if (!best) { const size = isPair(text, at) ? 2 : 1; result.push([size, UNKNOWN]); at += size; continue; }
    result.push(...matching(text.slice(at, at + best), sources)); at += best;
  }
  // Pieces of several deletions can overlap, so a character is 내 글 only if it was that wherever it was deleted.
  const others = new Set(); for (const { text: source, runs } of all) each(runs, 0, source.length, (from, to, mark) => { if (kindOf(mark) !== MINE) for (const char of source.slice(from, to)) others.add(char); });
  const parts = []; at = 0;
  for (const [length, mark] of result) { if (kindOf(mark) !== MINE) parts.push([length, mark]); else for (const char of text.slice(at, at + length)) parts.push([char.length, others.has(char) ? UNKNOWN : mark]); at += length; }
  return join(parts);
}

// Exact names: `isUserEvent('input')` would also accept what other plugins call `input.something`.
const TYPED = new Set(['input.type', 'input.type.compose', 'input.type.compose.start']);
const STRUCTURE = new Set(['input', 'input.indent']);
/** Line breaks, indents, list, quote and task marks: what Enter, Tab and format commands add for the person. */
const isStructure = text => /^(?:[\s>*_`~=|#+-]|\d+[.)]|\[[ xX]?\]|\[\[|\]\])*$/.test(text);
/**
 * Nobody types this many characters in one go, or in a quick run of several at a time: dictation, text
 * tools and AI writers insert this way. An input method may hand over a whole sentence.
 */
const BURST = 20, COMPOSED = 100, RUN_GAP = 500;
const characters = text => text.match(/[^\p{M}\p{Cf}\p{Emoji_Modifier}]/gu)?.length ?? 0;

const MATCHES = 200;
/** What is known about `text` when only its words are known: 내 글 only if it is that wherever it appears. */
function matching(text, sources) {
  const found = [];
  for (const source of sources) for (let at = source.text.indexOf(text); at >= 0; at = source.text.indexOf(text, at + 1)) {
    if (found.length === MATCHES) return found.reduce(cautious).map(([length, mark]) => [length, kindOf(mark) === MINE ? UNKNOWN : mark]);
    found.push(slice(source.runs, at, at + text.length));
  }
  return found.length ? found.reduce(cautious) : null;
}
/** Look the text up without the line breaks around it: moving a line shifts them to the other side. */
function trimmed(text, find) {
  const runs = find(text); if (runs) return runs;
  const core = text.replace(/^\n|\n$/g, ''); if (!core || core === text) return null;
  const inner = find(core); if (!inner) return null;
  const head = text.startsWith('\n') ? 1 : 0;
  return [...(head ? [[1, inner[0][1]]] : []), ...inner, ...(text.length - core.length > head ? [[1, inner.at(-1)[1]]] : [])];
}
/** Marks for text that also exists in `sources`, or null. A source that is just this text comes first. */
function carried(text, sources) {
  const whole = sources.flatMap(({ text: source, runs }) => { const core = source.replace(/^\n|\n$/g, ''); return core === source ? [{ text: source, runs }] : [{ text: source, runs }, { text: core, runs: slice(runs, source.startsWith('\n') ? 1 : 0, (source.startsWith('\n') ? 1 : 0) + core.length) }]; });
  return trimmed(text, part => { const same = whole.filter(source => source.text === part); return same.length ? same.map(source => source.runs).reduce(cautious) : null; }) ?? trimmed(text, part => matching(part, sources));
}
/** Text from our own clipboard. With as many cursors as lines, each cursor gets one line. */
function pasted(text, clip, index, count) {
  const lines = clip.text.split('\n');
  if (count > 1 && lines.length === count) { let at = 0; for (let i = 0; i < index; i++) at += lines[i].length + 1; const line = trimmed(text, part => part === lines[index] ? slice(clip.runs, at, at + part.length) : null); if (line) return line; }
  return carried(text, [clip]);
}
/** A copied line stands right before or after the place where the copy goes. */
function besideLine(text, doc, runs, from) {
  const size = text.length - 1, found = [];
  // Text that starts and ends with a line break can fit both ways, so the break is added on the side that matched.
  if (text.endsWith('\n') && doc.sliceString(from, from + size) === text.slice(0, -1)) { const line = slice(runs, from, from + size); found.push(join([...line, [1, line.at(-1)?.[1] ?? UNKNOWN]])); }
  if (text.startsWith('\n') && from >= size && doc.sliceString(from - size, from) === text.slice(1)) { const line = slice(runs, from - size, from); found.push(join([[1, line[0]?.[1] ?? UNKNOWN], ...line])); }
  return found.length ? found.reduce(cautious) : null;
}
/** Two characters that changed places. */
function swapped(text, old, runs) {
  const found = []; for (let i = 1; i < old.length; i++) if (old.slice(i) + old.slice(0, i) === text) found.push([...slice(runs, i, old.length), ...slice(runs, 0, i)]);
  return found.length ? found.reduce(cautious) : null;
}

const CLOSES = { '(': ')', '[': ']', '{': '}', '<': '>', '“': '”', '‘': '’', '「': '」', '『': '』', '《': '》', '〈': '〉', '【': '】' };
/** Brackets and marks that the editor closes by itself. */
const isClosing = (part, typed) => part === (CLOSES[typed.at(-1)] ?? (/["'`$%=*_~|]$/.test(typed) ? typed.at(-1) : null));
/** Where `part` stands in `text` as a word of its own, if that is clear. */
function alone(text, part) {
  const word = /[\p{L}\p{N}\p{M}]/u, found = [];
  for (let at = text.indexOf(part); at >= 0; at = text.indexOf(part, at + 1)) if (!(word.test(text[at - 1] ?? '') && word.test(part[0])) && !(word.test(text[at + part.length] ?? '') && word.test(part.at(-1)))) found.push(at);
  return found.length === 1 ? found[0] : -1;
}
/** Runs for `part`, of which the person typed `typed`: those letters are 내 글, `rest` is what others added. */
function accounted(part, typed, rest) {
  if (!part) return [];
  const others = text => fill(text.length, isStructure(text) || isClosing(text, typed) ? MINE : rest);
  if (!typed) return fill(part.length, rest);
  if (typed.includes(part)) return fill(part.length, MINE); // An input method hands over the whole word each time.
  let head = 0, tail = 0;
  for (let size = Math.min(part.length, typed.length); size && !head; size--) if (typed.endsWith(part.slice(0, size))) head = size;
  for (let size = Math.min(part.length, typed.length); size && !tail; size--) { const end = part.slice(-size); if (typed.startsWith(end) || typed.endsWith(end)) tail = size; }
  const at = head < typed.length && tail < typed.length ? alone(part, typed) : -1;
  const [from, to] = at >= 0 ? [at, at + typed.length] : head >= tail ? [0, head] : [part.length - tail, part.length];
  return from === to ? others(part) : [...others(part.slice(0, from)), ...fill(to - from, MINE), ...others(part.slice(to))];
}
/** Does this transaction put in exactly the letter of a key press? */
const isKey = (tr, typed) => { let same = Boolean(typed); tr.changes.iterChanges((from, to, _a, _b, insert) => { const old = tr.startState.doc.sliceString(from, to), next = insert.toString(), { head, tail } = shared(old, next); if (next.slice(head, next.length - tail) !== typed) same = false; }, true); return same; };
/** A key press counts where the cursor was, not for what a plugin changes elsewhere at the same time. */
const atCursor = (tr, from, to) => tr.startState.selection.ranges.some(range => from <= range.to && to >= range.from);

function insertedRuns(tr, runs, from, to, text, index, count) {
  const length = text.length, unknown = fill(length, UNKNOWN);
  if (!length) return [];
  const event = tr.annotation(Transaction.userEvent), own = tr.annotation(origin) ?? told(tr), seen = tr.annotation(evidence);
  if (event === 'undo' || event === 'redo') return restored(text, tr.effects.filter(effect => effect.is(deleted)).map(effect => effect.value));
  const old = tr.startState.doc.sliceString(from, to), oldRuns = slice(runs, from, to);
  // Text that was already there keeps its kind, for example when an input method rewrites a whole word.
  const around = middle => { const { head, tail } = shared(old, text); return [...slice(oldRuns, 0, head), ...middle(text.slice(head, length - tail)), ...slice(oldRuns, old.length - tail, old.length)]; };
  // What was wrapped into something else is still there: `a` in `\frac{a}{}`, also when the key `/` stood behind it.
  const wrapped = (part, was, wasRuns, others) => {
    for (const size of [was.length, /[^\p{L}\p{N}\p{M}\s]$/u.test(was) ? was.length - 1 : 0]) {
      const at = size && was.slice(0, size).trim() && part.length > size ? alone(part, was.slice(0, size)) : -1;
      if (at >= 0) return [...others(part.slice(0, at)), ...slice(wasRuns, 0, size), ...others(part.slice(at + size))];
    }
    return null;
  };
  const compared = () => old ? wrapped(text, old, oldRuns, part => fill(part.length, UNKNOWN)) ?? follow({ runs: oldRuns, origins: {} }, old, text).runs : unknown;
  if (own) {
    if (own.kind === 'changed') return compared();
    if (own.runs) return lengthOf(own.runs) === length ? own.runs : unknown;
    if (own.kind === 'link' || own.kind === 'rename') return fill(length, markAt(runs, to > from ? from : Math.max(0, from - 1)) ?? UNKNOWN);
    if (own.kind === 'format' || own.kind === 'task') return around(part => fill(part.length, isStructure(part) ? MINE : UNKNOWN));
    return around(part => fill(part.length, UNKNOWN));
  }
  if (event === 'input.paste' || event === 'input.drop' || event === 'move.drop') {
    if (seen?.inside) return pasted(text, seen.inside, index, count) ?? unknown;
    return event === 'move.drop' ? carried(text, removed(tr, runs)) ?? unknown : fill(length, seen?.mark ?? UNKNOWN);
  }
  if (event?.startsWith('move.')) return (event === 'move.character' ? swapped(text, old, oldRuns) : null) ?? carried(text, removed(tr, runs)) ?? unknown;
  if (event === 'input.copyline') return besideLine(text, tr.startState.doc, runs, from) ?? unknown;
  const typed = seen?.typed && (count === 1 || atCursor(tr, from, to)) ? seen.typed : '';
  if (TYPED.has(event)) {
    const { head, tail } = shared(old, text), rest = seen?.mark ?? UNKNOWN;
    const others = part => accounted(part, typed, rest);
    return around(part => wrapped(part, old.slice(head, old.length - tail), slice(oldRuns, head, old.length - tail), others) ?? others(part));
  }
  if (STRUCTURE.has(event)) return around(part => fill(part.length, isStructure(part) ? MINE : UNKNOWN));
  // A plugin can take a key and put exactly that letter in by itself.
  if (event === undefined && isKey(tr, typed)) return around(part => fill(part.length, MINE));
  return compared(); // Another plugin or a command, which may replace much more than it changes.
}
const removed = (tr, runs) => { const parts = []; tr.changes.iterChangedRanges((from, to) => { if (to > from) parts.push({ text: tr.startState.doc.sliceString(from, to), runs: slice(runs, from, to) }); }); return parts; };

/** `{ runs, origins }` for the document. Without a record everything starts as 출처 모름. */
export const marks = StateField.define({
  create: state => ({ runs: fill(state.doc.length, UNKNOWN), origins: {} }),
  update(value, tr) {
    let { runs, origins } = value;
    if (tr.docChanged) {
      const changes = [];
      tr.changes.iterChanges((from, to, _a, _b, text) => changes.push({ from, to, text: text.toString() }), true);
      runs = splice(runs, changes.map(({ from, to, text }, i) => ({ from, to, runs: insertedRuns(tr, value.runs, from, to, text, i, changes.length) })));
      const more = { ...tr.annotation(origin)?.origins, ...tr.annotation(evidence)?.origins };
      if (Object.keys(more).length) origins = { ...more, ...origins };
    }
    for (const effect of tr.effects) {
      if (effect.is(setMarks) && lengthOf(effect.value.runs) === tr.newDoc.length) ({ runs, origins } = effect.value);
      else if (effect.is(addOrigins)) origins = { ...origins, ...effect.value };
      else if (effect.is(paintMarks)) runs = paint(runs, effect.value);
    }
    return runs === value.runs && origins === value.origins ? value : { runs, origins };
  },
});
/** Undo brings back text through the history, so its marks have to travel with it. */
const undoable = invertedEffects.of(tr => {
  if (tr.docChanged) { const parts = removed(tr, tr.startState.field(marks).runs); return parts.length ? [deleted.of(parts)] : []; }
  const { runs } = tr.startState.field(marks), pieces = [];
  // `expect`: a later decision about the same text is not undone along with this one.
  for (const effect of tr.effects) if (effect.is(paintMarks)) for (const { from, to, mark, expect } of effect.value) each(runs, from, to, (a, b, old) => { if (expect === undefined || expect === old) pieces.push({ from: a, to: b, mark: old, expect: mark }); });
  return pieces.length ? [paintMarks.of(pieces)] : [];
});

// ── Clipboard and input events ─────────────────────────────────────────────
// Shared by all editors of this window, so that text keeps its marks between notes.
let clip = null;
const plain = text => text.replace(/\r\n?/g, '\n');
/** The selection as CodeMirror copies it: without a selection, the whole line. */
export function copied(state) {
  const { runs, origins } = state.field(marks), parts = []; let last = -1;
  for (const range of state.selection.ranges) if (!range.empty) parts.push([range.from, range.to]);
  if (!parts.length) for (const range of state.selection.ranges) { const line = state.doc.lineAt(range.from); if (line.number > last) parts.push([line.from, Math.min(state.doc.length, line.to + 1)]); last = line.number; }
  const text = [], marked = [];
  parts.forEach(([from, to], i) => { if (i) { text.push('\n'); marked.push([1, UNKNOWN]); } text.push(state.doc.sliceString(from, to)); marked.push(...slice(runs, from, to)); });
  return { text: text.join(''), runs: splice([], [{ from: 0, to: 0, runs: marked }]), origins };
}
/** How many characters a typed transaction adds, without what was there before. */
const typedLength = tr => { let most = 0; tr.changes.iterChanges((from, to, _a, _b, text) => { const old = tr.startState.doc.sliceString(from, to), next = text.toString(), { head, tail } = shared(old, next), part = next.slice(head, next.length - tail); most = Math.max(most, isStructure(part) ? 0 : characters(part)); }, true); return most; };
/** The same for a quick run. What a plugin makes of one key press does not count, and gets no question. */
const runLength = (tr, typed) => typed && characters(typed) < 2 ? 0 : typedLength(tr);
const isRun = (last, tr) => tr.annotation(Transaction.time) - last.time < RUN_GAP;
/** The latest quick run of input events that brought several characters each: where they are, and how many. */
const quickRun = StateField.define({
  create: () => ({ time: -Infinity, total: 0, pieces: [], id: null }),
  update(last, tr) {
    if (!tr.docChanged) return last;
    const pieces = last.pieces.length ? mapPieces(last.pieces, tr.changes) : last.pieces, length = tr.annotation(Transaction.userEvent) === 'input.type' ? runLength(tr, tr.annotation(evidence)?.typed) : 0;
    if (length < 2) return pieces === last.pieces ? last : { ...last, pieces };
    const more = []; tr.changes.iterChangedRanges((_a, _b, from, to) => { if (to > from) more.push({ from, to }); });
    const next = isRun(last, tr) ? { total: last.total + length, pieces: [...pieces, ...more].sort((a, b) => a.from - b.from) } : { total: length, pieces: more };
    return { ...next, time: tr.annotation(Transaction.time), id: tr.annotation(evidence)?.id ?? null };
  },
});
/** Stays the same object while one editor shows one note. */
const editing = StateField.define({ create: () => ({}), update: value => value });
const HANDED = 250;
function events({ onPaste }) {
  // Text that a key press or the input method just handed over: `texts` is certain, `key` only until the end of
  // this event, for plugins that take the key and insert something themselves. Each editor can use it once.
  let handed = null;
  const hand = (text, isKey) => {
    const time = performance.now(), last = handed && !handed.users.size && time - handed.time < HANDED ? handed : null;
    const next = handed = isKey ? { time, key: text, texts: last?.texts ?? [], users: new Set() } : { time, key: '', texts: [...last?.texts ?? [], text], users: new Set() };
    if (isKey) setTimeout(() => { next.key = ''; }, 0);
  };
  const typedFor = state => handed && performance.now() - handed.time < HANDED && !handed.users.has(state.field(editing)) ? handed.texts.join('') + handed.key : '';
  let now = null; // Evidence for the transaction this DOM event is about to cause.
  const during = value => { now = value; queueMicrotask(() => setTimeout(() => { if (now === value) now = null; }, 0)); };
  const arrived = text => {
    text = plain(text);
    if (clip && (clip.text === text || clip.text === text + '\n')) return { inside: clip, origins: clip.origins };
    const id = newId(); return { mark: 'u:' + id, id, origins: { [id]: { kind: 'unknown', how: 'paste', time: new Date().toISOString() } } };
  };
  return [
    EditorView.domEventObservers({
      copy(_event, view) { clip = copied(view.state); }, cut(_event, view) { clip = copied(view.state); }, dragstart(_event, view) { clip = copied(view.state); },
      paste(event) { during(arrived(event.clipboardData?.getData('text/plain') ?? '')); },
      drop(event) { during(arrived(event.dataTransfer?.getData('text/plain') ?? '')); },
      // Writing tools and corrections replace text without a key being pressed for it.
      keydown(event) { if (event.isTrusted && !event.isComposing && !event.metaKey && (!event.ctrlKey || event.altKey)) { const text = { Enter: '\n', Tab: '\t' }[event.key] ?? ([...event.key].length === 1 ? event.key : ''); if (text) { hand(text, true); now = null; } } }, // What a paste brought is in the text already.
      beforeinput(event) {
        if (event.isTrusted) { const text = /^insert(Text|CompositionText|FromComposition)$/.test(event.inputType) ? event.data : /^insert(LineBreak|Paragraph)$/.test(event.inputType) ? '\n' : ''; if (text) { hand(plain(text), false); now = null; } }
        if (/^insert(Replacement|FromYank|FromDrop|FromPaste)/.test(event.inputType)) during({ ...arrived('\0'), replaced: true }); else if (now?.replaced) now = null;
      },
    }),
    EditorState.transactionExtender.of(tr => {
      if (!tr.docChanged || tr.annotation(evidence) || tr.annotation(origin) || told(tr)) return null;
      const event = tr.annotation(Transaction.userEvent), length = TYPED.has(event) ? typedLength(tr) : 0;
      // A corrected word is not worth a question, but it is not known who wrote it either.
      if (now) return { annotations: evidence.of(now.replaced && length <= BURST ? { mark: UNKNOWN } : now) };
      const typed = TYPED.has(event) || event === undefined ? tr.annotation(typedText) ?? typedFor(tr.startState) : '', known = typed ? { annotations: evidence.of({ typed, handed }) } : null;
      if (event === undefined) return isKey(tr, typed) ? known : null;
      const most = event === 'input.type' ? BURST : COMPOSED, asked = more => ({ ...arrived('\0'), ...(typed && characters(typed) <= most ? { typed, handed } : {}), ...more });
      if (event !== 'input.type') return length > COMPOSED ? { annotations: evidence.of(asked()) } : known;
      const last = tr.startState.field(quickRun), part = runLength(tr, typed), run = part > 1 && isRun(last, tr);
      if (length <= BURST && !(run && last.total + part > BURST)) return known;
      const seen = asked(run ? { typed: '', ...(last.id ? { mark: 'u:' + last.id, id: last.id, origins: {} } : {}) } : {}); // Still the same text arriving: ask once.
      return { annotations: evidence.of(seen), effects: run && last.pieces.length ? paintMarks.of(mapPieces(last.pieces, tr.changes).flatMap(({ from, to }) => [MINE, UNKNOWN].map(expect => ({ from, to, mark: seen.mark, expect })))) : [] };
    }),
    EditorView.updateListener.of(update => { for (const tr of update.transactions) { const seen = tr.annotation(evidence); seen?.handed?.users.add(update.state.field(editing)); if (seen?.id && tr.docChanged && (tr.newDoc.length > 0)) { let added = ''; tr.changes.iterChanges((_a, _b, _c, _d, text) => { added += text.toString(); }); if (added.trim() && slicesWith(update.state.field(marks).runs, seen.mark)) onPaste?.(seen.id, added, update.view); } } }),
  ];
}
const slicesWith = (runs, mark) => runs.some(([, item]) => item === mark);

// ── Commands ───────────────────────────────────────────────────────────────
/** Answer the question about a paste. Undoing the paste later still removes the text in one step. */
export function answerPaste(view, id, kind, details = {}) {
  const { runs } = view.state.field(marks), next = kind[0] + ':' + newId(), pieces = [];
  each(runs, 0, view.state.doc.length, (from, to, mark) => { if (mark === 'u:' + id) pieces.push({ from, to, mark: next, expect: mark }); });
  if (!pieces.length) return null;
  view.dispatch({ effects: [addOrigins.of({ [originOf(next)]: { kind: { a: 'ai', q: 'quote', m: 'me' }[next[0]], how: 'declared', time: new Date().toISOString(), ...details } }), paintMarks.of(pieces)], annotations: Transaction.addToHistory.of(false) });
  return next;
}
export function updateOrigin(view, mark, details) { const id = originOf(mark), known = view.state.field(marks).origins[id]; if (known) view.dispatch({ effects: addOrigins.of({ [id]: { ...known, ...details } }), annotations: Transaction.addToHistory.of(false) }); }
const decide = (view, { pieces, origins }, userEvent) => { if (pieces.length) view.dispatch({ effects: [addOrigins.of(origins), paintMarks.of(pieces)], userEvent }); return pieces.reduce((sum, piece) => sum + piece.to - piece.from, 0); };
/** Make 출처 모름 in a range 내 글. One step in the undo history. `kept` counts AI text and quotes, which stay. */
export function confirmMine(view, from, to) { const change = confirmation(view.state.field(marks), from, to, new Date().toISOString()); return { count: decide(view, change, 'authorship.confirm'), kept: change.kept }; }
/** Take a wrong label off a range, which makes it 출처 모름. One step in the undo history. */
export function correctOrigin(view, from, to) { return decide(view, correction(view.state.field(marks), from, to, new Date().toISOString()), 'authorship.correct'); }

// ── Display ────────────────────────────────────────────────────────────────
const NAMES = { m: 'me', a: 'ai', q: 'quote', u: 'unknown' };
/** Marks to show instead of the real ones, for example with the state of each AI text in its origin. */
export const shownMarks = Facet.define({ combine: values => values[0] ?? null });
const shown = state => state.facet(shownMarks) ?? state.field(marks);
const inline = new Map(), attribute = (kind, title, state = '') => { const key = kind + state + title; let mark = inline.get(key); if (!mark) { if (inline.size > 500) inline.clear(); inline.set(key, mark = Decoration.mark({ class: 'from-' + NAMES[kind] + (state === 'wrong' ? ' ai-wrong' : ''), attributes: { title } })); } return mark; };
/** One range for ranges over or beside each other. More than one mark there breaks the text that an input method is composing. */
export function stretches(ranges) { const list = []; for (const { from, to } of [...ranges].sort((a, b) => a.from - b.from)) { const last = list.at(-1); if (last && from <= last.to) last.to = Math.max(last.to, to); else list.push({ from, to }); } return list; }
/** `skip(state, view)` gives the length of the properties, which show no marks. */
function decorate(view, skip) {
  const { state } = view, value = shown(state), { runs, origins } = value, start = skip(state, view), result = [], spans = [];
  for (const range of view.visibleRanges) {
    const from = Math.max(start, state.doc.lineAt(range.from).from), to = state.doc.lineAt(range.to).to;
    if (from >= to) continue;
    // One pass over the runs, however many lines are on the screen.
    const parts = slice(runs, from, to), text = state.doc.sliceString(from, to), edited = editedSentences(text, 0, { runs: parts, origins });
    let before = from ? textOf(markAt(runs, from - 1), origins) : null, at = 0, part = 0, used = 0, e = 0;
    for (const line of text.split('\n')) {
      const end = at + line.length, pieces = [], kept = [];
      while (part < parts.length) { const left = parts[part][0] - used, take = Math.min(left, end - at - pieces.reduce((n, p) => n + p[0], 0)); if (take > 0) pieces.push([take, parts[part][1]]); if (take === left) { part++; used = 0; } else { used += take; break; } }
      if (line.trim()) {
        const kinds = new Set(pieces.map(([, mark]) => kindOf(mark))), main = ['a', 'q', 'u', 'm'].find(kind => kinds.has(kind));
        while (e < edited.length && edited[e].to <= at) e++;
        const changed = []; for (let i = e; i < edited.length && edited[i].from < end; i++) changed.push(edited[i]);
        const told = pieces.map(([, mark]) => mark).filter(mark => ['a', 'q'].includes(kindOf(mark)));
        const first = told.find(mark => textOf(mark, origins) !== before);
        const label = [first ? describeText(first, origins) : '', changed.length ? 'AI 글을 고침' : ''].filter(Boolean).join(' · ');
        if (main !== MINE || kinds.size > 1) {
          result.push(Decoration.line({ class: `line-from-${NAMES[main]}${kinds.size > 1 ? ' line-mixed' : ''}`, attributes: label ? { 'data-from': label } : {} }).range(from + at));
        }
        let position = from + at;
        let open = null; // Two texts with the same label are one mark.
        for (const [length, mark] of pieces) { const kind = kindOf(mark), value = kind !== MINE || kinds.size > 1 ? attribute(kind, describe(mark, origins), origins[originOf(mark)]?.state) : null; if (value && open?.value === value) open.to += length; else { open = value && { value, from: position, to: position + length }; if (open) kept.push(open); } position += length; }
        for (const { value, from: a, to: b } of kept) result.push(value.range(a, b));
        spans.push(...stretches(changed.map(item => ({ from: from + Math.max(at, item.from), to: from + Math.min(end, item.to) }))));
        before = textOf(told.at(-1) ?? pieces.at(-1)?.[1], origins);
      }
      // The line break itself
      if (part < parts.length) { used++; if (used === parts[part][0]) { part++; used = 0; } }
      at = end + 1;
    }
  }
  const EDITED = Decoration.mark({ class: 'ai-edited' }); return { kinds: Decoration.set(result, true), edited: Decoration.set(spans.map(({ from, to }) => EDITED.range(from, to))) };
}
const display = skip => ViewPlugin.define(view => ({
  shown: decorate(view, skip),
  update(update) { if (update.docChanged || update.viewportChanged || shown(update.startState) !== shown(update.state)) this.shown = decorate(update.view, skip); },
}), { provide: plugin => ['kinds', 'edited'].map(name => EditorView.decorations.of(view => view.plugin(plugin)?.shown[name] ?? Decoration.none)) }); // Apart, so that one is always inside the other.

/**
 * Everything an editor needs. `onPaste(id, text, view)` runs when text of unknown origin arrives. `skip(state, view)`
 * is the length of the text at the start that shows no marks. `classify` is described above.
 */
export const authorship = ({ onPaste, skip = () => 0, classify } = {}) => [classify ? classifiers.of(classify) : [], marks, editing, quickRun, undoable, events({ onPaste }), display(skip)];
