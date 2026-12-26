// Renames and moves with real files: the links in other notes are right at the end, however quickly one follows the other.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { history, undo } from '@codemirror/commands';
import { EditorState } from '@codemirror/state';
import { authorship, marks } from '../authorship/extension.js';
import { fromOutside } from '../editor.js';
import { quickHash } from '../shared/growth.js';
import { allText, files, openStore, sleep, tempFolder } from './helpers.mjs';

let clock = 1.7e9;
/** Each file has a time of its own, also on a disk that gives one time to all files of some milliseconds. */
const put = (root, name, text) => { const file = path.join(root, name); fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, text); fs.utimesSync(file, ++clock, clock); };
const get = (root, name) => fs.readFileSync(path.join(root, name), 'utf8');
/** Text below the properties that Folio may add. */
const body = text => text.replace(/^---\n[\s\S]*?\n---\n/, '');
const folder = (t, texts) => { const root = tempFolder(t); for (const [name, text] of Object.entries(texts)) put(root, name, text); return root; };
const many = (count, text) => Object.fromEntries(Array.from({ length: count }, (_, i) => [`묶음/${i}.md`, `${text}\n본문 ${i}\n`]));
const slow = (opened, ms) => { for (const name of ['save', 'move', 'saveRecord']) { const work = opened.bridge[name]; opened.bridge[name] = async (...args) => { await sleep(ms); return work(...args); }; } return opened; };
/** What stands in all linking notes, each text once. */
const told = root => [...new Set(files(root).filter(name => name.startsWith('묶음/')).map(name => body(get(root, name)).replace(/본문 \d+/, '본문')))];

