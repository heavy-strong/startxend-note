// Is the text of a command still there? The judging alone, in memory: texts of other commands around ours, then one save by somebody.
import test from 'node:test';
import assert from 'node:assert/strict';
import { follow, UNKNOWN } from '../authorship/core.js';
import { append, judge, put } from '../cli/text.js';

const NOTE = '첫 줄\n\n둘째 이야기입니다\n\n끝\n'; let ids = 0;
const add = (note, text, agent = 'claude') => { const who = { id: 'c' + ++ids, agent, day: '2026-12-27', time: '2026-12-27T00:00:00.000Z' }; return { ...put(note, append(note, text, null, who), who), id: who.id }; };
const person = (note, text) => ({ text, marks: follow(note.marks, note.text, text) }), start = (text = NOTE) => ({ text, marks: { runs: [[text.length, 'm']], origins: {} } });
const callout = (note, id) => note.marks.origins[id].text, without = (text, part) => { const at = text.lastIndexOf(part); return text.slice(0, at).replace(/\n+$/, '\n') + text.slice(at + part.length).replace(/^\n+(?=[^\n])/, '\n'); }, swap = (text, part, next) => { const at = text.lastIndexOf(part); return text.slice(0, at) + next + text.slice(at + part.length); };

const PAIRS = [['점검 완료: 이상 없음', '점검 완료: 이상 있음'], ['점검 완료: 이상 없음', '점검 완료'], ['점검 완료', '점검 완료: 이상 없음'], ['완료했습니다', '완료했습니다'], ['회의록을 정리했습니다', '빌드가 실패했습니다'], ['요약\n끝났습니다', '검토\n끝났습니다'], ['점검 완료\n이상 없음\n다음은 월요일', '이상 없음']];
/** Every order of an earlier text, ours, maybe a later one, and one save. `right`: what the answer may be. */
function* cases() {
  for (const [first, ours] of PAIRS) for (const later of [null, first, '전혀 다른 글', ours + ' 그리고 더']) for (const late of later ? [false, true] : [false]) {
    const one = add(start(), first, 'codex'), last = { note: one, ...add(one, ours) }, own = callout(last, last.id), theirs = callout(one, one.id), seen = later && !late ? add(last, later, 'codex') : last, line = first.split('\n')[0], typed = text => text.replace('첫 줄', '첫 줄 입력');
    const saves = {
      'an old text, the line of the person changed': [typed(one.text), 'lost'], 'an old text, the earlier text changed': [one.text.replace(line, line + ' 입력'), 'lost'], 'an old text, the earlier text folded': [one.text.replace('[!ai]+', '[!ai]-'), 'lost'], 'a text from before both, changed': [typed(NOTE), 'lost'],
      'a text from before both': [NOTE, 'undone'], 'the person types elsewhere': [typed(seen.text), 'kept'], 'the person changes the earlier text': [seen.text.replace(line, line + ' 입력'), 'kept'], 'the person takes the earlier text away': [without(seen.text, theirs), 'kept'],
      'the person takes ours away': [without(seen.text, own), 'undone', 'unsure'], 'the person corrects ours and types': [typed(swap(seen.text, own, own + '!')), 'kept', 'unsure'], 'the person makes ours the same as the earlier text and types': [typed(swap(seen.text, own, swap(own, ours, first))), 'kept', 'unsure'],
    };
    for (const [name, [text, ...right]] of Object.entries(saves)) { if (text === seen.text) continue; const saved = person(seen, text); yield { name: `${name} | ${first} | ${ours} | ${later ?? '-'}${late ? ', added after the save' : ''}`.replace(/\n/g, '⏎'), last, note: late ? add(saved, later, 'codex') : saved, ours, right }; }
  }
}
test('judged right, whatever other commands wrote around our text', () => {
  let n = 0; const wrong = []; for (const { name, last, note, ours, right } of cases()) { n++; const state = judge(last, note, last.id, ours); if (!right.includes(state)) wrong.push(`${name}: ${state}, not ${right}`); }
  assert.ok(n > 400, String(n)); assert.deepEqual(wrong, []);
});
test('a text that another command brought back without its mark is not ours', () => {
  const one = add(start(), '점검 완료: 이상 없음'), last = { note: one, ...add(one, '점검 완료: 이상 있음') }, later = add(person(last, NOTE.replace('첫 줄', '첫 줄 입력')), '점검 완료: 이상 없음', 'codex');
  assert.equal(judge(last, { text: later.text, marks: { runs: [[later.text.length, UNKNOWN]], origins: later.marks.origins } }, last.id, '점검 완료: 이상 있음'), 'lost');
});
test('long texts are judged in a moment', () => {
  const long = n => Array.from({ length: n }, (_, i) => `${i}번째 줄에는 회의에서 나온 이야기와 다음에 할 일 ${i * 7919 % 1000} 을 적어 둡니다`).join('\n'), pasted = Array.from({ length: 100 }, (_, i) => `사람이 붙여 넣은 다른 글 ${i} 입니다`).join('\n');
  const one = add(start(), long(3000)), short = { note: one, ...add(one, '빌드 실패\n원인을 찾는 중') }, big = { note: start(), ...add(start(), long(2000)) }, began = performance.now();
  assert.equal(judge(short, person(short, short.text.replace('5번째 줄', '5번째 줄 입력')), short.id, '빌드 실패\n원인을 찾는 중'), 'kept');
  assert.equal(judge(short, person(short, one.text.replace('5번째 줄', '5번째 줄 입력')), short.id, '빌드 실패\n원인을 찾는 중'), 'lost');
  assert.equal(judge(big, person(big, pasted + '\n' + big.text), big.id, long(2000)), 'kept');
  assert.ok(performance.now() - began < 1000, `${Math.round(performance.now() - began)} ms`);
});
