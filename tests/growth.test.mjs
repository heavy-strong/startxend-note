import assert from 'node:assert/strict';
import test from 'node:test';
import { adopt, describe, describeText, fill, fromRecord, kindOf, lengthOf, onlyKind, textOf, toRecord } from '../authorship/core.js';
import { addDays, aiPieces, answeredOn, belongs, countsAsOwn, dressed, entry, folded, insertion, INTERVALS, isClose, isOther, knowledge, likeness, locate, mayBelong, monthly, parseIntervals, quoted, recalls, shownFor, snap, sourcesIn, states, subjectAt, todays, veil } from '../growth.js';
import { unclosed } from '../notes.js';
import { holds, mergeGrowth, quickHash, readGrowth } from '../shared/growth.js';

/** `[['m', '글'], ['a:x', '글']]` → a note and its marks. */
function made(parts, title = '노트') {
  const origins = {}, content = parts.map(([, text]) => text).join('');
  for (const [mark, text] of parts) { const id = mark.slice(2); if (id) origins[id] = { kind: { a: 'ai', u: 'unknown', m: 'me', q: 'quote' }[mark[0]], how: 'declared', text: (origins[id]?.text ?? '') + text }; }
  return { note: { title, content, tags: [], folder: '' }, marks: { runs: parts.filter(([, text]) => text).map(([mark, text]) => [text.length, mark]), origins } };
}
const at = day => new Date(day + 'T12:00:00');
const AI = '물은 섭씨 100도에서 끓는다. 높은 산에서는 기압이 낮아서 더 낮은 온도에서 끓는다.';
const ref = ({ marks, note }) => sourcesIn(aiPieces(note.content, marks), marks.origins);

test('Korean texts that differ only in particles, spacing or marks are close; other wording is not', () => {
  for (const own of ['물이 섭씨 100도에서 끓는다. 높은 산에서 기압이 낮아 더 낮은 온도에서 끓는다.', '물은섭씨100도에서끓는다. 높은산에서는 기압이낮아서 더낮은온도에서 끓는다', '**물은** 섭씨 100도에서 끓는다', '높은 산에서는 기압이 낮아서 더 낮은 온도에서 끓는다. 물은 섭씨 100도에서 끓는다.', '물은 섭씨 100도에서 끓는다 그리고 높은 산에서는 기압이 낮아서 더 낮은 온도에서 끓는다'.normalize('NFD')]) assert.equal(isClose(own, AI), true, own);
  for (const own of ['산꼭대기에서 라면이 설익는 이유는 누르는 공기가 적어 물이 일찍 끓기 때문이다.', '회의는 화요일에 한다.', '압력이 줄면 끓는점도 내려간다.', '물', '', '...']) assert.equal(isClose(own, AI), false, own);
  assert.equal(isClose('물은 섭씨 100도에서 끓는다. 나는 이걸 등산하면서 라면을 끓일 때 처음 느꼈고 그 뒤로 압력솥이 왜 빠른지도 이해했다. 뚜껑을 눌러 두면 반대로 끓는점이 올라간다.', AI), false, 'mostly own');
  assert.ok(likeness('학교에 간다', '학교를 간다') > .9);
});

