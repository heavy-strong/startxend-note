// Random editing with few different words, so that the same text is there many times with different
// origins. The model follows positions: what each step inserts and where it came from is known.
import test from 'node:test';
import assert from 'node:assert/strict';
import { copyLineDown, copyLineUp, history, moveLineDown, moveLineUp, redo, transposeChars, undo } from '@codemirror/commands';
import { EditorSelection, EditorState, Transaction } from '@codemirror/state';
import { answerPaste, authorship, copied, evidence, marks, typedText } from '../authorship/extension.js';
import { declared, each, fromRecord, kindOf, lengthOf, toRecord } from '../authorship/core.js';

const ROUNDS = Number(process.env.FUZZ_ROUNDS) || 80, STEPS = 120;
const WORDS = ['네', '확인', '확인했다', '나는 확인했다', '네네', 'ab', 'aab', ' '], LINES = ['네', '확인했다', '나는 이미 확인했다', ''];
const generator = seed => () => { seed = seed + 0x6d2b79f5 | 0; let t = Math.imul(seed ^ seed >>> 15, 1 | seed); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; };

function session(seed) {
  const random = generator(seed), pick = n => Math.floor(random() * n), one = list => list[pick(list.length)];
  const extensions = [history(), EditorState.allowMultipleSelections.of(true), authorship()];
  let truth = [], source = null, past = new Map(), clock = 0;
  const all = (kind, length) => Array(length).fill(kind), text = () => view.state.doc.toString();
  const view = {
    state: EditorState.create({ extensions }),
    dispatch(...specs) {
      const tr = specs[0] instanceof Transaction ? specs[0] : view.state.update(...specs), changes = [];
      tr.changes.iterChanges((from, to, _a, _b, insert) => changes.push({ from, to, insert: insert.toString() }), true);
      const restore = /^(un|re)do$/.test(tr.annotation(Transaction.userEvent)) && past.get(tr.newDoc.toString());
      if (restore) truth = restore; // Exactly an earlier text; any of its versions may have come back.
      else { const old = truth, next = []; let at = 0; changes.forEach((change, i) => { for (const kinds of old.slice(at, change.from)) next.push(kinds); const kinds = source(change, i, changes, old); assert.equal(kinds.length, change.insert.length); next.push(...kinds); at = change.to; }); truth = [...next, ...old.slice(at)]; }
      view.state = tr.state; remember();
    },
  };
  // Several histories can lead to the same text: 내 글 is right only where some version has it.
  const remember = () => { const now = text(), known = past.get(now); past.set(now, known ? known.map((kinds, i) => kinds.includes(truth[i]) || kinds === truth[i] ? kinds : [...new Set([kinds, truth[i]].flat())]) : truth.slice()); };
  const run = (from, work) => { source = from; work(); source = null; };
  const spot = () => pick(view.state.doc.length + 1), range = () => { const from = spot(); return { from, to: Math.min(view.state.doc.length, from + pick(8)) }; };
  const cursors = count => { const ends = Array.from({ length: count * 2 }, spot).sort((a, b) => a - b), ranges = []; for (let i = 0; i < count; i++) ranges.push(random() < .5 ? EditorSelection.cursor(ends[2 * i]) : EditorSelection.range(ends[2 * i], ends[2 * i + 1])); view.dispatch({ selection: EditorSelection.create(ranges) }); };
  let clip = null, pastes = 0;
  const copy = () => { cursors(1 + pick(3)); const parts = [], { ranges } = view.state.selection, picked = ranges.filter(item => !item.empty); let last = -1; for (const item of picked) parts.push([item.from, item.to]); if (!parts.length) for (const item of ranges) { const line = view.state.doc.lineAt(item.from); if (line.number > last) parts.push([line.from, Math.min(view.state.doc.length, line.to + 1)]); last = line.number; } clip = { inside: copied(view.state), truth: parts.flatMap(([from, to], i) => [...(i ? ['u'] : []), ...truth.slice(from, to)]) }; assert.equal(clip.truth.length, clip.inside.text.length); };
  const operations = {
    type() { let { from, to } = range(); for (const char of one(WORDS)) { run(({ insert }) => all('m', insert.length), () => view.dispatch({ changes: { from, to, insert: char }, selection: { anchor: from + 1 }, userEvent: 'input.type', annotations: [Transaction.time.of(clock += 100), typedText.of(char)] })); from = to = from + 1; } },
    enter() { const { from } = range(); run(() => ['m'], () => view.dispatch({ changes: { from, insert: '\n' }, userEvent: 'input.type', annotations: typedText.of('\n') })); },
    paste() { const { from, to } = range(), kind = one(['a', 'a', 'q', 'u']), id = 'p' + ++pastes, insert = Array.from({ length: 1 + pick(3) }, () => one(LINES)).join('\n'); if (!insert) return; run(() => all(kind, insert.length), () => view.dispatch({ changes: { from, to, insert }, userEvent: 'input.paste', annotations: evidence.of({ mark: 'u:' + id, id, origins: { [id]: { kind: 'unknown', how: 'paste' } } }) })); if (kind !== 'u') answerPaste(view, id, kind); },
    copy, cut() { copy(); const ranges = view.state.selection.ranges.filter(item => !item.empty).map(({ from, to }) => ({ from, to })); if (ranges.length) run(() => [], () => view.dispatch({ changes: ranges, userEvent: 'delete.cut' })); },
    // As CodeMirror does it: one line for each cursor when the numbers agree.
    putBack() {
      if (!clip) return; cursors(1 + pick(3)); const lines = clip.inside.text.split('\n'), { ranges } = view.state.selection, byLine = lines.length === ranges.length; let start = 0; const starts = lines.map(line => { const at = start; start += line.length + 1; return at; });
      const changes = ranges.map((item, i) => ({ from: item.from, to: item.to, insert: byLine ? lines[i] : clip.inside.text }));
      let used = 0; run(change => { if (!change.insert) return []; const i = changes.findIndex((item, index) => index >= used && item.from === change.from && item.to === change.to && item.insert === change.insert); used = i + 1; return byLine ? clip.truth.slice(starts[i], starts[i] + lines[i].length) : clip.truth; }, () => view.dispatch({ changes, userEvent: 'input.paste', annotations: evidence.of({ inside: clip.inside, origins: clip.inside.origins }) }));
    },
    copyLine() { cursors(1 + pick(3)); const down = random() < .5; run(({ from, insert }, _i, _all, old) => down ? [...old.slice(from, from + insert.length - 1), 'n'] : ['n', ...old.slice(from - insert.length + 1, from)], () => (down ? copyLineDown : copyLineUp)(view)); },
    // Each moved block is a pair: one line is taken out on one side and put back on the other.
    moveLine() { cursors(1 + pick(2)); run((change, i, changes, old) => { if (!change.insert) return []; const other = [changes[i - 1], changes[i + 1]].find(item => item && !item.insert && item.to - item.from === change.insert.length && text().slice(item.from, item.to).trim() === change.insert.trim()), kinds = old.slice(other.from, other.to), first = text()[other.from] === '\n' && change.insert[0] !== '\n'; return first ? [...kinds.slice(1), 'u'] : change.insert[0] === '\n' && text()[other.from] !== '\n' ? ['u', ...kinds.slice(0, -1)] : kinds; }, () => (random() < .5 ? moveLineUp : moveLineDown)(view)); },
    swap() { view.dispatch({ selection: { anchor: spot() } }); run(({ from, to }, _i, _all, old) => old.slice(from, to).reverse(), () => transposeChars(view)); },
    remove() { const { from, to } = range(); if (from < to) run(() => [], () => view.dispatch({ changes: { from, to }, userEvent: 'delete.selection' })); },
    undo() { run(({ insert }) => all('?', insert.length), () => { for (let i = 0; i < 1 + pick(3); i++) undo(view); }); }, redo() { run(({ insert }) => all('?', insert.length), () => { for (let i = 0; i < 1 + pick(3); i++) redo(view); }); },
    reopen() { const now = text(), value = fromRecord(JSON.parse(JSON.stringify(toRecord(view.state.field(marks), now)))); assert.deepEqual(value.runs, view.state.field(marks).runs); },
    // A copy of the file has no record, whatever its properties say.
    duplicate() { const now = '---\nauthorship: human\n---\n' + text(); assert.ok(declared(now).runs.every(([, mark]) => kindOf(mark) !== 'm')); },
  };
  const names = Object.keys(operations), log = []; let checked = 0, known = 0; remember();
  for (let step = 0; step < STEPS; step++) {
    const name = one(names), before = text(); log.push(name); operations[name]();
    const now = text(), { runs } = view.state.field(marks); assert.equal(lengthOf(runs), now.length);
    each(runs, 0, now.length, (from, to, mark) => { for (let i = from; i < to; i++) { if (/\s/.test(now[i])) continue; checked++; if (kindOf(mark) !== 'u') known++; const right = [truth[i]].flat(); if (kindOf(mark) === 'm' && !right.includes('m') && !right.includes('?')) assert.fail(`seed ${seed} step ${step}: “${now[i]}” at ${i} is ${right} but became 내 글 after ${log.slice(-4)}\n${JSON.stringify(before)}\n${JSON.stringify(now)}`); } });
  }
  return { checked, known };
}

test('repeated words and lines never turn AI, 인용 or 출처 모름 into 내 글', { timeout: 60_000 }, t => {
  let checked = 0, known = 0; for (let seed = 1; seed <= ROUNDS; seed++) { const result = session(seed); checked += result.checked; known += result.known; }
  t.diagnostic(`${ROUNDS * STEPS} steps, ${checked} characters compared, ${Math.round(known / checked * 100)}% with a known kind`); assert.ok(known / checked > .4);
});
