import test from 'node:test';
import assert from 'node:assert/strict';
import { backlinks, followNote, linksOf, resolve } from '../links.js';
import { buildIndex, dailyTemplate, expandTemplate, folderTree, frontmatter, hasTag, info, search, snippet } from '../notes.js';
let count = 0;
const note = (title, content = '', extra = {}) => ({ id: 'n' + ++count, title, content, folder: '', tags: [], star: false, created: 1, updated: count, deleted: false, ...extra });
const apply = changes => changes.forEach(({ note: n, content }) => { n.content = content; });

test('properties: scalars, inline lists and block lists', () => {
  assert.deepEqual(frontmatter('---\n제목: "값: 둘"\ntags: [가, "나"]\naliases:\n  - 별명\n  - 둘째\n빈칸:\n---\n본문').props, [['제목', '값: 둘'], ['tags', ['가', '나']], ['aliases', ['별명', '둘째']], ['빈칸', '']]);
  assert.equal(frontmatter('본문\n---\na: b\n---').length, 0); assert.equal(frontmatter('---\n---\n본문').lines, 2);
});
test('tags come from the field, properties and text, but not from code', () => {
  const n = note('a', '---\ntags: [속성]\n---\n본문 #프로젝트/하위 #12 `#코드`\n```\n#펜스\n```\nhttps://a.b/#앵커', { tags: ['직접'] });
  assert.deepEqual(info(n).tags, ['직접', '속성', '프로젝트/하위']); assert.ok(hasTag(n, '프로젝트')); assert.ok(!hasTag(n, '프로'));
});
test('links ignore code, letter case, spacing and NFC/NFD differences', () => {
  const target = note('회의록 A'.normalize('NFD')), from = note('b', '[[회의록 a]] `[[코드]]`\n~~~\n[[펜스]]\n~~~'), index = buildIndex([target, from]);
  assert.deepEqual(linksOf(from).map(l => l.address), ['회의록 a']);
  assert.equal(resolve(index, '회의록 a', from).note, target); assert.deepEqual(backlinks(index, [target, from], target), [from]);
});
test('links with headings, paths, aliases and .md', () => {
  const a = note('회의', '', { folder: '업무/2026' }), b = note('회의', '', { folder: '개인' }), c = note('C# 메모'), d = note('긴 제목', '---\naliases: [별명]\n---\n');
  const index = buildIndex([a, b, c, d]);
  assert.equal(resolve(index, '업무/2026/회의#결정').note, a); assert.equal(resolve(index, '업무/2026/회의#결정').heading, '결정');
  assert.equal(resolve(index, '회의', note('x', '', { folder: '업무/2026' })).note, a); assert.equal(resolve(index, '회의').note, b);
  assert.equal(resolve(index, 'C# 메모').note, c); assert.equal(resolve(index, '별명').note, d); assert.equal(resolve(index, '긴 제목.md').note, d);
  assert.equal(resolve(index, '#제목', a).note, a); assert.equal(resolve(index, '없는 곳/회의').note, null);
});
test('rename updates every link form and nothing else', () => {
  const target = note('새 이름', '[[옛 이름]] 자기 링크', { folder: '업무' });
  const from = note('from', '[[옛 이름]] [[옛 이름|별칭]] [[옛 이름#제목|x]] ![[옛 이름]] [[업무/옛 이름]] [[옛 이름 둘]] `[[옛 이름]]`');
  const changes = followNote([target, from], target, { title: '옛 이름' }).changed; assert.equal(changes.length, 2); apply(changes);
  assert.equal(from.content, '[[새 이름]] [[새 이름|별칭]] [[새 이름#제목|x]] ![[새 이름]] [[업무/새 이름]] [[옛 이름 둘]] `[[옛 이름]]`');
  assert.equal(target.content, '[[새 이름]] 자기 링크');
});
test('rename leaves links to another note with the same old title and links by alias', () => {
  const mine = note('새', '', { folder: 'A' }), other = note('옛', '---\naliases: [별명]\n---', { folder: 'B' }), from = note('f', '[[옛]] [[별명]]', { folder: 'B' });
  assert.deepEqual(followNote([mine, other, from], mine, { title: '옛' }).changed, []);
  other.title = '바뀜'; assert.deepEqual(followNote([mine, other, from], other, { title: '옛' }).changed.map(c => c.content), ['[[바뀜]] [[별명]]']);
});
test('search ranks titles first and needs every word', () => {
  const body = note('기타', '주간 회의 배포 내용'), exact = note('배포'), prefix = note('배포 절차'), other = note('회의', '점심');
  const all = [body, exact, prefix, other];
  assert.deepEqual(search(all, '배포').map(r => r.note), [exact, prefix, body]); assert.deepEqual(search(all, '회의 배포').map(r => r.note), [body]);
  assert.match(snippet(body, search(all, '회의 배포')[0].at), /회의 배포/); assert.equal(search(all, '').length, 4); assert.equal(search(all, '배포'.normalize('NFD'))[0].note, exact);
  body.tags = ['업무']; assert.deepEqual(search(all, '#업무').map(r => r.note), [body]); assert.deepEqual(search(all, '(*[').map(r => r.note), []);
});
test('folder tree adds parents and counts subfolders', () => {
  assert.deepEqual(folderTree({ folders: ['빈 폴더'] }, [note('a', '', { folder: '가/나' }), note('b', '', { folder: '가' })]).map(f => [f.path, f.depth, f.count]), [['가', 0, 2], ['가/나', 1, 1], ['빈 폴더', 0, 0]]);
});
test('templates fill in title, date and time', () => {
  const date = new Date(2026, 0, 5, 9, 7);
  assert.equal(expandTemplate('{{title}} {{date}} {{date:YY.MM.DD}} {{time}} {{other}}', '노트', date), '노트 2026-01-05 26.01.05 09:07 {{other}}');
  const daily = note('일일 노트', '', { folder: 'Templates' }); assert.equal(dailyTemplate([note('일일 노트'), daily]), daily);
});
test('5,000 Korean notes stay responsive', () => {
  const body = '회의 배포 설계 검토 산책 독서 '.repeat(70);
  const notes = Array.from({ length: 5000 }, (_, i) => note('합성 노트 ' + i, `# 제목\n[[합성 노트 ${(i * 7) % 5000}]] #태그${i % 50}\n${body}`, { folder: '폴더/' + i % 40 }));
  const time = work => { const start = performance.now(); work(); return performance.now() - start; };
  notes.forEach(info); // The first parse happens once per launch.
  const index = buildIndex(notes); notes[1].title = '바뀐 제목';
  assert.equal(followNote(notes, notes[1], { title: '합성 노트 1' }).changed.length, 1);
  assert.ok(time(() => search(notes, '설계 검토')) < 1000); assert.ok(time(() => backlinks(index, notes, notes[7])) < 1000);
});
test('long runs of brackets do not freeze parsing', () => { const start = performance.now(); info(note('x', '['.repeat(100000) + '\n' + '`'.repeat(50000) + '\n' + '``a'.repeat(5000))); assert.ok(performance.now() - start < 2000); });
