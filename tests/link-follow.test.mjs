// How links are written after a rename or a move. What Obsidian reads was checked with version 1.16.2.
import assert from 'node:assert/strict';
import test from 'node:test';
import { follow } from '../authorship/core.js';
import { fileIndex, followNote, leadsTo, linksOf } from '../links.js';
import { buildIndex } from '../notes.js';

const split = path => { const at = path.lastIndexOf('/'); return { title: path.slice(at + 1), folder: at < 0 ? '' : path.slice(0, at) }; };
const note = (path, content = '') => ({ id: path, path: path + '.md', ...split(path), content, tags: [] });
/** Renames or moves one note among `texts`: `[{ path: new text }, paths of notes with a link that could not be changed]`. */
function move(texts, from, to, files = null) {
  const notes = Object.entries(texts).map(([path, content]) => note(path, content)), one = notes.find(item => item.id === from), old = { title: one.title, folder: one.folder }; Object.assign(one, split(to));
  const { changed, left } = followNote(notes, one, old, { files: files && fileIndex(files) }); return [Object.fromEntries(changed.map(item => [item.note.id, item.content])), left.map(item => item.id)];
}
/** One note with links to `옛`, which gets the name `to`. */
const after = (content, to, from = '옛') => { const [texts, left] = move({ [from]: '', '글': content }, from, to); return left.length ? [texts['글'] ?? content, left.length] : texts['글'] ?? content; };

