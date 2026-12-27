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
// ── Another note with the same name ────────────────────────────────────────
const WATER = '물은 섭씨 100도에서 끓는다. ' + QUOTE + ' 높은 산에서는 밥이 설익는다.', MEETING = '회의는 화요일에 하기로 했다. 준비물은 노트북과 충전기이다. 장소는 아직 정하지 않았다.', ADDED = ' 내가 더한 글이다.';
const add = async (app, name) => { app.store.edit(app.note(name), app.note(name).content + ADDED); await app.store.flush(); };
for (const [length, text] of [['긴 글', WATER], ['짧은 글', QUOTE]]) for (const edited of [false, true]) for (const live of [false, true]) test(`임시로 보관한 생각 기록은 이름만 같은 다른 노트에 붙지 않고 계속 보관한다: ${length}, 출처 기록 ${edited ? '있음' : '없음'}, Folio가 ${live ? '켜진' : '꺼진'} 동안`, async t => {
  const app = await stuck(t, { text }), file = path.join(app.root, '가.md'); if (edited) await add(app, '가'); const old = fs.readFileSync(file, 'utf8');
  if (!live) await close(app); fs.rmSync(file); if (live) assert.ok(await until(() => !app.note('가'))); fs.writeFileSync(file, MEETING); if (live) { assert.ok(await until(() => app.note('가'))); await app.store.enqueue(() => {}); assert.deepEqual(app.store.growthOf(app.note('가')), []); await close(app); }
  const next = await openStore(t, app.root, { journal: app.journal }); await next.store.leave(); assert.deepEqual(next.store.growthOf(next.note('가')), []); assert.match(next.notices.join(), /노트를 찾지 못했습니다: “가”/); assert.doesNotMatch(next.notices.join(), /복구/); assert.ok(!fs.existsSync(path.join(app.root, '.folio/growth/가.json'))); await close(next);
  assert.deepEqual(app.journal.list.flatMap(item => item.growth.entries), [app.one]); fs.writeFileSync(path.join(app.root, '나.md'), old); // The note itself comes back, under another name.
  const third = await openStore(t, app.root, { journal: app.journal }); await third.store.leave(); assert.deepEqual([third.store.growthOf(third.note('가')), third.store.growthOf(third.note('나'))], [[], [app.one]]); assert.deepEqual(app.journal.list, []);
});
test('임시로 보관한 기록이 있어도, 다른 노트가 된 파일에 저장된 기록은 붙지 않는다', async t => {
  const root = tempFolder(t), journal = memory(); put(root, '가.md', WATER); put(root, '나.md', '고양이는 하루에 열여섯 시간을 잔다.'); const app = await openStore(t, root, { journal }), one = entry('recall', {}), two = entry('recall', {}); await add(app, '가'); await app.store.addGrowth(app.note('가'), [one]); await app.store.leave();
  app.bridge.saveGrowth = async () => ({ recordFailed: 'EACCES' }); await app.store.addGrowth(app.note('나'), [two]); await close(app); fs.rmSync(path.join(root, '가.md')); put(root, '가.md', MEETING);
  const next = await openStore(t, root, { journal }); await next.store.leave(); assert.deepEqual([next.store.growthOf(next.note('가')), next.store.growthOf(next.note('나'))], [[], [two]]); assert.ok(fs.readdirSync(path.join(root, '.folio/growth')).some(name => /^가~before-/.test(name.normalize('NFC'))));
});
test('저장하지 못한 글과 기록이 함께 있던 노트가 다른 노트가 되어도, 저장된 기록이 붙지 않는다', async t => {
  const root = tempFolder(t), journal = memory(); put(root, '가.md', WATER); const app = await openStore(t, root, { journal }); await add(app, '가'); await app.store.addGrowth(app.note('가'), [entry('recall', {})]); await app.store.leave();
  app.bridge.save = async () => { throw new Error('disk full'); }; app.store.edit(app.note('가'), app.note('가').content + ' 못 쓴 글.'); await assert.rejects(app.store.flush()); await close(app); fs.rmSync(path.join(root, '가.md')); await new Promise(done => setTimeout(done, 20)); put(root, '가.md', MEETING);
  const next = await openStore(t, root, { journal }); await next.store.leave(); assert.ok(next.note('가').content.startsWith(MEETING)); assert.deepEqual(next.store.growthOf(next.note('가')), []);
});
test('닫은 동안 고친 같은 노트에는 이름과 본문으로 다시 연결한다', async t => {
  for (const edited of [false, true]) { const app = await stuck(t, { text: WATER }); if (edited) await add(app, '가'); await close(app); put(app.root, '가.md', '머리말을 새로 썼다.\n\n' + QUOTE + ' 끝도 고쳤다.'); const next = await openStore(t, app.root, { journal: app.journal }); await next.store.leave(); assert.deepEqual(next.store.growthOf(next.note('가')), [app.one]); assert.match(next.notices.join(), /복구/); }
});
test('파일에 저장된 기록도 Folio에서 고친 적 없는 노트가 닫은 동안 다른 노트가 되면 붙지 않고, 고친 노트에는 남는다', async t => {
  const long = '여는 말이다. ' + Array.from({ length: 900 }, (_, i) => `${i}번째 줄에는 서로 다른 이야기를 적는다.`).join('\n'), root = tempFolder(t); for (const [name, text] of [['가', WATER], ['나', WATER], ['다', long]]) put(root, name + '.md', text); const app = await openStore(t, root), ones = ['가', '나', '다'].map(name => [name, entry('recall', { subject: name })]);
  for (const [name, one] of ones) await app.store.addGrowth(app.note(name), [one]); await app.store.leave(); await close(app); assert.ok(!fs.existsSync(path.join(root, '.folio/authorship/가.json')));
  put(root, '가.md', MEETING); put(root, '나.md', '새로 쓴 머리말. ' + QUOTE); put(root, '다.md', '새 글로 바꾼 앞부분이다.\n' + long.split('\n').slice(500).join('\n'));
  const next = await openStore(t, root); assert.deepEqual(ones.map(([name]) => next.store.growthOf(next.note(name))), [[], [ones[1][1]], [ones[2][1]]]); assert.ok(fs.readdirSync(path.join(root, '.folio/growth')).some(name => /^가~before-/.test(name.normalize('NFC'))));
});
const ITEMS = ['우유 두 팩', '달걀', '식빵', '사과 세 개', '커피', '두부', '간장', '대파', '고추장', '멸치', '참기름', '라면'], tasks = (mark, list = ITEMS) => list.map(item => mark + item).join('\n');
for (const [name, from, to] of [['모두 체크해도', tasks('- [ ] '), tasks('- [x] ')], ['체크를 풀고 기호를 바꿔도', tasks('- [X] '), tasks('* [ ] ')], ['제목과 목록으로 바꿔도', tasks(''), tasks('## ')]]) for (const saved of [true, false]) test(`짧은 할 일 목록을 ${name} 생각 기록이 노트에 남는다: ${saved ? '파일' : '임시 보관'}`, async t => {
  const app = await stuck(t, { text: from }); if (saved) { app.refuse.on = false; await app.store.leave(); } await close(app); put(app.root, '가.md', to);
  const next = await openStore(t, app.root, { journal: app.journal }); await next.store.leave(); assert.deepEqual(next.store.growthOf(next.note('가')), [app.one]); assert.doesNotMatch(next.notices.join(), /연결하지 않았습니다|찾지 못했습니다/);
});
for (const live of [false, true]) test(`글이 맞지 않아 기록을 따로 두면 위치를 한 번만 알린다: Folio가 ${live ? '켜진' : '꺼진'} 동안`, async t => {
  const root = tempFolder(t), file = path.join(root, '가.md'); put(root, '가.md', WATER); let app = await openStore(t, root); const one = entry('recall', {}); await app.store.addGrowth(app.note('가'), [one]); await app.store.leave(); if (!live) await close(app);
  fs.rmSync(file); if (live) assert.ok(await until(() => !app.note('가'))); put(root, '가.md', MEETING); if (live) assert.ok(await until(() => app.notices.length)); else app = await openStore(t, root);
  assert.equal(app.notices.length, 1); assert.match(app.notices[0], /“가”\(/); assert.deepEqual(onDisk(root, app.notices[0].match(/\.folio\/growth\/(.*?\.json)/)[1]), [one.id]); assert.deepEqual(app.store.growthOf(app.note('가')), []); await app.store.leave(); await close(app);
  const next = await openStore(t, root); await next.store.leave(); assert.deepEqual(next.notices, []); await close(next); put(root, '가.md', WATER); const back = await openStore(t, root); assert.deepEqual(back.store.growthOf(back.note('가')), [one]);
});
test('이름이 바뀐 노트에서 기록을 찾았으면, 따로 두었다고 알리지 않는다', async t => {
  const root = tempFolder(t); put(root, '가.md', WATER); const app = await openStore(t, root), one = entry('recall', {}); await app.store.addGrowth(app.note('가'), [one]); await app.store.leave(); await close(app); mv(root, '가.md', '나.md'); put(root, '가.md', MEETING);
  const next = await openStore(t, root); assert.deepEqual(next.store.growthOf(next.note('나')), [one]); assert.deepEqual(next.notices, []);
});
