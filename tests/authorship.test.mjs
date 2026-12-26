import test from 'node:test';
import assert from 'node:assert/strict';
import { copyLineDown, copyLineUp, history, moveLineDown, redo, undo } from '@codemirror/commands';
import { EditorSelection, EditorState, Transaction } from '@codemirror/state';
import { adopt, declared, describe, each, editedSentences, fill, follow, fromRecord, kindOf, onlyKind, originOf, overlay, percentages, propertyChange, propertyFor, shares, toRecord } from '../authorship/core.js';
import { answerPaste, authorship, confirmMine, copied, correctOrigin, evidence, marks, origin, setMarks, stretches, typedText } from '../authorship/extension.js';

/** `[내]…[AI]…` as `m:내|a:…` for easy reading. */
export const shown = (text, { runs }) => { const parts = []; each(runs, 0, text.length, (from, to, mark) => { const kind = kindOf(mark), last = parts.at(-1); if (last?.[0] === kind) last[1] += text.slice(from, to); else parts.push([kind, text.slice(from, to)]); }); return parts.map(part => part.join(':')).join('|'); };
const editor = (doc = '') => { const view = { state: EditorState.create({ doc, extensions: [history(), EditorState.allowMultipleSelections.of(true), authorship()] }), dispatch: (...specs) => { view.state = specs[0] instanceof Transaction ? specs[0].state : view.state.update(...specs).state; }, get shown() { return shown(view.state.doc.toString(), view.state.field(marks)); }, /** `key` is what the person typed for it. */
  put(from, to, insert, userEvent, annotations = [], key = /^input\.type(\.compose(\.start)?)?$/.test(userEvent) ? insert : '') { view.dispatch({ changes: { from, to, insert }, userEvent, annotations: [annotations, typedText.of(key)].flat() }); }, paste(at, text, id = 'p') { view.put(at, at, text, 'input.paste', evidence.of({ mark: 'u:' + id, id, origins: { [id]: { kind: 'unknown', how: 'paste' } } })); } }; return view; };

test('노트에 이미 있는 표기를 읽는다', () => {
  const cases = {
    '---\nauthorship: ai\nai_agents:\n  - claude\nai_updated: 2026-12-09\n---\n본문': 'u:---\nauthorship: ai\nai_agents:\n  - claude\nai_updated: 2026-12-09\n---\n|a:본문',
    '---\nauthorship: human\n---\n글\n\n> [!ai]- AI 제안 · codex (2026-12-09)\n> 문장\n\n끝': 'u:---\nauthorship: human\n---\n글\n\n|a:> [!ai]- AI 제안 · codex (2026-12-09)\n> 문장|u:\n\n끝',
    '---\nauthorship: mixed\n---\n글\n- 보충. *(AI · 2026-12-09)*\n끝': 'u:---\nauthorship: mixed\n---\n글\n|a:- 보충. *(AI · 2026-12-09)*|u:\n끝',
    '> 인용\n> > [!AI]+ 안쪽\n> > 글\n> 밖': 'u:> 인용\n|a:> > [!AI]+ 안쪽\n> > 글|u:\n> 밖',
    '```\n> [!ai] 코드\n```\n`*(AI · 2026-12-09)*`': 'u:```\n> [!ai] 코드\n```\n`*(AI · 2026-12-09)*`',
    '표기 없는 글': 'u:표기 없는 글', '': '',
  };
  for (const [text, expected] of Object.entries(cases)) assert.equal(shown(text, declared(text)), expected);
  const { runs, origins } = declared('> [!ai]+ AI 정리 · claude (2026-12-09)\n> 글'); assert.equal(describe(runs[0][1], origins), 'AI · claude · 2026-12-09');
});

