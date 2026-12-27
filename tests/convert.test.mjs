import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { convertJsonVault } from '../desktop/convert-json.mjs';
import { addTags, planConversion } from '../shared/convert.js';
import { openStore, tempFolder } from './helpers.mjs';
let count = 0;
const make = (title, content = '', extra = {}) => ({ id: 'id' + ++count, title, content, folder: '', tags: [], star: false, created: 1.7e12, updated: 1.75e12, deleted: false, ...extra });

test('tags join existing properties', () => {
  assert.equal(addTags('본문', ['가', 'a b', '12']), '---\ntags:\n  - 가\n  - "a b"\n  - "12"\n---\n본문'); assert.equal(addTags('---\na: 1\n---\n본문', ['가']), '---\na: 1\ntags:\n  - 가\n---\n본문');
  assert.equal(addTags('---\ntags: [가, 나]\nb: 2\n---\n본문', ['다', '가']), '---\ntags:\n  - 가\n  - 나\n  - 다\nb: 2\n---\n본문'); assert.equal(addTags('---\ntags:\n  - 가\n---\n', ['가']), '---\ntags:\n  - 가\n---\n'); assert.equal(addTags('x', []), 'x');
});
test('unsafe and repeated titles get usable names and their links follow', () => {
  const plan = planConversion({ folders: ['가/../나', '.숨김'], notes: [make('회의: 1/2', '[[메모]]'), make('메모', '[[회의: 1/2|회의]]'), make('메모', '둘째'), make('..', 'x'), make('', 'y')] });
  assert.deepEqual(plan.files.map(f => f.path), ['회의- 1-2.md', '메모.md', '메모 1.md', '제목 없는 노트.md', '제목 없는 노트 1.md']); assert.equal(plan.files[1].text, '[[회의- 1-2|회의]]'); assert.deepEqual(plan.folders, ['가/제목 없는 노트/나', '숨김']); assert.equal(plan.renamed, 4);
});
test('links are read by the order of the old app and written for the new one', () => {
  const plan = planConversion({ folders: ['a'], notes: [make('회의', 'top'), make('회의', 'in a', { folder: 'a' }), make('글', '[[회의]] [[회의#제목|x]] [[/회의]] [[별명]]', { folder: 'a' }), make('글 둘', '[[회의]] [[a/회의]]'), make('깊은', '---\naliases: [별명]\n---\n', { folder: 'b' }), make('글', '[[깊은]]', { folder: 'q' }), make('깊은', '', { folder: 'q/r' })] }), text = Object.fromEntries(plan.files.map(file => [file.path, file.text]));
  assert.equal(text['a/글.md'], '[[a/회의]] [[a/회의#제목|x]] [[/회의]] [[별명]]'); assert.equal(text['글 둘.md'], '[[회의]] [[a/회의]]'); assert.equal(text['q/글.md'], '[[b/깊은]]'); // The new order would take the one below its own folder.
});
test('a JSON vault becomes a folder and the JSON file is untouched', async t => {
  const dir = tempFolder(t), json = path.join(dir, 'folio-vault.json'), target = path.join(dir, '새 폴더');
  const notes = Array.from({ length: 1500 }, (_, i) => make(`노트 ${i}`, `# 본문 ${i}\r\n[[노트 ${i + 1}]]`, { folder: i % 3 ? '업무/회의' : '', tags: i % 2 ? ['태그'] : [], star: i === 4, deleted: i === 9 }));
  const text = JSON.stringify({ notes, folders: ['업무/회의', '빈 폴더'], revision: 'x' }); fs.writeFileSync(json, '\ufeff' + text);
  assert.deepEqual(convertJsonVault(json, target), { notes: 1499, trash: 1, renamed: 0, cleaned: 0, target }); assert.equal(fs.readFileSync(json, 'utf8'), '\ufeff' + text);
  const { store, note } = await openStore(t, target); assert.equal(store.notes.length, 1500); assert.ok(note('노트 4').star); assert.ok(store.notes.find(n => n.title === '노트 9').deleted); assert.ok(store.folders.includes('빈 폴더'));
  assert.equal(note('노트 6').content, '# 본문 6\n[[노트 7]]'); assert.equal(note('노트 6').updated, 1.75e12); assert.throws(() => convertJsonVault(json, target), /비어 있는/);
});
