// Random editing against a simple model of the truth: every inserted character is unique (or a copy of
// itself), so the model only has to remember who first wrote each character.
import test from 'node:test';
import assert from 'node:assert/strict';
import { history, indentMore, insertNewline, moveLineDown, moveLineUp, copyLineDown, redo, transposeChars, undo } from '@codemirror/commands';
import { EditorState, Transaction } from '@codemirror/state';
import { answerPaste, authorship, confirmMine, copied, correctOrigin, evidence, marks, origin, setMarks, typedText } from '../authorship/extension.js';
import { adopt, each, edits, fill, follow, fromRecord, kindOf, lengthOf, splice, toRecord, UNKNOWN } from '../authorship/core.js';
import { merge3 } from '../shared/merge.js';

const ROUNDS = Number(process.env.FUZZ_ROUNDS) || 60, STEPS = 150;
const generator = seed => () => { seed = seed + 0x6d2b79f5 | 0; let t = Math.imul(seed ^ seed >>> 15, 1 | seed); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; };

function session(seed) {
  const random = generator(seed), pick = n => Math.floor(random() * n), one = list => list[pick(list.length)];
  // Hangul, Han and characters outside the BMP (two UTF-16 units each); some carry a combining accent.
  let bmp = 0x3400, astral = 0x20000; const truth = new Map(), confirmed = new Set(), loose = new Set();
  const fresh = (kind, count) => Array.from({ length: count }, () => { const char = String.fromCodePoint(random() < .25 ? astral++ : bmp++); truth.set(char, kind); return char + (random() < .1 ? '\u0301' : ''); }).join('');
  const text = (kind, count) => { const parts = []; for (let i = 0; i < count; i++) parts.push(fresh(kind, 1 + pick(3)), one(['', '', ' ', '. ', '\n'])); return parts.join(''); };
  const extensions = [history(), EditorState.allowMultipleSelections.of(true), authorship()];
  const view = { state: EditorState.create({ extensions }), dispatch: (...specs) => { view.state = specs[0] instanceof Transaction ? specs[0].state : view.state.update(...specs).state; } };
  const size = () => view.state.doc.length;
  const spot = () => { let at = pick(size() + 1); const near = view.state.sliceDoc(at - 1, at + 1); return /^[\ud800-\udbff][\udc00-\udfff]$/.test(near) ? at - 1 : at; };
  const range = () => { const from = spot(), to = Math.min(size(), from + pick(12)), end = /[\ud800-\udbff]/.test(view.state.sliceDoc(to - 1, to)) ? to - 1 : to; return end < from ? { from, to: from } : { from, to: end }; };
  const insert = (from, to, value, more, key = /^input\.type(\.compose(\.start)?)?$/.test(more?.userEvent) ? value : '') => view.dispatch({ changes: { from, to, insert: value }, selection: { anchor: from + value.length }, ...more, annotations: [more?.annotations ?? [], key ? typedText.of(key) : []].flat() });
  let clip = null, pastes = 0;
  const letters = { me: 'm', ai: 'a', quote: 'q', unknown: 'u' };
  const external = next => { const before = view.state.doc.toString(), value = follow(view.state.field(marks), before, next); view.dispatch({ changes: edits(before, next), effects: setMarks.of(value), annotations: [origin.of({ kind: 'external' }), Transaction.addToHistory.of(false)] }); };
  const operations = {
    type() { let { from, to } = range(); for (let i = 0; i < 1 + pick(6); i++) { const value = one([() => fresh('m', 1), () => fresh('m', 1), () => ' '])(); insert(from, to, value, { userEvent: 'input.type' }); from = to = from + value.length; } },
    compose() { const { from, to } = range(); let end = to; for (let i = 0; i < 3; i++) { const value = fresh('m', 1); insert(from, end, value, { userEvent: i ? 'input.type.compose' : 'input.type.compose.start' }); end = from + value.length; } },
    // An input method that takes the whole word before the caret into the composition.
    recompose() { const { from, to } = range(), old = view.state.sliceDoc(from, to); insert(from, to, old + fresh('m', 1), { userEvent: 'input.type.compose' }); },
    paste() {
      const { from, to } = range(), kind = one(['a', 'a', 'q', 'u', 'm']), id = 'p' + ++pastes; insert(from, to, text(kind, 1 + pick(4)), { userEvent: 'input.paste', annotations: evidence.of({ mark: 'u:' + id, id, origins: { [id]: { kind: 'unknown', how: 'paste' } } }) });
      if (kind !== 'u') answerPaste(view, id, { a: 'ai', q: 'quote', m: 'me' }[kind], { kind: { a: 'ai', q: 'quote', m: 'me' }[kind] });
    },
    copy() { const { from, to } = range(); view.dispatch({ selection: { anchor: from, head: to } }); clip = copied(view.state); },
    cut() { const { from, to } = range(); view.dispatch({ selection: { anchor: from, head: to } }); clip = copied(view.state); if (from < to) view.dispatch({ changes: { from, to }, userEvent: 'delete.cut' }); },
    putBack() { if (clip) { const { from, to } = range(); insert(from, to, clip.text, { userEvent: 'input.paste', annotations: evidence.of({ inside: clip, origins: clip.origins }) }); } },
    remove() { const { from, to } = range(); if (from < to) view.dispatch({ changes: { from, to }, userEvent: one(['delete.backward', 'delete.selection']) }); },
    drag() { const { from, to } = range(), at = spot(); if (from < to && (at < from || at > to)) { view.dispatch({ selection: { anchor: from, head: to } }); const inside = copied(view.state); view.dispatch({ changes: [{ from, to }, { from: at, insert: inside.text }], userEvent: 'move.drop', annotations: random() < .5 ? evidence.of({ inside, origins: inside.origins }) : [] }); } },
    command() { view.dispatch({ selection: { anchor: spot() } }); one([moveLineUp, moveLineDown, copyLineDown, transposeChars, indentMore, insertNewline])(view); },
    undo() { for (let i = 0; i < 1 + pick(4); i++) undo(view); }, redo() { for (let i = 0; i < 1 + pick(4); i++) redo(view); },
    // Things a plugin or a command inserts must never count as typed.
    program() { const { from, to } = range(); insert(from, to, text('u', 1 + pick(3)), { userEvent: one(['input.complete', 'input.custom', 'input', 'set', 'input.replace', 'input.type.plugin', undefined]) }); },
    // Named like typing, but without a key press, or with more than the key.
    pretend() { const { from, to } = range(); insert(from, to, text('u', 1 + pick(6)), { userEvent: one(['input.type', 'input.type.compose', 'input.type.compose.start']) }, ''); },
    expand() { const { from, to } = range(), key = fresh('m', 1), more = fresh('u', 1 + pick(5)); insert(from, to, random() < .5 ? key + more : more + key, { userEvent: 'input.type' }, key); },
    burst() { const { from } = range(); insert(from, from, fresh('u', 21 + pick(90)), { userEvent: 'input.type' }); },
    template() { const { from, to } = range(), a = text('a', 1), b = text('u', 1); insert(from, to, a + b, { annotations: origin.of({ kind: 'template', runs: [[a.length, 'a:t'], [b.length, 'u']], origins: { t: { kind: 'ai' } } }) }); },
    outside() { const { from, to } = range(), before = view.state.doc.toString(); external(before.slice(0, from) + text('u', 1 + pick(2)) + before.slice(to)); },
    merge() {
      const base = view.state.doc.toString(), baseMarks = view.state.field(marks); if (!base) return;
      operations.type(); const ours = view.state.doc.toString(), at = pick(base.split('\n').length), lines = base.split('\n'); lines.splice(at, one([0, 0, 1]), text(one(['u', 'a']), 1).replace(/\n/g, ' '));
      const theirs = lines.join('\n'), merged = merge3(base, ours, theirs).text; external(merged);
      // Sometimes the other writer also sends a record, which may claim too much.
      const followed = follow(baseMarks, base, theirs), added = []; each(followed.runs, 0, theirs.length, (from, to, mark) => { if (mark === UNKNOWN) for (let i = from, char; i < to; i += char.length) { char = String.fromCodePoint(theirs.codePointAt(i)); if (truth.get(char) === 'a') added.push({ from: i, to: i + char.length }); } });
      const record = { runs: splice(followed.runs, added.map(piece => ({ ...piece, runs: [[piece.to - piece.from, 'a:x']] }))), origins: { ...followed.origins, x: { kind: 'ai' } } };
      for (const char of theirs) if (truth.get(char) === 'a') loose.add(char);
      if (random() < .6) { const now = view.state.doc.toString(); const value = adopt(view.state.field(marks), now, fromRecord(toRecord(record, theirs)), theirs); view.dispatch({ effects: setMarks.of(value), annotations: Transaction.addToHistory.of(false) }); }
    },
    confirm() { const { from, to } = range(), { runs } = view.state.field(marks); each(runs, from, to, (a, b, mark) => { if (kindOf(mark) === 'u') for (const char of view.state.sliceDoc(a, b)) confirmed.add(char); }); confirmMine(view, from, to); },
    correct() { const { from, to } = range(); for (const char of view.state.sliceDoc(from, to)) loose.add(char); correctOrigin(view, from, to); },
    reopen() { const now = view.state.doc.toString(), stored = fromRecord(JSON.parse(JSON.stringify(toRecord(view.state.field(marks), now)))); assert.deepEqual(stored.runs, view.state.field(marks).runs); },
  };
  const names = Object.keys(operations); let wrong = 0, lost = 0, checked = 0; const log = [];
  for (let step = 0; step < STEPS; step++) {
    const name = one(names); log.push(name); operations[name]();
    const now = view.state.doc.toString(), { runs } = view.state.field(marks);
    assert.equal(lengthOf(runs), now.length, `seed ${seed}: ${log.slice(-3)}`);
    each(runs, 0, now.length, (from, to, mark) => { for (let i = from; i < to; i++) {
      const char = String.fromCodePoint(now.codePointAt(i)), owner = truth.get(char); if (!owner) continue;
      if (char.length > 1) { let half; each(runs, i + 1, i + 2, (_a, _b, other) => { half = other; }); assert.equal(kindOf(half), kindOf(mark), `a character was cut in half: seed ${seed} ${log.slice(-3)}`); i++; }
      const kind = kindOf(mark); checked++;
      if (kind === owner || confirmed.has(char)) continue;
      if (kind === 'u') { if (!loose.has(char)) lost++; } else wrong++;
      if (kind === 'm') assert.fail(`seed ${seed} step ${step}: ${owner} became 내 글 after ${log.slice(-4)}`);
    } });
  }
  return { wrong, lost, checked, log };
}

test('random editing never turns AI, 인용 or 출처 모름 into 내 글', { timeout: 60_000 }, t => {
  let checked = 0, lost = 0, wrong = 0;
  for (let seed = 1; seed <= ROUNDS; seed++) { const result = session(seed); checked += result.checked; lost += result.lost; wrong += result.wrong; }
  t.diagnostic(`${ROUNDS * STEPS} steps, ${checked} characters compared, ${wrong} wrong, ${lost} known kinds forgotten`);
  assert.equal(wrong, 0); assert.equal(lost, 0);
});
