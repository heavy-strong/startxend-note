// Entries of 내 생각 키우기 that cannot be written: closing says so, and they are there again at the next start.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { entry } from '../growth.js';
import { openStore, tempFolder, until } from './helpers.mjs';

const QUOTE = '기압이 낮아지면 물이 더 일찍 끓는다고 배웠다.', put = (root, name, text) => fs.writeFileSync(path.join(root, name), text), mv = (root, from, to) => fs.renameSync(path.join(root, from), path.join(root, to));
const onDisk = (root, name) => JSON.parse(fs.readFileSync(path.join(root, '.folio/growth', name), 'utf8')).entries.map(item => item.id);
/** Like localStorage: a copy, and an error when it is full. */
const memory = (fits = () => true) => { let list = []; return { read: () => structuredClone(list), write(_root, value) { if (!fits(value)) throw new Error('QuotaExceededError'); list = structuredClone(value); }, clear() { list = []; }, get list() { return list; } }; };
const full = name => name === 'saveGrowth';
/** Folio with one entry that cannot be written. `refuse.on = false`: there is space again. */
async function stuck(t, { journal = memory(), text = QUOTE } = {}) {
  const root = tempFolder(t); put(root, '가.md', text); const refuse = { on: true }, app = await openStore(t, root, { journal, refuse: name => refuse.on && full(name) }), one = entry('recall', { question: '왜 일찍 끓나?' });
  app.bridge.saveGrowth = (save => async (...args) => { try { return await save(...args); } catch (error) { return { recordFailed: error.message }; } })(app.bridge.saveGrowth); // As the file layer says it.
  await app.store.addGrowth(app.note('가'), [one]); return { root, journal, refuse, one, ...app };
}
const close = async ({ store, vault }) => { store.stopTimers(); clearTimeout(store.growthTimer); await vault.close(); };