test('직접 입력한 글만 내 글이다', () => {
  const view = editor('옛 글'); view.put(3, 3, '새 ', 'input.type'); assert.equal(view.shown, 'u:옛 글|m:새 ');
  for (const event of ['input', 'input.complete', 'input.type.other', 'input.paste', 'input.replace', undefined]) { const other = editor(); other.put(0, 0, '남이 넣음', event); assert.equal(other.shown, 'u:남이 넣음', String(event)); }
  const long = editor(); long.put(0, 0, '긴 글 '.repeat(50), 'input.type'); assert.match(long.shown, /^u:[^|]*$/);
  const format = editor('가'); format.dispatch({ changes: [{ from: 0, insert: '**' }, { from: 1, insert: '**' }], annotations: origin.of({ kind: 'format' }) }); assert.equal(format.shown, 'm:**|u:가|m:**');
});

test('붙여넣기 질문: 답하기 전에는 출처 모름, 답은 옮긴 글에도 적용되고 실행 취소로 내 글이 되지 않는다', () => {
  const view = editor(); view.put(0, 0, '내 글', 'input.type'); view.paste(3, ' AI가 쓴 문장.'); assert.equal(view.shown, 'm:내 글|u: AI가 쓴 문장.');
  view.put(5, 5, '직접', 'input.type'); answerPaste(view, 'p', 'ai', { kind: 'ai', tool: 'claude', text: ' AI가 쓴 문장.' });
  assert.equal(view.shown, 'm:내 글|a: A|m:직접|a:I가 쓴 문장.');
  while (undo(view)); assert.equal(view.shown, ''); while (redo(view)); assert.equal(view.shown, 'm:내 글|a: A|m:직접|a:I가 쓴 문장.');
});

test('AI 문장을 고치면 친 글자만 내 글이고, 고친 문장과 원래 글을 알 수 있다', () => {
  const view = editor(), text = '첫 문장입니다. 이 방법은 빠릅니다. 끝 문장입니다.'; view.paste(0, text); answerPaste(view, 'p', 'ai', { kind: 'ai', text });
  const now = () => { const doc = view.state.doc.toString(); return editedSentences(doc, 0, view.state.field(marks)).map(({ from, to }) => doc.slice(from, to).trim()); };
  assert.deepEqual(now(), []);
  view.put(15, 17, '느', 'input.type'); assert.deepEqual(now(), [view.state.doc.toString().slice(8, 18).trim()].filter(Boolean).length ? now() : []);
  assert.equal(now().length, 1); assert.match(now()[0], /느/);
  assert.equal(Object.values(view.state.field(marks).origins).find(item => item.kind === 'ai').text, text);
  view.put(view.state.doc.length, view.state.doc.length, ' 내가 덧붙인 문장.', 'input.type'); assert.equal(now().length, 1);
  view.put(0, 2, '', 'delete.backward'); assert.equal(now().length, 2);
});

