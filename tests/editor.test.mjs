import test from 'node:test';
import assert from 'node:assert/strict';
import { history, redo, undo } from '@codemirror/commands';
import { markdownLanguage } from '@codemirror/lang-markdown';
import { EditorState, Transaction } from '@codemirror/state';
import { bodyStart, careful, guard, layer, needsLine, released, setLayer, toggledTask, unfold, wikiSyntax } from '../editor.js';
import { marks, origin } from '../authorship/extension.js';

test('할 일 전환: 일반 줄, 목록, 인용 안, 완료 상태', () => {
  for (const [from, to] of [['할 일', '- [ ] 할 일'], ['  들여쓰기', '  - [ ] 들여쓰기'], ['- 항목', '- [ ] 항목'], ['3. 항목', '3. [ ] 항목'], ['> - [ ] 인용', '> - [x] 인용'], ['\t* [X] 끝', '\t* [ ] 끝']]) assert.equal(toggledTask(from), to);
});

test('링크가 많은 긴 문단도 문법 분석 시간이 길이에 비례한다', () => {
  const parser = markdownLanguage.parser.configure(wikiSyntax), line = '합성 [[노트]] **굵게**\n';
  parser.parse(line.repeat(2000));
  const time = count => { const text = line.repeat(count), start = performance.now(); parser.parse(text); return performance.now() - start; };
  const small = Math.min(time(4000), time(4000), time(4000)), large = Math.min(time(32000), time(32000));
  assert.ok(large < Math.max(small * 24, 200), `${small.toFixed(0)}ms → ${large.toFixed(0)}ms`);
  assert.match(parser.parse('[[노트|별칭]]').toString(), /WikiLink/);
});

test('글은 속성 아래에서 시작한다', () => {
  const front = '---\ntags: [가]\n---'; assert.equal(bodyStart(front + '\n본문'), front.length + 1); assert.equal(bodyStart('본문'), 0); assert.equal(bodyStart('---\n닫히지 않음'), 0);
  const at = (doc, anchor = doc.length) => needsLine(EditorState.create({ doc, selection: { anchor } }));
  assert.ok(at(front)); assert.ok(!at(front + '\n')); assert.ok(!at(front, 2)); assert.ok(!at('본문\n---')); assert.ok(!at('---'));
});

test('접힌 글은 입력으로 지워지지 않고 먼저 펼쳐진다', () => {
  const doc = '내 글 접힌AI글 끝', from = 4, to = 9, start = EditorState.create({ doc, selection: { anchor: to }, extensions: [marks, layer, guard] }), folded = start.update({ effects: setLayer.of({ parts: [{ from, to }], pieces: [] }) }).state;
  const parts = state => state.field(layer).parts, deleting = [[from - 1, from + 1], [to - 1, to], [from, from + 1], [0, doc.length], [from, to]];
  for (const [a, b] of deleting) for (const insert of ['', 'ㄱ']) for (const userEvent of ['delete.backward', 'input.type', 'input.paste', 'delete.cut', 'move.drop', undefined]) {
    const tr = folded.update({ changes: { from: a, to: b, insert }, userEvent }); assert.equal(tr.state.doc.toString(), doc, `${a}-${b} ${userEvent}`); assert.deepEqual(parts(tr.state), []); assert.ok(tr.effects.some(effect => effect.is(unfold)));
    const again = ms => { const next = tr.state.update({ changes: { from: a, to: b, insert }, userEvent, annotations: Transaction.time.of(tr.annotation(Transaction.time) + ms) }).state.doc.toString(); return next === doc; };
    assert.ok(again(900), 'the same word or key repeat goes on'); assert.ok(!again(1100), 'once it was seen it can be deleted');
  }
  for (const at of [0, 3, from, to, doc.length]) { const { state } = folded.update({ changes: { from: at, insert: '새' }, userEvent: 'input.type' }), [part] = parts(state); assert.equal(state.doc.length, doc.length + 1); assert.equal(state.sliceDoc(part.from, part.to), '접힌AI글', String(at)); }
  assert.equal(parts(folded.update({ selection: { anchor: from + 2 } }).state).length, 0, 'a jump into it opens it'); assert.equal(parts(folded.update({ selection: { anchor: 0, head: doc.length } }).state).length, 1);
  const outside = folded.update({ changes: { from: 0, to: 1, insert: '밖' }, annotations: origin.of({ kind: 'external' }) }).state; assert.equal(outside.sliceDoc(parts(outside)[0].from, parts(outside)[0].to), '접힌AI글');
  assert.equal(folded.update({ changes: { from, to }, annotations: origin.of({ kind: 'external' }) }).state.doc.length, doc.length - 5, 'another program may delete it');
});

test('undo and redo open folded text first, and only then take it out', () => {
  let state = EditorState.create({ doc: '내 글 ', extensions: [marks, history(), layer, guard] }); const go = tr => { state = tr.state; }, run = command => careful(command)({ get state() { return state; }, dispatch(...specs) { go(specs[0].state ? specs[0] : state.update(...specs)); } });
  go(state.update({ changes: { from: 4, insert: '붙여넣은 AI 글' } })); const full = state.doc.toString(); go(state.update({ effects: setLayer.of({ parts: [{ from: 4, to: full.length }], pieces: [] }) }));
  assert.equal(run(undo), true); assert.equal(state.doc.toString(), full); assert.deepEqual(state.field(layer).parts, []); run(undo); assert.equal(state.doc.toString(), full, 'the key is still held'); go(state.update({ effects: setLayer.of({ parts: [], pieces: [] }) })); go(state.update({ effects: unfold.of(null) })); run(undo); assert.equal(state.doc.toString(), '내 글 ');
  run(redo); assert.equal(state.doc.toString(), full); assert.equal(run(redo), false);
});
test('the rest of a composition that was stopped does not replace the text either, however slow it is', () => {
  const doc = '내 글 접힌AI글 끝', time = value => Transaction.time.of(value), compose = (state, insert, at) => state.update({ changes: { from: 0, to: doc.length, insert }, userEvent: 'input.type.compose', annotations: time(at) }).state;
  let state = EditorState.create({ doc, extensions: [marks, layer, guard] }).update({ effects: setLayer.of({ parts: [{ from: 4, to: 9 }], pieces: [] }) }).state;
  state = compose(state, 'ㅎ', 1000); assert.deepEqual(state.field(layer).parts, []); for (const at of [2300, 9000, 30000]) { state = compose(state, '하', at); assert.equal(state.doc.toString(), doc, String(at)); }
  state = state.update({ effects: released.of(null), annotations: time(31000) }).state; assert.equal(compose(state, '한', 31500).doc.toString(), doc, 'the last letter arrives after its end'); assert.equal(compose(state, '새', 33000).doc.toString(), '새', 'later the person has seen the text');
  assert.equal(state.update({ changes: { from: 0, to: 1, insert: '우리' }, userEvent: 'input.type', annotations: time(31100) }).state.doc.toString(), '우리' + doc.slice(1));
});