test('AI text starts unchecked; a sentence can differ from the rest and loses its state when it is edited', () => {
  const made1 = made([['m', '내 글. '], ['a:x', AI]]), { note, marks } = made1, sources = ref(made1), of = entries => states(note.content, marks, entries).map(item => [note.content.slice(item.from, item.to), item.state]);
  assert.deepEqual(of([]), [[AI, 'unchecked']]);
  const checked = entry('check', { sources, state: 'checked' }, at('2026-12-01')), wrong = entry('check', { sources, state: 'wrong', quote: '물은 섭씨 100도에서 끓는다.' }, at('2026-12-02'));
  assert.deepEqual(of([checked, wrong]).map(([, state]) => state), ['wrong', 'checked']);
  assert.deepEqual(of([checked, wrong, entry('check', { sources, state: 'checked' }, at('2026-12-03'))]), [[AI, 'checked']]);
  const edited = made([['m', '내 글. '], ['a:x', AI.replace('100', '90')]]); edited.marks.origins = marks.origins;
  assert.deepEqual(states(edited.note.content, edited.marks, [wrong]).map(item => item.state), ['unchecked']);
  const start = note.content.indexOf('100'), fixed = { content: note.content.replace('100', '99'), runs: [[7, 'm'], [start - 7, 'a:x'], [2, 'm'], [note.content.length - start - 3, 'a:x']] };
  assert.deepEqual(states(fixed.content, { runs: fixed.runs, origins: marks.origins }, [checked, wrong]).map(item => item.state), ['unchecked', 'unchecked', 'checked'], 'a wrong sentence does not become checked by an edit');
  const other = { ...marks, runs: marks.runs.map(([n, mark]) => [n, mark.replace('x', 'y')]), origins: { y: marks.origins.x } };
  assert.deepEqual(states(note.content, other, [checked]).map(item => item.state), ['checked'], 'another id for the same AI text');
  assert.deepEqual(of([entry('check', { sources, state: 'nonsense' }), entry('check', { state: 'checked' })]), [[AI, 'unchecked']], 'damaged entries');
  const shown = dressed(marks, states(note.content, marks, [checked, wrong])); assert.equal(lengthOf(shown.runs), note.content.length); assert.deepEqual(shown.runs.map(([, mark]) => shown.origins[mark.slice(2)]?.state), [undefined, 'wrong', 'checked']);
});

test('text without a known origin id never counts as checked', () => {
  const note = { content: AI }, marks = { runs: [[AI.length, 'a']], origins: {} };
  assert.deepEqual(states(AI, marks, [entry('check', { sources: [{ id: '', key: '' }], state: 'checked' })]).map(item => item.state), ['unchecked']); assert.ok(note);
});

test('a selection grows to whole sentences', () => { const from = AI.indexOf('100'); const { from: a, to: b } = snap(AI, from, from + 3); assert.equal(AI.slice(a, b), '물은 섭씨 100도에서 끓는다.'); });

test('AI text is folded until a thought is written, and the text itself stays as it is', () => {
  const one = made([['u', '---\nauthorship: mixed\n---\n'], ['m', '내 글.\n\n'], ['a:x', AI + '\n\n'], ['a:y', '- ' + AI + '\n'], ['m', '\n끝'], ['a:z', ' 짧다']]), { note, marks } = one, text = note.content;
  const parts = folded(text, marks, []); assert.equal(parts.length, 1); assert.equal(text.slice(parts[0].from, parts[0].to), `${AI}\n\n- ${AI}`);
  const seen = veil(text, marks, parts, () => '접힘'); assert.equal(seen.text.split('\n').length, text.split('\n').length); assert.equal(lengthOf(seen.marks.runs), seen.text.length); assert.ok(!seen.text.includes('100도') && seen.text.includes('내 글.') && seen.text.includes('끝'));
  const thought = entry('thought', { sources: ref(one).slice(0, 1) }); assert.equal(folded(text, marks, [thought]).length, 1, 'the other AI text is still new');
  assert.equal(folded(text, marks, [], new Set(['x', 'y'])).length, 0);
  assert.equal(folded(text, marks, [entry('thought', { sources: ref(one) })]).length, 0);
});