test('내 글로 확정: 고른 글이든 노트 전체든 출처 모름만 바꾼다. 실행 취소로 되돌린다', () => {
  const view = editor('옛 글 '); view.paste(4, 'AI 글'); answerPaste(view, 'p', 'ai', { kind: 'ai' });
  assert.deepEqual(confirmMine(view, 0, 8), { count: 4, kept: 4 }); assert.equal(view.shown, 'm:옛 글 |a:AI 글'); undo(view); assert.equal(view.shown, 'u:옛 글 |a:AI 글'); redo(view); assert.equal(view.shown, 'm:옛 글 |a:AI 글');
  assert.deepEqual(confirmMine(view, 4, 6), { count: 0, kept: 2 }); assert.equal(view.shown, 'm:옛 글 |a:AI 글');
  view.paste(8, '인용'); answerPaste(view, 'p', 'quote', { kind: 'quote' }); assert.deepEqual(confirmMine(view, 0, 10), { count: 0, kept: 6 }); assert.equal(view.shown, 'm:옛 글 |a:AI 글|q:인용');
});
test('출처 바로잡기: 고른 글을 출처 모름으로 바꾸고, 그 뒤에만 확정할 수 있다', () => {
  const view = editor(''); view.paste(0, '사실은 내 글'); answerPaste(view, 'p', 'ai', { kind: 'ai', text: '사실은 내 글' });
  assert.equal(correctOrigin(view, 0, 3), 3); assert.equal(view.shown, 'u:사실은|a: 내 글'); undo(view); assert.equal(view.shown, 'a:사실은 내 글'); redo(view); assert.equal(view.shown, 'u:사실은|a: 내 글');
  assert.deepEqual(confirmMine(view, 0, 7), { count: 3, kept: 4 }); assert.equal(view.shown, 'm:사실은|a: 내 글'); undo(view); assert.equal(view.shown, 'u:사실은|a: 내 글'); undo(view); assert.equal(view.shown, 'a:사실은 내 글');
  assert.equal(correctOrigin(editor('모름'), 0, 2), 0);
});
test('한글 조합의 첫 글자도 직접 입력한 글이다', () => {
  const view = editor('옛 '); view.put(2, 2, 'ㅋ', 'input.type.compose.start'); view.put(3, 3, 'ㅋ', 'input.type.compose.start'); assert.equal(view.shown, 'u:옛 |m:ㅋㅋ');
});
/** An editor whose text consists of `[mark, text]` parts. */
const parts = (...list) => { const view = editor(); for (const [mark, text] of list) { const at = view.state.doc.length; view.dispatch({ changes: { from: at, insert: text }, annotations: origin.of({ kind: 'template', runs: fill(text.length, mark) }) }); } return view; };
test('P2: 줄을 복사하면 그 줄의 출처를 따르고, 앞에 있는 같은 글을 따르지 않는다', () => {
  for (const command of [copyLineDown, copyLineUp]) { const view = parts(['m', '나는 이미 확인했다\n'], ['a', '확인했다'], ['m', '\n확인했다\n']); view.dispatch({ selection: { anchor: 13 } }); command(view); assert.equal(view.shown.replaceAll('\n', '').replace(/\|m:$/, ''), 'm:나는 이미 확인했다|a:확인했다확인했다|m:확인했다', command.name); }
  const lines = parts(['m', '네\n'], ['a', '네\n네'], ['m', '\n끝']); lines.dispatch({ selection: { anchor: 0, head: 0 } }); moveLineDown(lines); assert.equal(lines.state.field(marks).runs.reduce((n, [length, mark]) => n + (mark === 'm' ? length : 0), 0) <= 4, true);
});
test('P2: 커서 여러 개에 나눠 붙이면 각 줄의 출처를 따르고, 자리를 모르면 모두 내 글일 때만 내 글이다', () => {
  const view = parts(['m', '네'], ['u', '\n'], ['a', '네'], ['u', '\n..']); view.dispatch({ selection: { anchor: 0, head: 3 } }); const clip = copied(view.state), inside = () => evidence.of({ inside: clip, origins: {} });
  view.dispatch({ changes: [{ from: 4, insert: '네' }, { from: 5, insert: '네' }], userEvent: 'input.paste', annotations: inside() }); assert.equal(view.shown.replaceAll('\n', ''), 'm:네|u:|a:네|u:|m:네|u:.|a:네|u:.');
  const lone = parts(['m', '네'], ['u', '\n'], ['a', '네'], ['u', '\n']); lone.dispatch({ changes: { from: 4, insert: '네' }, userEvent: 'input.paste', annotations: inside() }); assert.equal(/m:네$/.test(lone.shown), false);
});
test('P2: 같은 글을 지운 순서가 달라도 실행 취소가 AI를 내 글로 만들지 않는다', () => {
  const view = parts(['m', '네'], ['a', '네']); view.put(1, 2, '', 'delete.backward'); view.put(0, 1, '', 'delete.backward'); undo(view); assert.equal(view.shown.startsWith('m:네네'), false); while (undo(view)); assert.ok(!/^m:네네/.test(view.shown));
});
test('P4: 한 번에, 또는 잇달아 들어온 20자가 넘는 글은 붙여넣은 글로 본다', () => {
  const put = (view, text, event, time) => view.put(view.state.doc.length, view.state.doc.length, text, event, Transaction.time.of(time)), kinds = view => [...new Set(view.state.field(marks).runs.map(([, mark]) => kindOf(mark)))].join('');
  const once = editor(); put(once, '글쓰기 도구가 이벤트 하나로 넣은 서른여덟 자쯤 되는 문장입니다', 'input.type', 0); assert.equal(kinds(once), 'u'); assert.equal(Object.values(once.state.field(marks).origins)[0].how, 'paste');
  const typed = editor(); for (const [i, char] of [...'사람이 한 글자씩 친 글은 스무 자가 넘어도 내 글입니다'].entries()) put(typed, char, 'input.type', i * 10); assert.equal(kinds(typed), 'm');
  const quick = editor(); put(quick, '내가 ', 'input.type', 0); for (let i = 0; i < 8; i++) put(quick, '네 글자씩', 'input.type', 5000 + i * 50); assert.equal(quick.shown, 'm:내가 |u:' + '네 글자씩'.repeat(8)); assert.equal(Object.keys(quick.state.field(marks).origins).length, 1);
  answerPaste(quick, originOf(quick.state.field(marks).runs[1][1]), 'mine'); assert.equal(kinds(quick), 'm');
  const slow = editor(); for (let i = 0; i < 8; i++) put(slow, '네 글자씩', 'input.type', i * 2000); assert.equal(kinds(slow), 'm');
  const list = editor(); for (let i = 0; i < 20; i++) put(list, '\n- ', 'input.type', i * 50); assert.equal(kinds(list), 'm');
  const ime = editor(); put(ime, '조합으로 한 번에 확정한 스무 자가 넘는 일본어 문장 같은 글', 'input.type.compose', 0); assert.equal(kinds(ime), 'm');
  const emoji = editor(); for (let i = 0; i < 20; i++) put(emoji, '👍🏽', 'input.type', i * 50); assert.equal(kinds(emoji), 'm');
});
test('실제로 누른 키나 입력기가 넘긴 글만큼만 내 글이다', () => {
  const at = (doc, from, to, insert, key, event = 'input.type') => { const view = editor(); if (doc) view.put(0, 0, doc, 'input.type.compose'); view.put(from, to, insert, event, [], key); return view.shown; };
  // Nobody pressed a key for it, whatever the event is called.
  for (const event of ['input.type', 'input.type.compose', 'input.type.compose.start']) for (const text of ['a', '남', '남이 넣음', '- ', '\n']) assert.equal(at('', 0, 0, text, '', event), 'u:' + text, event);
  // Snippets and additions: the letter that was typed stays 내 글.
  assert.equal(at('/', 0, 1, '\\frac{}{}', '/'), 'u:\\frac{}{}'); assert.equal(at('', 0, 0, 'a 덧붙임', 'a'), 'm:a|u: 덧붙임'); assert.equal(at('', 0, 0, '앞a', 'a'), 'u:앞|m:a'); assert.equal(at('', 0, 0, '@@a@@', 'a'), 'u:@@|m:a|u:@@');
  assert.equal(at('a', 0, 1, '\\frac{a}{}', '/'), 'u:\\frac{|m:a|u:}{}'); assert.equal(at('x+1', 0, 3, '\\frac{x+1}{}', '/'), 'u:\\frac{|m:x+1|u:}{}'); assert.equal(at('', 0, 0, 'banana', 'a'), 'u:banan|m:a');
  assert.equal(at('a/', 0, 2, '\\frac{a}{}', '', ''), 'u:\\frac{|m:a|u:}{}'); assert.equal(at('나는 학교에 갔다.', 0, 10, '학교에 나는 다녀왔다.', '', ''), 'u:학교에 나는 다녀왔|m:다.'); // A rewritten sentence is not wrapped.
  // What the editor adds for a key.
  assert.equal(at('', 0, 0, '()', '('), 'm:()'); assert.equal(at('', 0, 0, '「」', '「'), 'm:「」'); assert.equal(at('[', 1, 1, '[]]', '['), 'm:[[]]'); assert.equal(at('', 0, 0, '\n- ', '\n'), 'm:\n- '); assert.equal(at('', 0, 0, '""', '"'), 'm:""');
  // An input method hands over the whole word, the editor changes a part of it.
  assert.equal(at('안녕', 1, 2, '녕하', '안녕하', 'input.type.compose'), 'm:안녕하'); assert.equal(at('간', 0, 1, '가나', '가나', 'input.type.compose'), 'm:가나'); assert.equal(at('안녕', 1, 2, '녕하 덧붙임', '안녕하', 'input.type.compose'), 'm:안녕하|u: 덧붙임');
  // A plugin takes the key and inserts the letter itself, or something else.
  assert.equal(at('', 0, 0, 'a', 'a', ''), 'm:a'); assert.equal(at('', 0, 0, 'ab', 'a', ''), 'u:ab'); assert.equal(at('', 0, 0, 'a', 'a', 'input.complete'), 'u:a');
  const both = editor('가 나'); both.dispatch({ selection: { anchor: 0 } }); both.dispatch({ changes: [{ from: 0, insert: 'a' }, { from: 3, insert: 'a' }], userEvent: 'input.type', annotations: typedText.of('a') }); assert.equal(both.shown, 'm:a|u:가 나a');
  const many = editor('가 나'); many.dispatch({ selection: EditorSelection.create([EditorSelection.cursor(0), EditorSelection.cursor(3)]) }); many.dispatch({ changes: [{ from: 0, insert: 'a' }, { from: 3, insert: 'a' }], userEvent: 'input.type', annotations: typedText.of('a') }); assert.equal(many.shown, 'm:a|u:가 나|m:a');
  // No question for short pieces, also when they come quickly; one for a long one, and the letter stays.
  const quick = editor(); for (let i = 0; i < 9; i++) quick.put(quick.state.doc.length, quick.state.doc.length, '\\frac{}{}', 'input.type', Transaction.time.of(i * 50), '/'); assert.deepEqual(Object.keys(quick.state.field(marks).origins), []); assert.match(quick.shown, /^u:[^|]*$/);
  const long = editor(); long.put(0, 0, 'a' + ' 긴 글'.repeat(20), 'input.type', [], 'a'); assert.match(long.shown, /^m:a\|u:/); assert.equal(Object.keys(long.state.field(marks).origins).length, 1);
});
test('이모지와 결합 문자는 나뉘지 않는다', () => {
  const at = (before, after) => shown(after, follow({ runs: fill(before.length, 'm'), origins: {} }, before, after));
  assert.equal(at('😀', '😁'), 'u:😁'); assert.equal(at('가😀나', '가😀😁나'), 'm:가😀|u:😁|m:나'); assert.equal(at('e', 'e\u0301'), 'm:e|u:\u0301');
  const view = editor('👨‍👩‍👧'); view.put(8, 8, '✍🏽', 'input.type'); assert.equal(view.shown, 'u:👨‍👩‍👧|m:✍🏽');
});

