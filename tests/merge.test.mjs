import test from 'node:test';
import assert from 'node:assert/strict';
import { changesBetween, distance, merge3 } from '../shared/merge.js';
const apply = (text, changes) => [...changes].reverse().reduce((out, c) => out.slice(0, c.from) + c.insert + out.slice(c.to), text);

test('edits on different lines are combined', () => assert.deepEqual(merge3('가\n나\n다\n라', '가1\n나\n다\n라', '가\n나\n다\n라2'), { text: '가1\n나\n다\n라2', conflict: false }));
test('the same edit on both sides is not a conflict', () => assert.deepEqual(merge3('가\n나', '가1\n나', '가1\n나\n다'), { text: '가1\n나\n다', conflict: false }));
test('edits on the same line are reported and ours stays', () => assert.deepEqual(merge3('가\n나', '가1\n나', '가2\n나'), { text: '가1\n나', conflict: true }));
test('random edits: the change list always rebuilds the new text, and no clean merge drops a line', () => {
  let seed = 7; const random = n => (seed = (seed * 16807) % 2147483647) % n;
  const mutate = (text, tag) => { const list = text.split('\n'); for (let k = 0; k < 1 + random(3); k++) { const at = random(list.length + 1), kind = random(3); if (kind === 0) list.splice(at, 0, `${tag}${random(1e6)}`); else if (kind === 1 && at < list.length) list[at] = `${tag}${random(1e6)}`; else list.splice(at, 1); } return list.join('\n'); };
  for (let i = 0; i < 3000; i++) {
    const base = Array.from({ length: random(8) }, () => ['', '가', '나', `줄${random(9)}`][random(4)]).join('\n');
    const a = mutate(base, 'A'), b = mutate(base, 'B');
    assert.equal(apply(base, changesBetween(base, a)), a); assert.equal(apply(a, changesBetween(a, b)), b);
    const { text, conflict } = merge3(base, a, b), out = text.split('\n');
    for (const line of a.split('\n')) if (line.startsWith('A')) assert.ok(out.includes(line));
    if (!conflict) for (const line of b.split('\n')) if (line.startsWith('B')) assert.ok(out.includes(line));
  }
});
test('distance finds the version somebody started from', () => { const old = '가\n나\n다', saved = '가1\n나\n다'; assert.ok(distance(old, '가\n나\n다\n새') < distance(saved, '가\n나\n다\n새')); assert.ok(distance(saved, '가1\n나\n다\n새') < distance(old, '가1\n나\n다\n새')); });
test('a 100,000 line note merges quickly', () => { const list = Array.from({ length: 100_000 }, (_, i) => i % 3 ? '줄 ' + i : ''); const a = [...list], b = [...list]; a[10] = 'A'; b[99_000] = 'B'; const start = performance.now(); assert.equal(merge3(list.join('\n'), a.join('\n'), b.join('\n')).conflict, false); assert.ok(performance.now() - start < 5000); });
test('한쪽이 속성을 넣고 다른 쪽이 첫 줄을 고쳐도 충돌이 아니다', () => {
  const front = '---\nauthorship: mixed\n---\n';
  assert.deepEqual(merge3('첫 줄\n\n끝\n', front + '첫 줄\n\n끝\n\nAI\n', '첫 줄 더\n\n끝\n'), { text: front + '첫 줄 더\n\n끝\n\nAI\n', conflict: false });
  assert.deepEqual(merge3('첫 줄\n\n끝\n', '첫 줄 더\n\n끝\n', front + '첫 줄\n\n끝\n\nAI\n'), { text: front + '첫 줄 더\n\n끝\n\nAI\n', conflict: false });
  assert.equal(merge3('첫 줄\n', front + '첫 줄 가\n', '첫 줄 나\n').conflict, true); assert.equal(merge3('첫 줄\n', '---\na: 1\n---\n첫 줄\n', '---\na: 2\n---\n첫 줄\n').conflict, true);
});