test('저장하지 못한 생각 기록이 있으면 닫기 전에 알리고, 닫아도 다음에 열 때 돌아온다', async t => {
  const app = await stuck(t); assert.equal(app.notices.length, 1); assert.match(app.notices[0], /임시로 보관/);
  await assert.rejects(app.store.leave(), /“가”의 생각 기록: EACCES/); await app.store.leave({ kept: true }); assert.equal(app.notices.length, 1); await close(app); // 저장하지 않고 닫기
  const next = await openStore(t, app.root, { journal: app.journal }); assert.deepEqual(next.store.growthOf(next.note('가')), [app.one]); assert.match(next.notices.join(), /생각 기록 1개를 복구했습니다/);
  await next.store.leave(); assert.deepEqual(onDisk(app.root, '가.json'), [app.one.id]); assert.deepEqual(app.journal.list, []); await close(next);
  const third = await openStore(t, app.root, { journal: app.journal }); assert.deepEqual(third.notices, []); assert.equal(third.store.growthOf(third.note('가')).length, 1);
});
test('임시 보관은 파일에 쓰기 전에 하고, 쓰고 나면 비운다', async t => {
  const root = tempFolder(t), journal = memory(), one = entry('recall', {}); put(root, '가.md', QUOTE); const app = await openStore(t, root, { journal }), save = app.bridge.saveGrowth, seen = []; app.bridge.saveGrowth = (...args) => { seen.push(journal.list.flatMap(item => item.growth.entries.map(({ id }) => id))); return save(...args); };
  await app.store.addGrowth(app.note('가'), [one]); assert.deepEqual(seen, [[one.id]]); assert.deepEqual(journal.list, []);
});
test('자리가 다시 나면 닫을 때 저장하고, 임시 보관도 비운다', async t => {
  const app = await stuck(t); assert.equal(app.journal.list.length, 1); app.refuse.on = false; await app.store.leave(); assert.deepEqual(onDisk(app.root, '가.json'), [app.one.id]); assert.deepEqual(app.journal.list, []);
});
test('임시 보관도 할 수 없으면 창을 닫지 말라고 알리고, 노트 글의 보관은 막지 않는다', async t => {
  const app = await stuck(t, { journal: memory(list => !list.some(item => item.growth)) }); assert.match(app.notices[0], /창을 닫지 마세요/); await assert.rejects(app.store.leave(), /임시 보관도 하지 못했습니다/); await assert.rejects(app.store.leave({ kept: true }), /임시 보관도 하지 못했습니다/);
  app.bridge.save = async () => { throw new Error('disk full'); }; app.store.edit(app.note('가'), QUOTE + ' 더.'); await assert.rejects(app.store.flush(), /disk full/); assert.deepEqual(app.journal.list.map(item => item.text), [QUOTE + ' 더.']);
});
test('저장하지 못한 글과 생각 기록이 함께 있어도 둘 다 돌아온다', async t => {
  const app = await stuck(t); app.bridge.save = async () => { throw new Error('disk full'); }; app.store.edit(app.note('가'), QUOTE + ' 더.'); await assert.rejects(app.store.leave(), /disk full/); await close(app);
  const next = await openStore(t, app.root, { journal: app.journal }); await next.store.leave(); assert.equal(next.note('가').content, QUOTE + ' 더.'); assert.deepEqual(onDisk(app.root, '가.json'), [app.one.id]); assert.deepEqual(app.journal.list, []);
});
test('닫은 동안 이름이 바뀐 노트를 따라가고, 같은 이름의 다른 노트에는 붙지 않는다', async t => {
  const app = await stuck(t, { text: '물은 섭씨 100도에서 끓는다. ' + QUOTE }); await app.store.flush(); await close(app); mv(app.root, '가.md', '나.md'); put(app.root, '가.md', '회의는 화요일에 하기로 했다. 준비물은 노트북과 충전기이다.');
  const next = await openStore(t, app.root, { journal: app.journal }); await next.store.leave(); assert.deepEqual(next.store.growthOf(next.note('나')), [app.one]); assert.deepEqual(next.store.growthOf(next.note('가')), []);
});
test('노트가 없어졌으면 한 번 알리고 보관하다가, 노트가 돌아오면 다시 연결한다', async t => {
  const app = await stuck(t); await close(app); mv(app.root, '가.md', 'x.txt');
  const next = await openStore(t, app.root, { journal: app.journal }); assert.equal(next.notices.length, 1); assert.match(next.notices[0], /노트를 찾지 못했습니다: “가”/); await next.store.leave(); await close(next);
  const third = await openStore(t, app.root, { journal: app.journal }); assert.deepEqual(third.notices, []); mv(app.root, 'x.txt', '가.md'); assert.ok(await until(() => third.note('가') && third.store.growthOf(third.note('가')).length === 1));
  await third.store.leave(); assert.deepEqual(onDisk(app.root, '가.json'), [app.one.id]); assert.deepEqual(app.journal.list, []);
});
test('저장하지 못한 채 휴지통에 넣거나 밖에서 지운 노트도, 돌아오면 생각 기록이 있다', async t => {
  const app = await stuck(t); await app.store.trash(app.note('가')); assert.equal(app.journal.list.length, 1); app.refuse.on = false; const back = await app.store.restore(app.store.notes.find(note => note.deleted)); assert.deepEqual(app.store.growthOf(back), [app.one]); assert.deepEqual(onDisk(app.root, '가.json'), [app.one.id]); assert.deepEqual(app.journal.list, []);
  const other = await stuck(t); mv(other.root, '가.md', 'x.txt'); assert.ok(await until(() => !other.note('가'))); assert.equal(other.journal.list.length, 1); other.refuse.on = false; mv(other.root, 'x.txt', '가.md'); assert.ok(await until(() => other.note('가') && other.store.growthOf(other.note('가')).length === 1)); await other.store.leave(); assert.deepEqual(onDisk(other.root, '가.json'), [other.one.id]);
  const gone = await stuck(t); await gone.store.trash(gone.note('가')); await gone.store.purge(gone.store.notes.find(note => note.deleted)); assert.deepEqual(gone.journal.list, []);
});
test('휴지통에서 되살릴 때 생각 기록을 쓰지 못해도 닫을 때 알리고 다음에 돌아온다', async t => {
  const root = tempFolder(t), journal = memory(), one = entry('recall', {}); put(root, '가.md', QUOTE); const app = await openStore(t, root, { journal }); await app.store.addGrowth(app.note('가'), [one]); await app.store.trash(app.note('가'));
  const dir = path.join(root, '.folio/growth'); fs.chmodSync(dir, 0o500); try { await app.store.restore(app.store.notes.find(note => note.deleted)); assert.equal(app.notices.length, 1); await assert.rejects(app.store.leave(), /생각 기록/); await close(app); } finally { fs.chmodSync(dir, 0o700); }
  const next = await openStore(t, root, { journal }); await next.store.leave(); assert.deepEqual(next.store.growthOf(next.note('가')), [one]); assert.deepEqual(onDisk(root, '가.json'), [one.id]);
});