const value = (text, runs = fill(text.length, 'm'), origins = {}) => ({ text, marks: { runs, origins } });
const put = (note, marks, type, val, extra = {}) => { const item = entry(type), change = insertion(note, type, item.id, val, { subject: '제목', day: '2026-12-25', ...extra }, item.time); return { item, change, text: note.content.slice(0, change.from) + change.insert + note.content.slice(change.from) }; };
test('own text is only inserted: nothing in the note changes, and only typed text becomes own', () => {
  const notes = ['', '# 제목\n\n글', '글\n\n\n', '---\na: b\n---', '---\na: b\n---\n', '```\n닫지 않은 코드', '글\n\n## 내 생각\n\n전에 쓴 것\n\n\n## 다음\n끝', '글\n\n## 내 생각', '- 목록\n  - 안쪽', '> [!ai] AI\n> 글', '글\n## 내 생각\n### 안쪽\n글\n# 큰 제목'];
  for (const content of notes) {
    const note = { title: '제목', content, tags: [] }, typedPart = '내가 쓴 글이다.', pasted = '붙인 글', val = value(`\n${typedPart} ${pasted}\n`, [[typedPart.length + 2, 'm'], [pasted.length, 'u:p'], [1, 'm']], { p: { kind: 'unknown', how: 'paste' } });
    const { item, change, text } = put(note, null, 'thought', val);
    assert.equal(lengthOf(change.runs), change.insert.length, content);
    assert.equal(text.replace(change.insert, ''), content, content);
    const own = change.runs.reduce(({ at, got }, [length, mark]) => ({ at: at + length, got: got + (kindOf(mark) === 'm' ? change.insert.slice(at, at + length) : '') }), { at: 0, got: '' }).got;
    assert.equal(own.trim(), typedPart); assert.ok(change.runs.some(([, mark]) => mark === 'm:' + item.id)); assert.equal((text.match(/^## 내 생각$/gm) ?? []).length, 1);
    assert.ok(!/^---/.test(content) || text.startsWith('---\na: b\n---'), content);
    const { headings } = { headings: text.split('\n') }; assert.ok(headings.indexOf('## 내 생각') < headings.findIndex(line => line.includes(typedPart)));
  }
  const between = put({ title: '제목', content: notes[6], tags: [] }, null, 'thought', value('새 글')).text; assert.ok(between.indexOf('전에') < between.indexOf('새 글') && between.indexOf('새 글') < between.indexOf('## 다음'));
});

test('knowledge is only what was typed in the dialog and is still in the note', () => {
  const pasted = value('붙여넣은 긴 글입니다', [[11, 'u:p']]); assert.equal(countsAsOwn(pasted), false); assert.equal(countsAsOwn(value('AI 글입니다 그대로', [[11, 'a:x']])), false); assert.equal(countsAsOwn(value('직접 쓴 글이다')), true); assert.equal(countsAsOwn(value('...  !!')), false);
  assert.equal(countsAsOwn(value('확정한 글이지만 입력 아님', [[14, 'm:c']])), false, 'confirmed text was not typed here');
  const note = { title: '제목', content: '', tags: [] }, { item, change, text } = put(note, null, 'rewrite', value('기압이 낮으면 일찍 끓는다')), after = { ...note, content: text }, marks = { runs: change.runs, origins: change.origins };
  assert.equal(knowledge(after, marks, [item])[0].text, '기압이 낮으면 일찍 끓는다');
  assert.equal(knowledge(after, { ...marks, runs: fill(text.length, 'u') }, [item]).length, 0); assert.ok(onlyKind(text, marks.runs, 'm').includes('기압'));
});

test('questions come back after growing pauses, at most five a day, and the later answer of a day counts', () => {
  const item = entry('recall', { question: '?' }, at('2026-12-01')), answer = (result, day, hour = 12) => entry('answer', { recall: item.id, result }, new Date(`${day}T${String(hour).padStart(2, '0')}:00:00`)), later = list => recalls(list, INTERVALS, '2040-01-01')[0].due, due = (...answers) => later([item, ...answers]);
  assert.equal(due(), '2026-12-04'); assert.equal(due(answer('right', '2026-12-04')), '2026-12-11'); assert.equal(due(answer('partly', '2026-12-04')), '2026-12-07');
  assert.equal(due(answer('right', '2026-12-04'), answer('right', '2026-12-11'), answer('wrong', '2027-01-01')), '2027-01-04');
  assert.equal(due(answer('right', '2026-12-04', 9), answer('wrong', '2026-12-04', 10)), '2026-12-07'); assert.equal(addDays('2026-12-30', 3), '2027-01-02'); assert.equal(addDays('2027-03-13', 1), '2027-03-14');
  let last = '2026-12-01'; const many = []; for (let i = 0; i < 9; i++) { last = later([item, ...many]); many.push(answer('right', last)); } assert.equal(later([item, ...many]), addDays(last, INTERVALS.at(-1)));
  assert.deepEqual(recalls([item, entry('stop', { recall: item.id })]), []);
  const list = Array.from({ length: 8 }, (_, i) => recalls([entry('recall', {}, at(`2026-12-0${i + 1}`))])[0]); assert.deepEqual(todays(list, '2026-12-25').map(one => one.item.day.at(-1)), ['1', '2', '3', '4', '5']); assert.equal(todays(list, '2026-12-03').length, 0);
  list[0].answers = [{ day: '2026-12-25' }]; assert.equal(todays(list, '2026-12-25').length, 4);
  // A question that was answered today and then stopped was one of the five.
  const asked = [item, answer('right', '2026-12-25'), entry('stop', { recall: item.id })]; assert.equal(answeredOn(asked, '2026-12-25'), 1); assert.equal(answeredOn(asked, '2026-12-24'), 0); assert.equal(todays(list.slice(1), '2026-12-25', 5, answeredOn(asked, '2026-12-25')).length, 4);
  // The clock was a year ahead for one answer: the next question does not wait for that year.
  const late = [item, answer('right', '2026-12-04'), answer('right', '2027-12-11')], today = '2026-12-12'; assert.equal(recalls(late, INTERVALS, today)[0].due, '2026-12-25'); assert.equal(recalls([...late, answer('right', '2026-12-25')], INTERVALS, '2026-12-25')[0].due, addDays('2026-12-25', 60)); assert.equal(recalls([entry('recall', {}, at('2027-12-01'))], INTERVALS, today)[0].due, today); assert.equal(recalls([item, answer('right', '2026-12-13')], INTERVALS, today)[0].due, '2026-12-20'); // One day is only another time zo
  assert.deepEqual(parseIntervals('2, 5 9'), [2, 5, 9]); for (const bad of ['', '5, 3', '0', 'a', '1.5', '3,3']) assert.equal(parseIntervals(bad), null, bad);
});

test('AI text that is unchecked or wrong never comes up', () => {
  const one = made([['m', '# 끓는점\n\n내가 쓴 설명.\n\n'], ['a:x', AI], ['m', '\n\n## 다시 떠올린 기록\n\n전에 쓴 답\n']]), { note, marks } = one, sources = ref(one), whole = entry('recall', {}), passage = entry('recall', { quote: AI, sources }), good = entry('check', { sources, state: 'checked' }, at('2026-12-01')), bad = entry('check', { sources, state: 'wrong', quote: '물은 섭씨 100도에서 끓는다.' }, at('2026-12-02'));
  for (const entries of [[], [entry('check', { sources, state: 'wrong' })]]) { assert.equal(shownFor(note, marks, entries, passage), null); const seen = shownFor(note, marks, entries, whole); assert.ok(!seen.text.includes('100도') && seen.text.includes('내가 쓴 설명') && !seen.text.includes('전에 쓴 답')); assert.equal(seen.left, 1); assert.equal(lengthOf(seen.marks.runs), seen.text.length); }
  assert.equal(shownFor(note, marks, [good], passage).text, AI); assert.equal(shownFor(note, marks, [good, bad], passage), null); const seen = shownFor(note, marks, [good, bad], whole); assert.ok(!seen.text.includes('100도') && seen.text.includes('높은 산'));
  const only = made([['a:x', AI]]); assert.equal(shownFor(only.note, only.marks, [], whole), null);
  const gone = { ...note, content: '모두 지움' }, empty = { runs: [[5, 'm']], origins: {} }; assert.equal(shownFor(gone, empty, [good], passage), null); assert.equal(shownFor(gone, empty, [], entry('recall', { quote: '내가 쓴 설명.' })).gone, true);
  const after = made([['m', '내가 고쳐 쓴 설명과 예시.\n\n다른 문단']]); assert.equal(shownFor(after.note, after.marks, [], entry('recall', { quote: '내가 쓴 설명과 예시.' })).changed, true);
});

test('a heading written by an unchecked AI is not used as a question', () => {
  const one = made([['m', '## 내 소제목\n글\n'], ['a:x', '## AI 소제목\nAI 글입니다 여기에 씁니다\n']], '회의'), end = one.note.content.length;
  assert.equal(subjectAt(one.note, one.marks, [], end), '회의 › 내 소제목'); assert.equal(subjectAt(one.note, one.marks, [entry('check', { sources: ref(one), state: 'checked' })], end), '회의 › AI 소제목'); assert.equal(subjectAt(one.note, one.marks, [], 0), '회의');
});

test('a passage is found again after an edit, and not where nothing is like it', () => {
  const text = '# 제목\n\n첫 문단은 다른 이야기다.\n\n기압이 낮아지면 물이 일찍 끓는다. 그래서 산에서는 밥이 설익는다.\n\n끝'; const found = locate(text, '기압이 낮으면 물은 일찍 끓는다. 그래서 산에서 밥이 설익는다.');
  assert.equal(found.exact, false); assert.ok(text.slice(found.from, found.to).startsWith('기압이')); assert.equal(locate(text, '회의 날짜는 화요일로 정했다'), null);
});

test('entries of two programs come together, in any order, and unknown ones stay', () => {
  const file = (...entries) => ({ version: 1, seen: {}, entries }), a = entry('recall', {}, at('2026-12-01')), b = entry('future-type', { x: 1 }, at('2026-12-02')), c = entry('stop', { recall: a.id }, at('2026-12-03'));
  assert.deepEqual(mergeGrowth(file(a, c), file(a, b)).entries, [a, b, c]); assert.deepEqual(mergeGrowth(file(b), file(c, a)), mergeGrowth(file(a, c), file(b))); assert.ok(holds(file(a, b), file(a)) && !holds(file(a), file(b)));
  for (const bad of [null, {}, { version: 2, entries: [] }, { version: 1 }, []]) assert.equal(readGrowth(bad), null); assert.equal(readGrowth({ version: 1, entries: [null, 1, {}, a] }).entries.length, 1);
});

test('a month shows how much came back after how long, and subjects, but no rate', () => {
  const item = entry('recall', {}, at('2026-11-20')), entries = [item, entry('answer', { recall: item.id, result: 'right' }, at('2026-11-23')), entry('answer', { recall: item.id, result: 'wrong' }, at('2026-12-01')), entry('answer', { recall: item.id, result: 'right' }, at('2026-12-04')), entry('rewrite', { subject: '가' }, at('2026-12-05')), entry('change', { subject: '나' }, at('2026-11-05'))];
  const month = monthly([{ note: {}, entries }], '2026-12'); assert.deepEqual(month.gaps.map(({ right, wrong }) => [right, wrong]), [[1, 0], [0, 1], [0, 0]]); assert.equal(month.asked, 2); assert.equal(month.rewritten.length, 1); assert.equal(month.changed.length, 0); assert.ok(!('rate' in month));
});

test('AI text or a passage alone does not say which note is meant; the whole text or own text does', () => {
  const one = made([['a:x', AI]]), value = { version: 1, seen: {}, entries: [entry('check', { sources: ref(one), state: 'checked' })] };
  assert.equal(belongs(value, 'x', one.marks.origins), false); assert.equal(belongs({ ...value, entries: [entry('recall', { quote: AI })] }, AI + ' 더', {}), false);
  assert.equal(belongs({ ...value, seen: { print: quickHash(AI) } }, AI, {}), true); assert.equal(belongs({ ...value, seen: { print: quickHash(' \n') } }, ' \n', {}), false); const own = entry('thought'); assert.equal(belongs({ ...value, entries: [own] }, 'x', { [own.id]: { kind: 'me' } }), true);
  // Under the same name it is enough.
  assert.equal(mayBelong(value, 'x', one.marks.origins), true); assert.equal(mayBelong(value, 'x', { other: { kind: 'ai', text: AI } }), true); assert.equal(mayBelong(value, 'x', { other: { kind: 'ai', text: '전혀 다른 AI 글이 여기에 있습니다' } }), false);
  assert.equal(isOther(AI, '회의는 화요일에 하기로 했다. 준비물은 노트북과 충전기.'), true); assert.equal(isOther(AI, '앞에 새로 쓴 글. 높은 산에서는 기압이 낮아서 그렇다.'), false); assert.equal(isOther('짧은 글', '전혀 다른 말'), false);
});

test('the link from own text to its entry survives the record and another writer', () => {
  const note = { title: '제목', content: '', tags: [] }, { item, change, text } = put(note, null, 'rewrite', value('기압이 낮으면 일찍 끓는다')), marks = fromRecord(toRecord({ runs: change.runs, origins: change.origins }, text));
  assert.equal(marks.origins[item.id].how, 'rewritten'); assert.equal(knowledge({ ...note, content: text }, marks, [item]).length, 1);
  assert.equal(knowledge({ ...note, content: text }, adopt(marks, text, { runs: marks.runs.map(([length, mark]) => [length, mark[0]]), origins: {} }, text), [item]).length, 1);
});

test('the label speaks for the whole AI text, and each sentence for itself', () => {
  const one = made([['a:x', AI], ['m', ' 내 글']]), { note, marks } = one, sources = ref(one), [first, second] = ['물은 섭씨 100도에서 끓는다.', '높은 산에서는 기압이 낮아서 더 낮은 온도에서 끓는다.'], mark = (state, quote, d = '01') => entry('check', { sources, state, quote }, at('2026-12-' + d));
  const label = entries => { const shown = dressed(marks, states(note.content, marks, entries)), ai = shown.runs.filter(([, item]) => kindOf(item) === 'a').map(([, item]) => item); assert.equal(new Set(ai.map(item => textOf(item, shown.origins))).size, 1, 'one text, one label'); return [describeText(ai[0], shown.origins).split(' · ').at(-1), ...new Set(ai.map(item => describe(item, shown.origins).split(' · ').at(-1)))]; };
  assert.deepEqual(label([]), ['미확인', '미확인']); assert.deepEqual(label([mark('wrong', first)]), ['일부 틀림', '틀림', '미확인']); assert.deepEqual(label([mark('checked', second)]), ['일부 확인', '미확인', '출처 확인']);
  assert.deepEqual(label([mark('checked'), mark('wrong', second, '02')]), ['일부 틀림', '출처 확인', '틀림']); assert.equal(label([mark('wrong', first), mark('wrong', second)])[0], '틀림', 'the space between two wrong sentences does not count'); assert.deepEqual(label([mark('wrong')]), ['틀림', '틀림']);
});

test('AI text shown away from its note keeps its name and state, also after it was deleted there', () => {
  const one = made([['a:x', AI], ['m', '\n\n'], ['a:y', '두 번째 AI 글은 따로 있다.']]), sources = ref(one), text = AI + '\n\n두 번째 AI 글은 따로 있다.', wrong = entry('check', { sources: sources.slice(1), state: 'wrong' });
  for (const marks of [one.marks, { ...one.marks, runs: [] }]) { const shown = quoted(text, marks, sources), found = states(text, shown, [wrong]).filter(item => /\S/.test(text.slice(item.from, item.to))); assert.equal(lengthOf(shown.runs), text.length); assert.deepEqual(found.map(item => [item.mark, item.state]), [['a:x', 'unchecked'], ['a:y', 'wrong']]); }
  assert.equal(kindOf(quoted('모르는 글', { runs: [], origins: {} }, [{ id: 'gone' }]).runs[0][1]), 'a'); assert.deepEqual(quoted('', one.marks, sources).runs, []);
});

test('a text written again takes the place of the earlier one in the list, and only there', () => {
  const texts = ['첫 번째로 쓴 글이다', '두 번째로 쓴 글이다', '세 번째로 쓴 글이다'], items = []; for (const _ of texts) items.push(entry('rewrite', { replaces: items.at(-1)?.id }));
  const all = made(texts.map((text, i) => ['m:' + items[i].id, text + '\n'])), list = (keep, entries = items) => { const parts = made(texts.flatMap((text, i) => keep.includes(i) ? [['m:' + items[i].id, text + '\n']] : [])); return knowledge(parts.note, parts.marks, entries).map(one => one.text); };
  assert.deepEqual(knowledge(all.note, all.marks, items).map(one => one.text), [texts[2]]); assert.deepEqual(list([0, 2]), [texts[2]], 'the middle one was deleted'); assert.deepEqual(list([0, 1]), [texts[1]]); assert.deepEqual(list([0]), [texts[0]], 'the later ones were deleted');
  const loop = [{ ...items[0], replaces: items[1].id }, items[1]]; assert.ok(list([0, 1], loop).length <= 1); assert.equal(list([0], [{ ...items[0], replaces: items[0].id }]).length, 1);
});

test('own text never goes into a comment or code that is still open', () => {
  for (const open of ['%%', '```', '$$', '<!--', '글 %% 뒤']) for (const content of [`글\n\n${open}\n가려진 글\n`, `---\na: 1\n---\n글\n\n## 내 생각\n\n먼저 쓴 글\n\n${open}\n가려진 글\n`]) {
    const { text } = put({ title: '제목', content, tags: [] }, null, 'thought', value('새로 쓴 내 글입니다')); const before = text.slice(0, text.indexOf('새로 쓴')); assert.equal(unclosed(before), '', text); assert.equal(text.replace(/## 내 생각\n\n\*\*제목\*\* · 2026-12-25\n\n새로 쓴 내 글입니다\n\n/, ''), content, text);
  }
});