for (const [count, ms] of [[1, 0], [1, 10], [100, 0], [100, 2], [500, 0]]) test(`the same new title twice, and a name that another note has: ${count} notes, ${ms} ms`, async t => {
  const root = folder(t, { '메모.md': 'm', 'a/회의.md': 'x', ...many(count, '[[메모]] [[회의]] [m](../메모.md)') }), { store, note } = slow(await openStore(t, root), ms), one = note('메모');
  const results = await Promise.all([store.move(one, { title: '회의' }), store.move(one, { title: '회의' }), store.move(one, { title: '회의' })]); await store.flush();
  assert.deepEqual(results.map(result => [result.changed, result.left.length]), [[count, 0], [0, 0], [0, 0]]); assert.deepEqual(told(root), ['[[회의]] [[a/회의]] [m](../회의.md)\n본문\n']);
});
for (const [count, ms] of [[1, 0], [1, 10], [100, 0], [100, 2], [500, 0]]) test(`titles and folders one after the other: ${count} notes, ${ms} ms`, async t => {
  const root = folder(t, { 'a/메모.md': 'm [x](../x.md) ![](그림.png)', 'x.md': '', 'b/그림.png': 'b', 'a/그림.png': 'a', 'c/x2.md': '', ...many(count, '[[a/메모]] [[메모]] [m](../a/메모.md)') }), { store, note } = slow(await openStore(t, root), ms), one = note('메모');
  const steps = [{ title: '하나' }, { folder: 'b' }, { title: '둘' }, { folder: 'c' }, { folder: '' }, { title: '셋' }, { folder: 'b' }, { title: '넷' }]; let all = []; for (const [i, step] of steps.entries()) { all.push(store.move(one, step)); if (i % 3 === 1) await sleep(ms * 3); } await Promise.all(all); await store.flush();
  assert.deepEqual(told(root), ['[[넷]] [[넷]] [m](../b/넷.md)\n본문\n']); assert.equal(body(get(root, 'b/넷.md')), 'm [x](../x.md) ![](../a/그림.png)'); assert.deepEqual(files(root).filter(name => !name.startsWith('묶음')).sort(), ['b/넷.md', 'c/x2.md', 'x.md']); assert.ok(!fs.existsSync(path.join(root, '.folio/links.json')));
});
test('text that is typed while a rename is on its way stays, and its links follow', async t => {
  const root = folder(t, { '메모.md': 'm', '글.md': '[[메모]]\n' }), opened = await openStore(t, root), { store, note, bridge } = opened, { move } = bridge; bridge.move = (...args) => { store.edit(note('글'), '[[메모]]\n내 글 [[메모]]\n'); return move(...args); }; await store.move(note('메모'), { title: '새 이름' }); await store.flush(); assert.equal(body(get(root, '글.md')), '[[새 이름]]\n내 글 [[새 이름]]\n');
});
test('a rename that is refused changes no link', async t => {
  const root = folder(t, { '메모.md': 'm', '있음.md': '', '글.md': '[[메모]]' }), { store, note } = await openStore(t, root); await assert.rejects(store.move(note('메모'), { title: '있음' }), /이미 있습니다/); await assert.rejects(store.move(note('메모'), { title: 'a/b' })); await store.flush();
  assert.equal(get(root, '글.md'), '[[메모]]'); assert.ok(!fs.existsSync(path.join(root, '.folio/links.json'))); assert.equal((await store.move(note('메모'), { title: '새것' })).changed, 1);
});
test('links that cannot be written are left and counted', async t => {
  const root = folder(t, { '메모.md': 'm', '글.md': '[[메모]] [m](메모.md)', '나.md': '[[메모]]' }), { store, note } = await openStore(t, root), { changed, left } = await store.move(note('메모'), { title: 'C# 메모' }); assert.equal(changed, 0); assert.deepEqual(left.map(item => item.title).sort(), ['글', '글', '나']); await store.flush(); assert.equal(get(root, '글.md'), '[[메모]] [m](메모.md)');
});
test('the list of other files is read only for a move of a note that has links to them', async t => {
  const root = folder(t, { 'a/자료.csv': 'a', 'b/자료.csv': 'b', '.숨김/자료.csv': 'h', 'a/.자료.csv': 'h', 'a/글.md': '[원장](자료.csv) [[자료.csv]]', 'a/둘.md': '[[글]]', 'c/셋.md': '' }), { store, note, bridge, vault } = await openStore(t, root); let asked = 0; const { others } = bridge; bridge.others = () => { asked++; return others(); };
  assert.deepEqual(await vault.others(), { files: ['a/자료.csv', 'b/자료.csv'], skipped: false }); await store.move(note('글'), { title: '새 글' }); await store.move(note('둘'), { folder: 'c' }); store.edit(note('새 글'), get(root, 'a/새 글.md') + ' 더'); await store.flush(); assert.equal(asked, 0);
  assert.deepEqual(await store.move(note('새 글'), { folder: 'c' }), { changed: 1, left: [], unread: false }); await store.flush(); assert.equal(asked, 1); assert.equal(body(get(root, 'c/새 글.md')), '[원장](../a/자료.csv) [[a/자료.csv]] 더');
  bridge.others = async () => { throw new Error('EIO'); }; assert.deepEqual(await store.move(note('새 글'), { folder: '' }), { changed: 0, left: [], unread: true }); await store.flush(); assert.equal(body(get(root, '새 글.md')), '[원장](../a/자료.csv) [[a/자료.csv]] 더');
  delete bridge.others; assert.deepEqual(await store.move(note('새 글'), { folder: 'b' }), { changed: 0, left: [], unread: false }); // As in the browser.
});
/** Stops the first app without any of the work that belongs to closing. */
async function stopped(opened) { for (const name of ['save', 'saveRecord', 'saveGrowth', 'linked']) opened.bridge[name] = () => new Promise(() => {}); opened.store.stopTimers(); await opened.vault.close(); }
test('an app that is stopped during a rename finishes the links at the next start, without copies and without a journal', async t => {
  for (const after of [0, 1, 40]) {
    const root = folder(t, { '메모.md': 'm', 'a/회의.md': '', ...many(60, '[[메모]] [[회의]]') }), first = await openStore(t, root), { save } = first.bridge; let saved = 0; first.bridge.save = (...args) => ++saved > after ? new Promise(() => {}) : save(...args);
    await first.store.move(first.note('메모'), { title: '회의' }); await sleep(after ? 300 : 20); await stopped(first); assert.equal(told(root).length, after ? 2 : 1); put(root, '묶음/59.md', '[[메모]] [[회의]] 밖에서 바꿈\n본문 59\n');
    const { store } = await openStore(t, root); await store.flush(); assert.deepEqual(told(root).sort(), ['[[메모]] [[회의]] 밖에서 바꿈\n본문\n', '[[회의]] [[a/회의]]\n본문\n'].sort(), String(after)); // Text that is another one now is nobody's to change.
    assert.equal(files(root).length, 62); assert.ok(!fs.existsSync(path.join(root, '.folio/links.json')));
  }
});
test('two renames in a row, and a stop before the links of the first are written', async t => {
  const root = folder(t, { 'a/메모.md': '[x](../x.md) [[메모]]', 'x.md': '', ...many(40, '[[a/메모]]') }), first = await openStore(t, root), { save } = first.bridge; let stop = false, saved = 0; first.bridge.save = (...args) => stop && ++saved > 5 ? new Promise(() => {}) : save(...args);
  const one = first.note('메모'); void first.store.move(one, { title: '하나' }); await sleep(30); await first.store.move(one, { folder: 'b/c' }); stop = true; await sleep(200); await stopped(first); assert.ok(told(root).length > 1);
  const { store } = await openStore(t, root); await store.flush(); assert.deepEqual(told(root), ['[[b/c/하나]]\n본문\n']); assert.equal(body(get(root, 'b/c/하나.md')), '[x](../../x.md) [[하나]]');
});
test('a stop before the file got its new name changes nothing', async t => {
  const root = folder(t, { '메모.md': 'm', '글.md': '[[메모]]', '.folio/links.json': JSON.stringify([{ path: '글.md', print: quickHash('[[메모]]'), changes: [{ from: 2, to: 4, insert: '새', was: '메모', goal: { path: '새.md', created: 1 } }] }]) }), { store } = await openStore(t, root); await store.flush(); assert.equal(get(root, '글.md'), '[[메모]]'); assert.ok(!fs.existsSync(path.join(root, '.folio/links.json')));
  put(root, '.folio/links.json', '{"links":5}'); await openStore(t, root); put(root, '.folio/links.json', '{'); await openStore(t, root); assert.equal(get(root, '글.md'), '[[메모]]');
});
test('a draft that the file already holds makes no copy after a crash, also with the property for AI text', async t => {
  let kept = []; const journal = { read: () => kept, write: (_root, entries) => { kept = structuredClone(entries); }, clear: () => { kept = []; } };
  const text = '[[메모]]\n> [!ai]+ 정리\n> AI 글\n내 글\n', root = folder(t, { '메모.md': 'm', ...Object.fromEntries(Array.from({ length: 30 }, (_, i) => [`묶음/${i}.md`, text])) }), first = await openStore(t, root, { journal }), { save } = first.bridge; let saved = 0; first.bridge.save = (...args) => ++saved > 15 ? new Promise(() => {}) : save(...args);
  await first.store.move(first.note('메모'), { title: '새 이름' }); await sleep(200); await stopped(first); const left = structuredClone(kept); assert.equal(left.length, 30); assert.match(get(root, '묶음/0.md') + allText(root), /authorship: mixed/);
  kept = left; const { store } = await openStore(t, root, { journal }); await store.flush(); assert.equal(files(root).length, 31); assert.deepEqual(told(root), [text.replace('메모', '새 이름')]);
});
test('undo takes back what was typed and not the new address of a link', () => {
  const start = EditorState.create({ doc: '[[옛]] 글', extensions: [history(), authorship()] }); let state = start.update({ changes: { from: 7, insert: ' 친 글' }, userEvent: 'input.type' }).state; assert.equal(state.doc.toString(), '[[옛]] 글 친 글');
  const next = state.update(fromOutside([{ from: 2, to: 3, insert: '새 이름' }], { runs: [[14, 'u']], origins: {} })); state = next.state; assert.equal(state.doc.toString(), '[[새 이름]] 글 친 글'); assert.equal(state.field(marks).runs.length, 1);
  for (const _ of [1, 2, 3]) undo({ state, dispatch: tr => { state = tr.state; } }); assert.equal(state.doc.toString(), '[[새 이름]] 글');
});