test('links to other files lead to the same file after a move', () => {
  const files = ['a/자료.csv', 'b/자료.csv', 'a/그림 하나.png'.normalize('NFD'), 'a/속/문서.pdf', '표지.png', 'a/판.canvas', 'x/하나뿐.pdf'], moved = (content, list = files, to = 'c/글', from = 'a/글', others = {}) => { const [texts, left] = move({ [from]: content, ...others }, from, to, list); return [texts[from] ?? content, left.length]; };
  for (const [before, now] of [
    ['[원장](자료.csv)', '[원장](../a/자료.csv)'], ['[원장](./자료.csv "설명")', '[원장](../a/자료.csv "설명")'], ['[b](../b/자료.csv)', '[b](../b/자료.csv)'], ['[[자료.csv]] ![[자료.csv|300]]', '[[a/자료.csv]] ![[a/자료.csv|300]]'],
    ['![그림](그림%20하나.png)', '![그림](../a/그림%20하나.png)'], ['![그림](<그림 하나.png>)', '![그림](<../a/그림 하나.png>)'], ['![](%EA%B7%B8%EB%A6%BC%20%ED%95%98%EB%82%98.png)', '![](../a/%EA%B7%B8%EB%A6%BC%20%ED%95%98%EB%82%98.png)'],
    ['![[문서.pdf#page=2]] [둘](속/문서.pdf#page=2)', '![[문서.pdf#page=2]] [둘](../a/속/문서.pdf#page=2)'], ['---\n표지: "[[자료.csv]]"\n그림: \'[ㄱ](./판.canvas)\'\n---\n', '---\n표지: "[[a/자료.csv]]"\n그림: \'[ㄱ](../a/판.canvas)\'\n---\n'],
    ['[[/표지.png]] [[하나뿐.pdf]] ![](/표지.png)', '[[/표지.png]] [[하나뿐.pdf]] ![](/표지.png)'], ['[없음](없음.csv) [[없음.png]] `[a](자료.csv)` [웹](https://a.b/자료.csv)', '[없음](없음.csv) [[없음.png]] `[a](자료.csv)` [웹](https://a.b/자료.csv)'],
  ]) assert.deepEqual(moved(before), [now, 0], before);
  assert.deepEqual(moved('[원장](자료.csv)', null), ['[원장](자료.csv)', 0]); // Without a list the links stay.
  assert.deepEqual(moved('[원장](자료.csv)', files, 'a/새 글'), ['[원장](자료.csv)', 0]); // A new name moves no file.
  assert.deepEqual(moved('[원장](자료.csv) [[자료.csv]]', ['C# 표/자료.csv', 'b/자료.csv'], 'c/글', 'C# 표/글'), ['[원장](자료.csv) [[자료.csv]]', 2]);
  assert.deepEqual(moved('[[점.png]] [[LICENSE]]', ['a/점.png', 'b/점.png', 'LICENSE'], 'c/글', 'a/글', { 'a/점.png': '', 'a/LICENSE': '' }), ['[[a/점.png]] [[LICENSE]]', 0]);
});
test('300 moves: links to notes and to files both keep where they led', () => {
  let s = 5; const r = n => (s = s * 16807 % 2147483647) % n, one = list => list[r(list.length)], folders = ['', 'a', 'a/b', 'q1', 'q2/r', '한글 폴더', 'R&D', 'C# 폴더', '하나, 둘'], names = ['자료.csv', '그림 (1).png', 'a&copy;b.pdf', "it's.png", '판.canvas', '100%.pdf', '한글.PNG'], join = (folder, name) => (folder && folder + '/') + name, code = path => path.replace(/[\s%#()]/g, sign => '%' + sign.charCodeAt(0).toString(16)).replace('&copy', '\\&copy');
  const files = [...new Set(Array.from({ length: 40 }, () => join(one(folders), one(names))))], others = fileIndex(files), notes = Array.from({ length: 24 }, (_, i) => note(join(one(folders), '글 ' + i))), up = item => '../'.repeat(item.folder.split('/').filter(Boolean).length);
  for (const item of notes) item.content = Array.from({ length: 12 }, () => { const file = one(files), name = split(file).title; return one([() => `[[${name}]]`, () => `![[${file}|200]]`, () => `![x](${code(up(item) + file)})`, () => `[x](${code(name)}#page=2)`, () => `[x](${encodeURIComponent(name).replace(/%26/g, '\\&').replace(/%3B/g, ';')})`, () => `[[${one(notes).title}]]`])(); }).join('\n');
  const where = () => { const index = buildIndex(notes); return notes.map(item => linksOf(item).map(link => leadsTo(others, link, item, true).note ?? leadsTo(index, link, item).note)); }; let before = where(), written = 0, missed = 0;
  for (let step = 0; step < 300; step++) {
    const item = one(notes), old = { folder: item.folder }; item.folder = one(folders); const { changed, left } = followNote(notes, item, old, { files: others }); for (const change of changed) { change.note.content = change.content; written++; } missed += left.length;
    const now = where(); let lost = 0; before.forEach((links, i) => links.forEach((goal, j) => { if (goal && now[i][j] !== goal) { lost++; assert.ok(goal.folder.includes('#'), `${step}: ${linksOf(notes[i])[j].address} to ${goal.folder}/${goal.title}`); } })); assert.ok(lost <= left.length, `${step}: ${lost} lost, ${left.length} told`); before = now;
  }
  assert.ok(written > 100 && missed > 0, `${written} ${missed}`);
});
test('addresses are written so that Obsidian reads them, too', () => {
  for (const sign of '&=+,;@$') { assert.equal(after('[g](%EC%98%9B.md)', `새${sign}끝`), `[g](%EC%83%88${sign}%EB%81%9D.md)`); assert.equal(after('[g](%EC%98%9B.md)', `가${sign}나/새`), `[g](%EA%B0%80${sign}%EB%82%98/%EC%83%88.md)`); }
  assert.equal(after('[g](%EC%98%9B.md)', "새!'~(1)%"), "[g](%EC%83%88!'~%281%29%25.md)");
  // `&copy;` alone would be read as ©.
  assert.equal(after('[g](옛.md) [g](<옛.md>) [[옛]]', 'A&copy;7'), '[g](A\\&copy;7.md) [g](<A\\&copy;7.md>) [[A&copy;7]]'); assert.deepEqual(linksOf({ content: '[g](A\\&copy;7.md)' }).map(link => link.address), ['A&copy;7.md']); assert.equal(after('[g](옛.md)', 'Q&A'), '[g](Q&A.md)');
  assert.equal(after('[[옛]] [g](옛.md)', '[가] ^나'), '[[[가] ^나]] [g](%5B가%5D%20^나.md)'); assert.equal(after('[[옛]]', '가]'), '[[가].md]]');
});
test('a name with a sign of emphasis stands only where the link can still be read', () => {
  assert.equal(after('*앞* [[옛]] _[g](옛.md)_', '가_나'), '*앞* [[가_나]] _[g](가%5F나.md)_');
  assert.deepEqual(after('_앞 [[옛]]_ _[g](옛.md)_\n\n[[옛]]', '가_나'), ['_앞 [[옛]]_ _[g](가%5F나.md)_\n\n[[가_나]]', 1]);
  assert.deepEqual(after('~~[[옛]] [g](옛.md)~~ [[옛]]', 'a~~b'), ['~~[[옛]] [g](a%7E%7Eb.md)~~ [[a~~b]]', 1]);
  assert.deepEqual(after('==[g](옛.md)==\n* [[옛]]\n* **굵게** [[옛]]', 'a==b'), ['==[g](옛.md)==\n* [[a==b]]\n* **굵게** [[a==b]]', 1]);
  assert.equal(after('_[[옛]] [[a_b]]_', 'my_note'), '_[[my_note]] [[a_b]]_');
  assert.equal(after('_[[가_나]]_', '다_라', '가_나'), '_[[다_라]]_'); // It was like that before.
});
test('an address never gets a # in its path', () => {
  assert.deepEqual(move({ '가/노트': '', '글': '[[가/노트]] [[가/노트#제목|x]] [g](가/노트.md#제목)' }, '가/노트', 'C# 폴더/노트'), [{ '글': '[[노트]] [[노트#제목|x]] [g](노트.md#제목)' }, []]); // The name alone is enough.
  assert.deepEqual(move({ '가/노트': '', '글': '[[가/노트]]' }, '가/노트', 'C#/속/노트'), [{ '글': '[[노트]]' }, []]);
  assert.deepEqual(move({ '가/속/노트': '', 'b/노트': '', '글': '[[가/속/노트]]' }, '가/속/노트', 'C#/속/노트'), [{ '글': '[[속/노트]]' }, []]);
  assert.deepEqual(move({ 'C# 폴더/노트': '', '글': '[[노트]] [g](노트.md)', '메모': '' }, '메모', '노트'), [{}, ['글', '글']]); // Nothing can say which one.
  assert.deepEqual(move({ '메모': '', '글': '[[메모]] [g](메모.md) [g](%EB%A9%94%EB%AA%A8.md)' }, '메모', 'C# 메모'), [{}, ['글', '글', '글']]);
});
test('a quote in a name is written twice in a property with single quotes', () => {
  assert.equal(after('---\na: \'[[옛]]\'\nb: [\'[g](옛.md)\', "[[옛]]"]\n---\n[[옛]]', "아이's"), '---\na: \'[[아이\'\'s]]\'\nb: [\'[g](아이\'\'s.md)\', "[[아이\'s]]"]\n---\n[[아이\'s]]');
  const text = "---\na: '[[아이''s#ㄱ|x]]'\n---\n"; assert.deepEqual(linksOf({ content: text }).map(link => link.address), ["아이's#ㄱ"]); assert.equal(after(text, '새', "아이's"), "---\na: '[[새#ㄱ|x]]'\n---\n");
});
test('a shown name in a table never makes a new cell', () => {
  const shown = text => move({ 'a/노트': '---\naliases: 별명\n---\n', '글': text, '메모': '' }, '메모', '별명')[0]['글'], cell = '[[노트\\|별명]]';
  assert.equal(shown('[[별명]] | b\n--- | ---\nx | [[별명]]\n[[별명]] | y\n\n[[별명]] 글'), `${cell} | b\n--- | ---\nx | ${cell}\n${cell} | y\n\n[[노트|별명]] 글`);
  assert.equal(shown('글\n\n| a |\n| - |\n[[별명]]'), `글\n\n| a |\n| - |\n${cell}`); assert.equal(shown('- [[별명]]\n\n---\n\n[[별명]]'), '- [[노트|별명]]\n\n---\n\n[[노트|별명]]');
});
test('a new address is mine only if all of the old one was', () => {
  const marks = (runs, content, texts, from, to) => { const notes = Object.entries({ ...texts, '글': content }).map(([path, text]) => note(path, text)), one = notes.find(item => item.id === from), old = split(from); Object.assign(one, split(to)); const { changed: [change] } = followNote(notes, one, old); return [change.content, follow({ runs, origins: {} }, content, change.content, { inherit: true, changes: change.changes }).runs]; }, name = runs => marks(runs, '[[옛 이름]]', { '옛 이름': '' }, '옛 이름', '새')[1];
  assert.deepEqual(name([[8, 'm']]), [[5, 'm']]); assert.deepEqual(name([[3, 'm'], [5, 'a:1']]), [[2, 'm'], [3, 'a:1']]); assert.deepEqual(name([[4, 'm'], [1, 'u'], [3, 'm']]), [[2, 'm'], [1, 'u'], [2, 'm']]); assert.deepEqual(name([[3, 'q:2'], [1, 'a:1'], [4, 'm']]), [[2, 'q:2'], [1, 'a:1'], [2, 'm']]);
  // The name that is added so that a link by alias looks the same comes from that alias.
  assert.deepEqual(marks([[2, 'm'], [1, 'a:1'], [3, 'm']], '[[별명]]', { 'a/노트': '---\naliases: 별명\n---\n', '메모': '' }, '메모', '별명'), ['[[노트|별명]]', [[2, 'm'], [5, 'a:1'], [2, 'm']]]);
});