test('기록은 왕복해도 같고, 손상되거나 맞지 않는 기록은 쓰지 않는다', () => {
  const value = { runs: [[2, 'm'], [3, 'a:x'], [1, 'u']], origins: { x: { kind: 'ai', tool: 'claude', text: 'AI글' }, old: { kind: 'ai', text: '지운 AI 글' }, gone: { kind: 'me' } } };
  const record = JSON.parse(JSON.stringify(toRecord(value, '내글AI글.'))); assert.deepEqual(record.runs, [[2, 'me'], [3, 'ai', 'x'], [1, 'unknown']]); assert.deepEqual(Object.keys(record.origins), ['x', 'old']);
  assert.deepEqual(fromRecord(record).runs, value.runs);
  for (const change of [{ version: 2 }, { runs: [[2, 'me']] }, { runs: [[6, 'mine']] }, { runs: [[-1, 'me'], [7, 'me']] }, { runs: [[6, 'constructor']] }, { runs: 'x' }, { text: 1 }]) assert.equal(fromRecord({ ...record, ...change }), null, JSON.stringify(change));
  assert.equal(fromRecord(null), null); assert.deepEqual(fromRecord(toRecord({ runs: [], origins: {} }, '')).runs, []);
  assert.deepEqual(fromRecord({ ...record, runs: [[2, 'me', 'x'], [4, 'me']] }).runs, [[6, 'm']]); // An AI origin cannot vouch for 내 글.
});

