// Keeps marks in step with a CodeMirror 6 editor. Only @codemirror/* is imported, never bundled for the
// Obsidian plugin, because Obsidian provides the same instances.
import { invertedEffects } from '@codemirror/commands';
import { Annotation, EditorState, StateEffect, StateField, Transaction } from '@codemirror/state';
import { Decoration, EditorView, ViewPlugin } from '@codemirror/view';
import { confirmation, correction, describe, each, editedSentences, fill, kindOf, lengthOf, markAt, MINE, newId, originOf, paint, shared, slice, splice, UNKNOWN } from './core.js';

/**
 * Where text came from when the app itself inserted it: `{ kind, runs?, origins? }`.
 * external, template, format, link, task, rename, property. `runs` describe one inserted text exactly.
 */
export const origin = Annotation.define();
/** What the last DOM event said about the text in this transaction. */
export const evidence = Annotation.define();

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
  const whole = [...orders.filter(part => part.text === text).slice(0, 1), ...all.filter(part => part.text === text)];
  if (whole.length) return whole.map(part => part.runs).reduce(cautious);
  const sources = [...orders, ...all], result = []; let at = 0;
  while (at < text.length) {
    let best = 0;
    for (const { text: source } of sources) { let length = best + 1; while (at + length <= text.length && source.includes(text.slice(at, at + length))) best = length++; }
    if (best && isPair(text, at + best - 1)) best--; // Many characters outside the BMP share their first half.
    if (!best) { const size = isPair(text, at) ? 2 : 1; result.push([size, UNKNOWN]); at += size; continue; }
    const part = text.slice(at, at + best), found = [];
    for (const source of sources) for (let i = source.text.indexOf(part); i >= 0 && found.length < 50; i = source.text.indexOf(part, i + 1)) found.push(slice(source.runs, i, i + best));
    result.push(...found.reduce(cautious)); at += best;
  }
  return result;
}

