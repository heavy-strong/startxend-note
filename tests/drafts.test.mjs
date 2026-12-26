// Notes with text that another program has not saved yet, and records that two programs write.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { each, kindOf } from '../authorship/core.js';
import { textHash } from '../desktop/folder-vault.mjs';
import { files, openStore, sleep, tempFolder, until } from './helpers.mjs';

const put = (root, name, text) => { fs.mkdirSync(path.dirname(path.join(root, name)), { recursive: true }); fs.writeFileSync(path.join(root, name), text); };
const get = (root, name) => fs.readFileSync(path.join(root, name), 'utf8');
const draft = (root, notes, age = 0, name = 'x') => put(root, `.folio/drafts/${name}.json`, JSON.stringify({ version: 1, time: Date.now() - age, notes }));
const shown = (store, note) => { const parts = []; each(store.marksOf(note).runs, 0, note.content.length, (from, to, mark) => { const kind = kindOf(mark); if (parts.at(-1)?.[0] === kind) parts.at(-1)[1] += note.content.slice(from, to); else parts.push([kind, note.content.slice(from, to)]); }); return parts.map(part => part.join(':')).join('|'); };
const record = (root, name, text, runs, origins = {}) => put(root, `.folio/authorship/${name}.json`, JSON.stringify({ version: 1, hash: textHash(text), text, runs, origins }));
const stored = (root, name) => JSON.parse(get(root, `.folio/authorship/${name}.json`));

test('다른 앱에 저장하지 않은 글이 있으면 저장은 기다리고 다른 노트는 저장한다', async t => {
  const root = tempFolder(t); put(root, '가.md', '첫 줄\n\n둘째 줄\n'); put(root, '나.md', '나'); const { store, note, errors } = await openStore(t, root);
  draft(root, ['가.md']); store.edit(note('가'), '첫 줄 Folio\n\n둘째 줄\n'); store.edit(note('나'), '나 Folio');
  assert.ok(await until(() => get(root, '나.md') === '나 Folio', 3000)); await sleep(600); assert.equal(get(root, '가.md'), '첫 줄\n\n둘째 줄\n'); assert.ok(store.hasUnsaved());
  put(root, '가.md', '첫 줄\n\n둘째 줄 Obsidian\n'); draft(root, []); await store.flush(); assert.equal(get(root, '가.md'), '첫 줄 Folio\n\n둘째 줄 Obsidian\n'); assert.equal(files(root).length, 2); assert.deepEqual(errors, []);
});
test('저장하지 않은 글이 있는 노트는 이름을 바꾸거나 옮기거나 지우지 않는다', async t => {
  const root = tempFolder(t); put(root, '업무/가.md', '글'); const { store, vault, note } = await openStore(t, root); draft(root, ['업무/가.md']);
  await assert.rejects(store.move(note('가'), { title: '나' }), /저장하지 않은 글/); await assert.rejects(store.move(note('가'), { folder: '' }), /저장하지 않은 글/); await assert.rejects(store.trash(note('가')), /저장하지 않은 글/);
  assert.throws(() => vault.move('업무/가.md', '', '나'), /저장하지 않은 글/); assert.deepEqual(files(root), ['업무/가.md']);
  draft(root, []); await store.move(note('가'), { title: '나' }); assert.deepEqual(files(root), ['업무/나.md']);
});
test('상대 앱이 멈추거나 꺼지면 몇 초 뒤 잠금이 풀리고, 깨진 파일은 노트를 잠그지 않는다', async t => {
  const root = tempFolder(t); put(root, '가.md', '글'); const { store, note } = await openStore(t, root); draft(root, ['가.md'], 4000); store.edit(note('가'), '글 더'); const began = Date.now(); await store.flush();
  assert.ok(Date.now() - began < 3000); assert.equal(get(root, '가.md'), '글 더');
  put(root, '.folio/drafts/y.json', '{깨짐'); draft(root, '가.md', 0, 'z'); draft(root, ['가.md'], -60_000, 'w'); store.edit(note('가'), '글 더 더'); await store.flush(); assert.equal(get(root, '가.md'), '글 더 더');
});
test('끝나지 않는 잠금: 닫을 때 알리고, 글은 임시 기록에 남는다', async t => {
  const root = tempFolder(t); put(root, '가.md', '글'); let entries = []; const journal = { read: () => [], write: (_root, list) => { entries = list; }, clear: () => { entries = []; } }, { store, note } = await openStore(t, root, { journal }); store.patience = 500;
  const beat = setInterval(() => draft(root, ['가.md']), 100); t.after(() => clearInterval(beat)); draft(root, ['가.md']); store.edit(note('가'), '글 더'); await assert.rejects(store.flush(), /다른 앱/); assert.equal(entries[0].text, '글 더'); assert.equal(get(root, '가.md'), '글');
});

test('상대 기록에 없는 출처는 다시 써 주고, 같아지면 더 쓰지 않는다', async t => {
  const root = tempFolder(t), text = '하나 둘'; put(root, '가.md', ''); const { store, note } = await openStore(t, root); store.edit(note('가'), text, { runs: [[2, 'm'], [2, 'u']], origins: {} }); await store.flush();
  record(root, '가', text, [[3, 'unknown'], [1, 'ai', 'x']], { x: { kind: 'ai', tool: 'claude' } });
  assert.ok(await until(() => shown(store, note('가')) === 'm:하나|u: |a:둘', 2000), shown(store, note('가'))); assert.ok(await until(() => { try { return stored(root, '가').runs.length === 3; } catch { return false; } }, 3000)); assert.deepEqual(stored(root, '가').runs, [[2, 'me'], [1, 'unknown'], [1, 'ai', 'x']]);
  const before = fs.statSync(path.join(root, '.folio/authorship/가.json')).mtimeMs; await sleep(900); assert.equal(fs.statSync(path.join(root, '.folio/authorship/가.json')).mtimeMs, before);
  record(root, '가', text, [[2, 'me'], [1, 'unknown'], [1, 'ai', 'x']], { x: { kind: 'ai', tool: 'claude' } }); await sleep(100); const again = get(root, '.folio/authorship/가.json'); await sleep(900); assert.equal(get(root, '.folio/authorship/가.json'), again);
});
test('본문보다 먼저 온 기록은 본문이 오면 쓴다', async t => {
  const root = tempFolder(t); put(root, '가.md', '처음\n'); const { store, note, vault } = await openStore(t, root), next = '처음\n새로 입력한 글\n';
  record(root, '가', next, [[3, 'unknown'], [next.length - 3, 'me']]); await vault.refresh(); await sleep(300); put(root, '가.md', next); assert.ok(await until(() => note('가').content === next)); assert.ok(await until(() => shown(store, note('가')) === 'u:처음\n|m:새로 입력한 글\n', 2000), shown(store, note('가')));
});
