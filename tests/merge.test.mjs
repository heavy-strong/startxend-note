import test from 'node:test';
import assert from 'node:assert/strict';
import { changesBetween, distance, merge3 } from '../shared/merge.js';
const apply = (text, changes) => [...changes].reverse().reduce((out, c) => out.slice(0, c.from) + c.insert + out.slice(c.to), text);

test('edits on different lines are combined', () => assert.deepEqual(merge3('가\n나\n다\n라', '가1\n나\n다\n라', '가\n나\n다\n라2'), { text: '가1\n나\n다\n라2', conflict: false }));
test('the same edit on both sides is not a conflict', () => assert.deepEqual(merge3('가\n나', '가1\n나', '가1\n나\n다'), { text: '가1\n나\n다', conflict: false }));
test('edits on the same line are reported and ours stays', () => assert.deepEqual(merge3('가\n나', '가1\n나', '가2\n나'), { text: '가1\n나', conflict: true }));
test('changes at different places of the same lines are combined', () => {
  const both = (base, ours, theirs, text) => { assert.deepEqual(merge3(base, ours, theirs), { text, conflict: false }); assert.equal(merge3(base, theirs, ours).conflict, false); };
  both('가\n나', '가1\n나', '가\n나2', '가1\n나2'); // Lines next to each other
  both('첫 줄\n끝', '첫 줄\n끝 더 쓴 글', '첫 줄\n끝\n\n> [!ai] 제안\n> 글', '첫 줄\n끝 더 쓴 글\n\n> [!ai] 제안\n> 글'); // A block after the line that is being typed
  both('첫 줄\n끝\n', '첫 줄\n끝\n내 줄', '첫 줄\n끝\n\n> 글\n', '첫 줄\n끝\n내 줄\n> 글\n');
  both('끝', '끝\n내 줄', '끝\n\n남의 문단\n\n둘째 문단', '끝\n내 줄\n\n남의 문단\n\n둘째 문단');
  both('오늘 회의는 길다', '오늘 회의는 정말 길다', '오늘 회의는 길다. 다음 주에 또', '오늘 회의는 정말 길다. 다음 주에 또');
  // What the other side already took in is not there twice.
  both('끝', '끝\n내 줄 하나 더', '끝\n내 줄 하나\n\n> 글', '끝\n내 줄 하나 더\n\n> 글'); both('끝', '끝\n내 줄\n셋째', '끝\n남의 줄\n내 줄', '끝\n남의 줄\n내 줄\n셋째');
  assert.equal(merge3('끝', '끝 내', '끝 남').conflict, true); assert.equal(merge3('옛 글', '새 글', '다른 글').conflict, true); assert.equal(merge3('한 줄', '', '한 줄 더').conflict, true);
});
test('random typing on both sides: a clean merge holds every piece once', () => {
  let seed = 11, clean = 0; const random = n => (seed = (seed * 16807) % 2147483647) % n, count = (text, part) => text.split(part).length - 1;
  for (let i = 0; i < 20000; i++) {
    const base = Array.from({ length: 1 + random(4) }, (_, n) => ['', `줄 ${n} 글`][random(3) ? 1 : 0]).join('\n'), pieces = { A: [], B: [] };
    const write = tag => { let text = base; for (let k = 0; k < 1 + random(3); k++) { const piece = `${tag}${i}x${k};`, at = random(3) ? random(text.length + 1) : text.length; if (/[AB]\d*(x\d?)?$/.test(text.slice(0, at))) continue; pieces[tag].push(piece); text = text.slice(0, at) + ['', '\n', '\n\n'][random(3)] + piece + ['', '\n'][random(2)] + text.slice(at); } return text; };
    const a = write('A'), b = write('B'), { text, conflict } = merge3(base, a, b); for (const piece of pieces.A) assert.equal(count(text, piece), 1, JSON.stringify([base, a, b, text]));
    if (!conflict) { clean++; for (const piece of pieces.B) assert.equal(count(text, piece), 1, JSON.stringify([base, a, b, text])); }
  }
  assert.ok(clean > 14000, String(clean));
});
test('random edits: the change list always rebuilds the new text, and no clean merge drops a line', () => {
  let seed = 7; const random = n => (seed = (seed * 16807) % 2147483647) % n;
  const mutate = (text, tag) => { const list = text.split('\n'); for (let k = 0; k < 1 + random(3); k++) { const at = random(list.length + 1), kind = random(3); if (kind === 0) list.splice(at, 0, `${tag}${random(1e6)}`); else if (kind === 1 && at < list.length) list[at] = `${tag}${random(1e6)}`; else list.splice(at, 1); } return list.join('\n'); };
  for (let i = 0; i < 30000; i++) {
    const base = Array.from({ length: random(8) }, () => ['', '가', '나', `줄${random(9)}`][random(4)]).join('\n');
    const a = mutate(base, 'A'), b = mutate(base, 'B');
    assert.equal(apply(base, changesBetween(base, a)), a); assert.equal(apply(a, changesBetween(a, b)), b);
    const { text, conflict } = merge3(base, a, b), out = text.split('\n');
    for (const line of a.split('\n')) if (line.startsWith('A')) assert.ok(out.includes(line), JSON.stringify([base, a, b, text]));
    if (!conflict) for (const line of b.split('\n')) if (line.startsWith('B')) assert.ok(out.includes(line), JSON.stringify([base, a, b, text]));
  }
});
test('distance finds the version somebody started from', () => { const old = '가\n나\n다', saved = '가1\n나\n다'; assert.ok(distance(old, '가\n나\n다\n새') < distance(saved, '가\n나\n다\n새')); assert.ok(distance(saved, '가1\n나\n다\n새') < distance(old, '가1\n나\n다\n새')); });
test('a 100,000 line note merges quickly', () => { const list = Array.from({ length: 100_000 }, (_, i) => i % 3 ? '줄 ' + i : ''); const a = [...list], b = [...list]; a[10] = 'A'; b[99_000] = 'B'; const start = performance.now(); assert.equal(merge3(list.join('\n'), a.join('\n'), b.join('\n')).conflict, false); assert.ok(performance.now() - start < 5000); });
test('properties are merged apart from the text', () => {
  const front = '---\nauthorship: mixed\n---\n', both = (base, ours, theirs, text) => { for (const [a, b] of [[ours, theirs], [theirs, ours]]) assert.deepEqual(merge3(base, a, b), { text, conflict: false }); };
  both('첫 줄\n\n끝\n', front + '첫 줄\n\n끝\n\nAI\n', '첫 줄 더\n\n끝\n', front + '첫 줄 더\n\n끝\n\nAI\n');
  assert.equal(merge3('첫 줄\n', front + '첫 줄 가\n', '첫 줄 나\n').conflict, true);
  // Both made properties: one block, or a conflict. Never two blocks and never the same name twice.
  assert.equal(merge3('첫 줄\n', '---\ntags: 가\n---\n첫 줄\n', front + '첫 줄\n').text, '---\ntags: 가\nauthorship: mixed\n---\n첫 줄\n');
  assert.deepEqual(merge3('첫 줄\n', '---\na: 1\n---\n첫 줄\n', '---\na: 2\n---\n첫 줄 더\n'), { text: '---\na: 1\n---\n첫 줄 더\n', conflict: true });
  assert.deepEqual(merge3('---\na: 1\n---\n글', '---\na: 1\nb: 1\n---\n글', '---\na: 1\nb: 2\n---\n글'), { text: '---\na: 1\nb: 1\n---\n글', conflict: true });
  // No line break after the properties, and text put in below them.
  both('---\na: 1\n---', '---\na: 1\nb: 2\n---', '---\na: 1\n---\n글', '---\na: 1\nb: 2\n---\n글'); both('---\na: 1\n---\n', '---\na: 1\n---', '---\na: 1\n---\n글', '---\na: 1\n---\n글');
});
test('two changes of one word, number, date, time or link are a conflict: their sum is something nobody wrote', () => {
  const clash = (base, ours, theirs) => { for (const [a, b] of [[ours, theirs], [theirs, ours]]) assert.deepEqual(merge3(base, a, b), { text: a, conflict: true }, JSON.stringify([base, a, b])); };
  clash('날짜: 2026-12-25 회의', '날짜: 2026-12-26 회의', '날짜: 2026-11-25 회의'); clash('날짜: 2026. 12. 25. 회의', '날짜: 2026. 12. 26. 회의', '날짜: 2026. 11. 25. 회의'); clash('12월 25일 회의', '12월 26일 회의', '11월 25일 회의'); clash('시간 10:30', '시간 10:45', '시간 11:30');
  clash('금액 12000원', '금액 13000원', '금액 12500원'); clash('금액 1,200,000원', '금액 1,300,000원', '금액 1,200,500원'); clash('the cat sat', 'the cut sat', 'the bat sat'); clash('the cat sat', 'the cats sat', 'the bat sat'); clash('cat sat', 'cats sat', 'cat-sat');
  clash('앞 [[긴 노트 이름]] 뒤', '앞 [[긴 새 노트 이름]] 뒤', '앞 [[긴 노트 제목]] 뒤'); clash('[긴 글](https://a.kr/x) 뒤', '[긴 새 글](https://a.kr/x) 뒤', '[긴 글](https://a.kr/y) 뒤');
  const both = (base, ours, theirs, text) => { for (const [a, b] of [[ours, theirs], [theirs, ours]]) assert.deepEqual(merge3(base, a, b), { text, conflict: false }); };
  both('2026-12-25 회의', '2026-12-26 회의', '2026-12-25 회의함', '2026-12-26 회의함'); both('| 1 | 2 |', '| 100 | 2 |', '| 1 | 200 |', '| 100 | 200 |'); both('|1|2|', '|10|2|', '|1|20|', '|10|20|');
  both('첫 줄\n끝', '첫 줄\n끝말', '첫 줄\n끝\n\n글', '첫 줄\n끝말\n\n글');
});
test('properties are merged by name, in any order', () => {
  const both = (base, ours, theirs, one, two = one) => { assert.deepEqual(merge3(base, ours, theirs), { text: one, conflict: false }); assert.deepEqual(merge3(base, theirs, ours), { text: two, conflict: false }); }, front = text => `---\n${text}---\n글\n`, tags = 'tags:\n  - 하나\n';
  both(front(tags), front(tags + '  - 둘\n'), front(tags + 'ai_updated: 2026-12-25\n'), front(tags + '  - 둘\nai_updated: 2026-12-25\n'));
  both(front('a: 1\n' + tags + 'z: 1\n'), front('a: 2\n' + tags + '  - 둘\n'), front('n: 1\na: 1\n' + tags + 'm:\n  k: v\nz: 1\n'), front('n: 1\na: 2\n' + tags + '  - 둘\nm:\n  k: v\n'));
  assert.equal(merge3(front(tags), front(tags + '  - 둘\n'), front(tags + '  - 셋\n')).text, front(tags + '  - 둘\n  - 셋\n'));
  for (const [ours, theirs] of [['a: 2\n', 'a: 3\n'], ['b: 1\n', 'a: 2\nb: 1\n']]) assert.equal(merge3(front('a: 1\nb: 1\n'), front(ours), front(theirs)).conflict, true);
  assert.deepEqual(merge3(front('{a: 1}\n'), front('{a: 2}\n'), front('{a: 1, b: 1}\n')).conflict, true); both(front('a: 1\n'), front('a: 1\n').replace('글', '글 더'), front(''), front('').replace('글', '글 더'));
});
test('a note of 1,000 lines in which both sides changed neighbouring lines everywhere merges quickly', () => {
  const list = Array.from({ length: 1000 }, (_, i) => `- 줄 ${i} 낱말 몇 개가 있는 보통 길이의 글입니다`), ours = list.map((line, i) => i % 3 ? line + ' 가' : line), theirs = list.map((line, i) => (i + 1) % 3 ? line.replace('- ', '- [ ] ') : line);
  const start = performance.now(), { text, conflict } = merge3(list.join('\n'), ours.join('\n'), theirs.join('\n')), took = performance.now() - start;
  assert.equal(conflict, false); assert.equal(text, list.map((line, i) => ((i + 1) % 3 ? line.replace('- ', '- [ ] ') : line) + (i % 3 ? ' 가' : '')).join('\n')); assert.ok(took < 1500, `${took.toFixed(0)} ms`);
});