test('다른 프로그램의 기록: 출처 모름은 채우고, 확정 없이 AI를 내 글로 바꾸지 않는다', () => {
  const text = '하나 둘 셋', ours = { runs: [[3, 'u'], [3, 'a:x']], origins: { x: { kind: 'ai' } } }, all = (mark, origins = {}) => ({ runs: [[6, mark]], origins });
  assert.equal(shown(text, adopt(ours, text, all('a:y', { y: { kind: 'ai' } }), text)), 'a:하나 둘 셋');
  assert.equal(shown(text, adopt(ours, text, all('m'), text)), 'm:하나 |a:둘 셋');
  const confirmed = { c: { kind: 'me', how: 'confirmed' } }, corrected = { c: { kind: 'unknown', how: 'corrected' } }, both = { d: { kind: 'me', how: 'corrected' } };
  assert.equal(shown(text, adopt(ours, text, all('m:c', confirmed), text)), 'm:하나 |a:둘 셋'); // Confirming never covers AI text.
  assert.equal(shown(text, adopt(ours, text, all('u:c', corrected), text)), 'u:하나 둘 셋'); assert.equal(shown(text, adopt(ours, text, all('m:d', both), text)), 'm:하나 둘 셋');
  assert.equal(shown(text, adopt({ ...ours, origins: { ...ours.origins, ...corrected } }, text, all('u:c', corrected), text)), 'u:하나 |a:둘 셋'); // undone here
  // A record from before the correction does not bring the wrong label back.
  const fixed = { runs: [[6, 'u:c']], origins: corrected }; assert.equal(shown(text, adopt(fixed, text, all('a:y', { y: { kind: 'ai' } }), text)), 'u:하나 둘 셋');
  assert.equal(shown(text, adopt(fixed, text, all('m'), text)), 'u:하나 둘 셋'); assert.equal(shown(text, adopt(fixed, text, all('m:d', both), text)), 'm:하나 둘 셋');
  // Which of two equal passages was corrected cannot be known when the texts differ.
  assert.equal(shown('같은 글\n같은 글', adopt({ runs: [[9, 'a:x']], origins: ours.origins }, '같은 글\n같은 글', { runs: [[4, 'm:d']], origins: both }, '같은 글')).includes('m:'), false);
});