// Exact names: `isUserEvent('input')` would also accept what other plugins call `input.something`.
const TYPED = new Set(['input.type', 'input.type.compose', 'input.type.compose.start']);
const STRUCTURE = new Set(['input', 'input.indent']);
/** Line breaks, indents, list, quote and task marks: what Enter, Tab and format commands add for the person. */
const isStructure = text => /^(?:[\s>*_`~=|#+-]|\d+[.)]|\[[ xX]?\]|\[\[|\]\])*$/.test(text);
/** Nobody types this much in one go: dictation, text tools and AI writers insert this way. */
const BURST = 100;

/** Marks for text that also exists in `sources`, or null. Moving a line shifts its line break to the other side. */
function carried(text, sources) {
  for (const source of sources) { const at = source.text.indexOf(text); if (at >= 0) return slice(source.runs, at, at + text.length); }
  const core = text.replace(/^\n|\n$/g, '');
  if (core && core !== text) { const runs = carried(core, sources); if (runs) return [...(text.startsWith('\n') ? [[1, runs[0][1]]] : []), ...runs, ...(text.length - core.length === (text.startsWith('\n') ? 2 : 1) && text.endsWith('\n') ? [[1, runs.at(-1)[1]]] : [])]; }
  return null;
}
/** Two characters or words that changed places. */
function swapped(text, old, runs) {
  for (let i = 1; i < old.length; i++) if (old.slice(i) + old.slice(0, i) === text) return [...slice(runs, i, old.length), ...slice(runs, 0, i)];
  return null;
}

function insertedRuns(tr, runs, from, to, text) {
  const length = text.length, unknown = fill(length, UNKNOWN);
  if (!length) return [];
  const event = tr.annotation(Transaction.userEvent), own = tr.annotation(origin), seen = tr.annotation(evidence);
  if (event === 'undo' || event === 'redo') return restored(text, tr.effects.filter(effect => effect.is(deleted)).map(effect => effect.value));
  const old = tr.startState.doc.sliceString(from, to), oldRuns = slice(runs, from, to);
  // Text that was already there keeps its kind, for example when an input method rewrites a whole word.
  const around = middle => { const { head, tail } = shared(old, text); return [...slice(oldRuns, 0, head), ...middle(text.slice(head, length - tail)), ...slice(oldRuns, old.length - tail, old.length)]; };
  if (own) {
    if (own.runs) return lengthOf(own.runs) === length ? own.runs : unknown;
    if (own.kind === 'link' || own.kind === 'rename') return fill(length, markAt(runs, to > from ? from : Math.max(0, from - 1)) ?? UNKNOWN);
    if (own.kind === 'format' || own.kind === 'task') return around(part => fill(part.length, isStructure(part) ? MINE : UNKNOWN));
    return around(part => fill(part.length, UNKNOWN));
  }
  if (event === 'input.paste' || event === 'input.drop' || event === 'move.drop') {
    if (seen?.inside) return carried(text, [seen.inside]) ?? unknown;
    return event === 'move.drop' ? carried(text, removed(tr, runs)) ?? unknown : fill(length, seen?.mark ?? UNKNOWN);
  }
  if (event?.startsWith('move.')) return carried(text, removed(tr, runs)) ?? swapped(text, old, oldRuns) ?? unknown;
  if (event === 'input.copyline') return carried(text, [{ text: tr.startState.doc.toString(), runs }]) ?? unknown;
  if (TYPED.has(event) && !seen?.replaced && length < BURST) return around(part => fill(part.length, MINE));
  if (TYPED.has(event)) return around(part => fill(part.length, seen?.mark ?? UNKNOWN));
  if (STRUCTURE.has(event)) return around(part => fill(part.length, isStructure(part) ? MINE : UNKNOWN));
  return around(part => fill(part.length, UNKNOWN));
}
const removed = (tr, runs) => { const parts = []; tr.changes.iterChangedRanges((from, to) => { if (to > from) parts.push({ text: tr.startState.doc.sliceString(from, to), runs: slice(runs, from, to) }); }); return parts; };

/** `{ runs, origins }` for the document. Without a record everything starts as 출처 모름. */
export const marks = StateField.define({
  create: state => ({ runs: fill(state.doc.length, UNKNOWN), origins: {} }),
  update(value, tr) {
    let { runs, origins } = value;
    if (tr.docChanged) {
      const changes = [];
      tr.changes.iterChanges((from, to, _a, _b, text) => changes.push({ from, to, runs: insertedRuns(tr, value.runs, from, to, text.toString()) }), true);
      runs = splice(runs, changes);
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
function events({ onPaste }) {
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
      beforeinput(event) { if (/^insert(Replacement|FromYank|FromDrop|FromPaste)/.test(event.inputType)) during({ ...arrived('\0'), replaced: true }); else if (now?.replaced) now = null; },
    }),
    EditorState.transactionExtender.of(tr => {
      if (!tr.docChanged || tr.annotation(evidence) || tr.annotation(origin)) return null;
      if (now) return { annotations: evidence.of(now) };
      if (!TYPED.has(tr.annotation(Transaction.userEvent))) return null;
      let most = 0; tr.changes.iterChanges((_a, _b, _c, _d, text) => { most = Math.max(most, text.length); });
      return most >= BURST ? { annotations: evidence.of(arrived('\0')) } : null;
    }),
    EditorView.updateListener.of(update => { for (const tr of update.transactions) { const seen = tr.annotation(evidence); if (seen?.id && tr.docChanged && (tr.newDoc.length > 0)) { let added = ''; tr.changes.iterChanges((_a, _b, _c, _d, text) => { added += text.toString(); }); if (added.trim() && slicesWith(update.state.field(marks).runs, seen.mark)) onPaste?.(seen.id, added); } } }),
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
const inline = new Map(), attribute = (kind, title) => { const key = kind + title; let mark = inline.get(key); if (!mark) { if (inline.size > 500) inline.clear(); inline.set(key, mark = Decoration.mark({ class: 'from-' + NAMES[kind], attributes: { title } })); } return mark; };
/** `skip(state)` gives the length of the properties, which show no marks. */
function decorate(view, skip) {
  const { state } = view, value = state.field(marks), { runs, origins } = value, start = skip(state), result = [];
  for (const range of view.visibleRanges) {
    const from = Math.max(start, state.doc.lineAt(range.from).from), to = state.doc.lineAt(range.to).to;
    if (from >= to) continue;
    // One pass over the runs, however many lines are on the screen.
    const parts = slice(runs, from, to), text = state.doc.sliceString(from, to), edited = editedSentences(text, 0, { runs: parts, origins });
    let before = from ? markAt(runs, from - 1) : null, at = 0, part = 0, used = 0, e = 0;
    for (const line of text.split('\n')) {
      const end = at + line.length, pieces = [];
      while (part < parts.length) { const left = parts[part][0] - used, take = Math.min(left, end - at - pieces.reduce((n, p) => n + p[0], 0)); if (take > 0) pieces.push([take, parts[part][1]]); if (take === left) { part++; used = 0; } else { used += take; break; } }
      if (line.trim()) {
        const kinds = new Set(pieces.map(([, mark]) => kindOf(mark))), main = ['a', 'q', 'u', 'm'].find(kind => kinds.has(kind));
        while (e < edited.length && edited[e].to <= at) e++;
        const changed = []; for (let i = e; i < edited.length && edited[i].from < end; i++) changed.push(edited[i]);
        const told = pieces.map(([, mark]) => mark).filter(mark => ['a', 'q'].includes(kindOf(mark)));
        const first = told.find(mark => mark !== before);
        const label = [first ? describe(first, origins) : '', changed.length ? 'AI 글을 고침' : ''].filter(Boolean).join(' · ');
        if (main !== MINE || kinds.size > 1) {
          result.push(Decoration.line({ class: `line-from-${NAMES[main]}${kinds.size > 1 ? ' line-mixed' : ''}`, attributes: label ? { 'data-from': label } : {} }).range(from + at));
        }
        let position = from + at;
        for (const [length, mark] of pieces) { const kind = kindOf(mark); if (kind !== MINE || kinds.size > 1) result.push(attribute(kind, describe(mark, origins)).range(position, position + length)); position += length; }
        for (const item of changed) result.push(Decoration.mark({ class: 'ai-edited' }).range(from + Math.max(at, item.from), from + Math.min(end, item.to)));
        before = told.at(-1) ?? pieces.at(-1)?.[1];
      }
      // The line break itself
      if (part < parts.length) { used++; if (used === parts[part][0]) { part++; used = 0; } }
      at = end + 1;
    }
  }
  return Decoration.set(result, true);
}
const display = skip => ViewPlugin.define(view => ({
  decorations: decorate(view, skip),
  update(update) { if (update.docChanged || update.viewportChanged || update.startState.field(marks) !== update.state.field(marks)) this.decorations = decorate(update.view, skip); },
}), { decorations: plugin => plugin.decorations });

/** Everything an editor needs. `onPaste(id, text)` runs when text of unknown origin arrives. */
export const authorship = ({ onPaste, skip = () => 0 } = {}) => [marks, undoable, events({ onPaste }), display(skip)];