test('같은 글이 두 번 있어 어느 쪽이 원래 글인지 모르면 내 글로 두지 않고, 쓴 쪽의 기록이 정한다', () => {
  const line = '똑같은 문장입니다.\n', mine = { runs: [[line.length, 'm']], origins: {} }, twice = line + line, guess = follow(mine, line, twice);
  assert.equal(shown(twice, guess).includes('m:'), false);
  const theirs = { runs: [[line.length, 'u'], [line.length, 'm']], origins: {} }; assert.equal(shown(twice, adopt(guess, twice, theirs, twice)), `u:${line}|m:${line}`);
  // A shared ending is no doubt about the whole sentence.
  assert.equal(shown('나는 갑니다. 너도 갑니다.', follow({ runs: [[7, 'm']], origins: {} }, '나는 갑니다.', '나는 갑니다. 너도 갑니다.')), 'm:나는 갑니다.|u: 너도 갑니다.');
  assert.match(shown('가\n' + line + '나', follow({ runs: [[3, 'm']], origins: {} }, '가\n나', '가\n' + line + '나')), /^m:가.*m:나$/s);
});

test('두 앱의 기록은 어느 순서로 합쳐도 같은 종류가 된다', () => {
  const origins = { x: { kind: 'ai' }, y: { kind: 'quote' }, d: { kind: 'me', how: 'declared' }, c: { kind: 'unknown', how: 'corrected' }, e: { kind: 'me', how: 'corrected' }, k: { kind: 'ai', how: 'callout' } };
  const states = ['u', 'm', 'm:d', 'a:x', 'a:k', 'u:c', 'm:e'], text = '글자', of = mark => ({ runs: [[2, mark]], origins: mark[2] ? { [mark[2]]: origins[mark[2]] } : {} }), merge = (a, b) => adopt(of(a), text, of(b), text).runs[0][1];
  for (const a of states) for (const b of states) { assert.equal(merge(a, b), merge(b, a), `${a} ${b}`); for (const c of states) assert.equal(adopt(adopt(of(a), text, of(b), text), text, of(c), text).runs[0][1], adopt(of(a), text, adopt(of(b), text, of(c), text), text).runs[0][1], `${a} ${b} ${c}`); }
  assert.equal(merge('m', 'u'), 'm'); assert.equal(merge('m:d', 'a:x'), 'a:x'); assert.equal(merge('a:x', 'u:c'), 'u:c'); assert.equal(merge('u:c', 'm'), 'u:c');
});

test('비율, 속성, 종류별 글', () => {
  assert.deepEqual(percentages({ count: { m: 1, a: 998, q: 0, u: 1 }, total: 1000 }), { m: 1, a: 98, u: 1 }); assert.deepEqual(percentages({ count: { m: 0 }, total: 0 }), {});
  const text = '---\na: b\n---\n내 AI', value = { runs: [[13, 'u'], [2, 'm'], [2, 'a']], origins: {} };
  assert.deepEqual(shares(text, value.runs), { count: { m: 1, a: 2, q: 0, u: 0 }, total: 3 }); assert.equal(onlyKind(text, value.runs, 'a'), 'AI');
  const apply = (source, runs) => { const change = propertyChange(source, runs); return change ? source.slice(0, change.from) + change.insert + source.slice(change.to) : source; };
  assert.equal(apply(text, value.runs), '---\na: b\nauthorship: mixed\n---\n내 AI'); assert.equal(apply('AI', [[2, 'a']]), '---\nauthorship: ai\n---\nAI');
  const list = '---\nauthorship:\n  - ai\n---\n글'; assert.equal(apply(list, [[list.length, 'm']]), list); assert.equal(apply('---\nAuthorship: human\n---\n글', [[26, 'u'], [1, 'a']]), '---\nAuthorship: ai\n---\n글');
  assert.equal(apply('---\nauthorship: human\n---\n글', [[27, 'u']]), '---\nauthorship: mixed\n---\n글');
  assert.equal(apply('내 글', [[3, 'm']]), '내 글'); assert.equal(apply('---\nauthorship: human\n---\n가나', [[26, 'u'], [1, 'm'], [1, 'u']]), '---\nauthorship: mixed\n---\n가나');
  assert.equal(apply('---\nauthorship: 홍길동\n---\nAI', [[23, 'u'], [2, 'a']]), '---\nauthorship: 홍길동\n---\nAI'); assert.equal(propertyFor('', []), null);
});

test('다른 편집기에서는 알려 준 변경만 따로 읽는다', () => {
  const classify = tr => tr.isUserEvent('set') ? { kind: 'changed' } : tr.annotation(Transaction.userEvent) === 'input.autocomplete' ? { kind: 'link' } : null;
  const start = (text, runs) => { let state = EditorState.create({ doc: text, extensions: authorship({ classify }) }); return state.update({ effects: setMarks.of({ runs, origins: {} }) }).state; };
  const kinds = state => { const parts = []; each(state.field(marks).runs, 0, state.doc.length, (from, to, mark) => { const text = state.sliceDoc(from, to); if (parts.at(-1)?.[0] === mark) parts.at(-1)[1] += text; else parts.push([mark, text]); }); return parts.map(part => part.join(':')).join('|'); };
  let state = start('내가 쓴 줄\nAI가 쓴 줄\n끝', [[7, 'm'], [8, 'a'], [1, 'm']]), next = '새 줄\n내가 쓴 줄\nAI가 쓴 줄\n더한 줄\n끝';
  state = state.update({ changes: { from: 0, to: state.doc.length, insert: next }, userEvent: 'set' }).state; assert.equal(kinds(state), 'u:새 줄\n|m:내가 쓴 줄\n|a:AI가 쓴 줄\n|u:더한 줄\n|m:끝');
  // Another plugin that rewrites the whole note.
  state = start('내가 쓴 줄\nAI가 쓴 줄\n끝', [[7, 'm'], [8, 'a'], [1, 'm']]).update({ changes: { from: 0, to: 16, insert: '# 제목\n내가 쓴 줄\n\nAI가 쓴 줄\n끝!' } }).state; assert.doesNotMatch(kinds(state), /m:[^|]*(제목|AI|!)/); assert.match(kinds(state), /m:내가 쓴 줄/); assert.match(kinds(state), /a:AI가 쓴 줄/);
  state = start('[[나', [[3, 'm']]).update({ changes: { from: 0, to: 3, insert: '[[나의 노트]]' }, userEvent: 'input.autocomplete' }).state; assert.equal(kinds(state), 'm:[[나의 노트]]');
});

test('콜아웃이나 속성만 보고 AI라고 한 글은, 입력하면서 남긴 기록을 이기지 못한다', () => {
  const text = '> [!ai] 정리 · claude\n> AI가 쓴 문장 INSIDE\n', at = text.indexOf('INSIDE'), typed = { runs: [[at, 'a:x'], [6, 'm'], [1, 'a:x']], origins: { x: { kind: 'ai', how: 'command', tool: 'claude' } } }, want = 'a:> [!ai] 정리 · claude\n> AI가 쓴 문장 |m:INSIDE|a:\n';
  // Folio reads the file before the record of the letters arrives.
  const before = text.replace(' INSIDE', ''), guess = overlay(follow({ runs: fill(before.length, 'a:x'), origins: typed.origins }, before, text), declared(text, { property: false })); assert.doesNotMatch(shown(text, guess), /m:/);
  assert.equal(shown(text, adopt(guess, text, typed, text)), want); assert.equal(shown(text, adopt(typed, text, guess, text)), want); assert.equal(shown(text, adopt(declared(text), text, typed, text)), want);
  for (const how of ['property', 'inline', 'callout']) assert.equal(adopt({ runs: [[2, 'a:c']], origins: { c: { kind: 'ai', how } } }, '글자', { runs: [[2, 'm']], origins: {} }, '글자').runs[0][1], 'm');
  // Recorded AI text stays, and a conclusion still says more than nothing.
  assert.equal(adopt({ runs: [[2, 'a:c']], origins: { c: { kind: 'ai', how: 'command' } } }, '글자', { runs: [[2, 'm']], origins: {} }, '글자').runs[0][1], 'a:c'); assert.equal(adopt({ runs: [[2, 'u']], origins: {} }, '글자', { runs: [[2, 'a:c']], origins: { c: { kind: 'ai', how: 'callout' } } }, '글자').runs[0][1], 'a:c');
});
test('한 문장에 고친 AI 글이 여럿이어도 표시는 하나다: 겹친 표시는 한글 조합을 끊는다', () => {
  const text = '회z의는 화요일, 예산과 인z원을 정했다. 둘째.', origins = { x: { kind: 'ai', text: '회의는 화요일, 예산을 정했다.' }, y: { kind: 'ai', text: '예산과 인원을' } }, runs = [[1, 'a:x'], [1, 'm'], [8, 'a:x'], [5, 'a:y'], [1, 'm'], [2, 'a:y'], [text.length - 18, 'a:x']], found = editedSentences(text, 0, { runs, origins });
  assert.ok(found.length > 1); const [one, ...more] = stretches(found.filter(item => item.from === 0)); assert.deepEqual(more, []); assert.equal(one.from, 0);
  assert.deepEqual(stretches([{ from: 5, to: 9 }, { from: 0, to: 3 }, { from: 2, to: 5 }, { from: 11, to: 12 }]), [{ from: 0, to: 9 }, { from: 11, to: 12 }]); assert.deepEqual(stretches([]), []);
});
