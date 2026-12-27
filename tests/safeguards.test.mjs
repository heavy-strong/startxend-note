// Cases where text could be lost, overwritten or deleted. Each one once was, or guards a check that must stay.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { convertJsonVault } from '../desktop/convert-json.mjs';
import { FolderVault } from '../desktop/folder-vault.mjs';
import { addTags, planConversion } from '../shared/convert.js';
import { frontmatter, info } from '../notes.js';
import { markdown } from '../markdown.js';
import { allText, files, openStore, sleep, tempFolder, until } from './helpers.mjs';

const put = (root, name, text) => { fs.mkdirSync(path.dirname(path.join(root, name)), { recursive: true }); fs.writeFileSync(path.join(root, name), text); };
const get = (root, name) => fs.readFileSync(path.join(root, name), 'utf8');
const BROKEN = Buffer.from([0xc7, 0xd1, 0xb1, 0xdb]); // Korean text that is not UTF-8
const memory = (entries = []) => { const saved = { entries }; return { saved, read: () => saved.entries, write: (_root, value) => { saved.entries = structuredClone(value); }, clear: () => { saved.entries = []; } }; };
const make = (id, title, content = '', extra = {}) => ({ id, title, content, folder: '', tags: [], star: false, created: 1.7e12, updated: 1.75e12, deleted: false, ...extra });
const body = '첫 문단\n\n둘째 문단입니다. 조금 깁니다.\n\n셋째 문단';

// ── H2 ─────────────────────────────────────────────────────────────────────
test('H2: an outside undo right after a save here is kept', async t => {
  const root = tempFolder(t); put(root, '가.md', body); const { store, note } = await openStore(t, root);
  const ours = body.replace('첫 문단', '첫 문단 고침'); store.edit(note('가'), ours); await store.flush();
  const cut = ours.replace('둘째 문단입니다. 조금 깁니다.\n\n', ''); put(root, '가.md', cut); assert.ok(await until(() => note('가').content === cut));
  put(root, '가.md', ours); assert.ok(await until(() => note('가').content === ours)); await sleep(700); await store.flush();
  assert.equal(get(root, '가.md'), ours); assert.equal(note('가').content, ours);
});
test('H2: putting back a file from .folio/history works at any moment', async t => {
  const root = tempFolder(t); put(root, '가.md', body); const { store, note, notices } = await openStore(t, root);
  // The second save makes the file in the history older than anything saved in the last seconds.
  store.edit(note('가'), body + '\n덧붙임'); await store.flush(); const record = store.record(note('가')); record.recent = [];
  const mistake = '첫 문단\n\n실수로 지움\n덧붙임'; store.edit(note('가'), mistake); await store.flush();
  const day = fs.readdirSync(path.join(root, '.folio/history'))[0]; fs.copyFileSync(path.join(root, '.folio/history', day, '가.md'), path.join(root, '가.md'));
  assert.ok(await until(() => note('가').content === body)); await sleep(700); await store.flush();
  assert.equal(get(root, '가.md'), body); assert.ok(allText(root).includes('실수로 지움')); assert.equal(notices.length, 1);
});
test('H2: a history file of an earlier start is recognised too', async t => {
  const root = tempFolder(t); put(root, '가.md', body + '\n어제 뒤에 쓴 글'); put(root, '.folio/history/2026-01-02/가.md', body); const { store, note } = await openStore(t, root);
  store.edit(note('가'), '첫 문단\n\n실수\n어제 뒤에 쓴 글'); await store.flush(); fs.copyFileSync(path.join(root, '.folio/history/2026-01-02/가.md'), path.join(root, '가.md'));
  assert.ok(await until(() => note('가').content === body)); await sleep(700); await store.flush(); assert.equal(get(root, '가.md'), body); assert.ok(allText(root).includes('실수'));
});
test('H2: text that an older save here had removed is not removed again without a copy', async t => {
  const root = tempFolder(t); put(root, '가.md', body); const { store, note, notices } = await openStore(t, root);
  store.edit(note('가'), body.replace('둘째 문단입니다. 조금 깁니다.\n\n', '')); await store.flush(); put(root, '가.md', body + '\n밖에서 더함');
  assert.ok(await until(() => note('가').content.includes('밖에서 더함'))); await store.flush(); assert.ok(allText(root).includes('둘째 문단입니다')); assert.equal(notices.length, 1);
});
test('H2: a report that a save has overtaken is not taken for a return to an earlier version', async t => {
  const root = tempFolder(t); put(root, '가.md', body); const { store, note, vault, notices } = await openStore(t, root);
  put(root, '가.md', body + '\n밖'); const late = { changed: [structuredClone(await vault.changed('가.md'))] }; store.edit(note('가'), '안 ' + body); await store.flush(); await store.enqueue(() => store.external(late)); await store.flush();
  assert.equal(get(root, '가.md'), '안 ' + body + '\n밖'); assert.deepEqual(notices, []);
});
// ── H3 ─────────────────────────────────────────────────────────────────────
for (const back of [body, body + '\n돌아온 뒤 더한 글']) test('H3: a note that was unreadable for a moment takes the text on disk ' + (back === body ? '(as before)' : '(changed)'), async t => {
  const root = tempFolder(t); put(root, '가.md', body); const { store, note } = await openStore(t, root);
  store.edit(note('가'), body + '\n앱에서 더함'); await store.flush(); put(root, '가.md', BROKEN); assert.ok(await until(() => note('가').readonly));
  put(root, '가.md', back); assert.ok(await until(() => !note('가').readonly)); await sleep(700); await store.flush();
  assert.equal(get(root, '가.md'), back); assert.equal(note('가').content, back); if (back === body) assert.ok(allText(root).includes('앱에서 더함'));
});
// ── H4 ─────────────────────────────────────────────────────────────────────
for (const name of ['tmp', 'trash', 'history', 'state.json', '']) test(`H4: a link at .folio/${name} is refused and the folder behind it stays as it is`, async t => {
  const root = tempFolder(t), outside = tempFolder(t); put(root, '가.md', '1');
  const old = new Date(Date.now() - 3600_000), names = ['계약서.pdf', randomUUID(), randomUUID() + '.old', '2020-01-01'];
  for (const item of names) put(outside, item, '중요'); for (let i = 1; i < 20; i++) put(outside, `2020-02-${String(i).padStart(2, '0')}/x.md`, 'x');
  if (name) { fs.mkdirSync(path.join(root, '.folio')); fs.symlinkSync(name === 'state.json' ? path.join(outside, '계약서.pdf') : outside, path.join(root, '.folio', name)); }
  else { fs.mkdirSync(path.join(outside, 'tmp')); put(outside, 'tmp/' + names[1], '중요'); fs.utimesSync(path.join(outside, 'tmp', names[1]), old, old); fs.symlinkSync(outside, path.join(root, '.folio')); }
  const before = fs.readdirSync(outside, { recursive: true }).sort(), vault = new FolderVault(root); t.after(() => vault.close());
  const realNow = Date.now; Date.now = () => realNow() + 120_000; try { await assert.rejects(vault.open(), /바로가기/); } finally { Date.now = realNow; }
  assert.deepEqual(fs.readdirSync(outside, { recursive: true }).sort(), before);
});
test('H4: a link that appears later is refused, and only our own temporary names are deleted', async t => {
  const root = tempFolder(t), outside = tempFolder(t), mine = randomUUID(); put(root, '가.md', '1'); for (const name of ['메모.txt', 'x.old', mine, mine + '.old']) put(root, '.folio/tmp/' + name, 'x');
  const realNow = Date.now; Date.now = () => realNow() + 120_000; const { vault, store, note } = await openStore(t, root); Date.now = realNow;
  assert.deepEqual(fs.readdirSync(path.join(root, '.folio/tmp')).sort(), ['x.old', '메모.txt']);
  fs.symlinkSync(outside, path.join(root, '.folio/trash')); await assert.rejects(store.trash(note('가')), /바로가기/); assert.deepEqual(fs.readdirSync(outside), []); assert.equal(get(root, '가.md'), '1');
  fs.symlinkSync(outside, path.join(root, '.folio/history')); store.edit(note('가'), '2'); await store.flush(); assert.deepEqual(fs.readdirSync(outside), []); assert.equal(vault.readState().starred.length, 0);
});
// ── H5 ─────────────────────────────────────────────────────────────────────
test('H5: x.md and X.md are two notes where the disk says so', async t => {
  const base = process.env.FOLIO_CASE_DIR || os.tmpdir(), root = fs.realpathSync(fs.mkdtempSync(path.join(base, 'folio-case-'))); t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  put(root, 'x.md', '작은 글'); put(root, 'X.md', '큰 글'); put(root, 'Memo.md', '메모'); if (fs.readdirSync(root).length < 3) return t.skip('the disk ignores case; set FOLIO_CASE_DIR');
  const { store, note } = await openStore(t, root);
  await assert.rejects(store.move(note('x'), { title: 'X' }), /이미/); assert.equal(get(root, 'X.md'), '큰 글'); assert.equal(get(root, 'x.md'), '작은 글');
  put(root, 'x.md', '작은 글 고침'); assert.ok(await until(() => note('x').content === '작은 글 고침')); assert.equal(note('X').content, '큰 글');
  put(root, 'memo.md', '새 메모'); assert.ok(await until(() => note('memo'))); assert.equal(note('Memo').content, '메모'); assert.equal(note('memo').content, '새 메모');
  fs.unlinkSync(path.join(root, 'memo.md')); assert.ok(await until(() => !note('memo'))); assert.ok(note('Memo')); store.now = () => Date.now() + 7000; await store.move(note('Memo'), { title: 'memo' }); assert.equal(get(root, 'memo.md'), '메모');
});
// ── H6, M6 ─────────────────────────────────────────────────────────────────
test('H6: unsaved text of a note that cannot be read any more comes back as a new note', async t => {
  const root = tempFolder(t); put(root, '가.md', BROKEN); const journal = memory([{ path: '가.md', base: '원본', text: '저장하지 못한 글' }]);
  const { recovered } = await openStore(t, root, { journal }); assert.equal(recovered, 1); assert.ok(allText(root).includes('저장하지 못한 글')); assert.deepEqual([...fs.readFileSync(path.join(root, '가.md'))], [...BROKEN]); assert.equal(files(root).length, 2); assert.deepEqual(journal.saved.entries, []);
});
test('H6: the journal stays until the text is on disk', async t => {
  const root = tempFolder(t); put(root, '가.md', BROKEN); put(root, '나.md', '1'); const entry = { path: '가.md', base: '원본', text: '저장하지 못한 글' }, journal = memory([entry]);
  const create = FolderVault.prototype.create; FolderVault.prototype.create = () => { throw new Error('disk full'); }; t.after(() => { FolderVault.prototype.create = create; });
  const { store, note } = await openStore(t, root, { journal }); store.edit(note('나'), '2'); await store.flush(); assert.equal(journal.saved.entries.length, 1); assert.equal(journal.saved.entries[0].text, entry.text);
  FolderVault.prototype.create = create; const again = tempFolder(t); fs.cpSync(root, again, { recursive: true }); await openStore(t, again, { journal }); assert.ok(allText(again).includes('저장하지 못한 글'));
});
test('M6: a journal older than the file does not replace the newer text', async t => {
  const root = tempFolder(t); put(root, '가.md', '최신 글'); const { note } = await openStore(t, root, { journal: memory([{ path: '가.md', base: '처음', text: '예전 글', at: Date.now() - 60_000 }]) });
  assert.equal(note('가').content, '최신 글'); assert.equal(get(root, '가.md'), '최신 글'); assert.ok(allText(root).includes('예전 글'));
});
const three = '첫 줄\n\n지웠다 되살린 줄\n\n가운데\n\n끝 줄', without = three.replace('지웠다 되살린 줄\n\n', '');
for (const [name, disk, at] of [['the file is newer', three.replace('끝 줄', '끝 줄 고침'), -60_000], ['the clock was ahead', three.replace('끝 줄', '끝 줄 고침'), 3600_000], ['no time is known', three.replace('끝 줄', '끝 줄 고침'), null], ['nothing was saved after the undo', three, -60_000], ['the same, clock ahead', three, 3600_000]]) test('N1: recovery never removes text that is on disk without a copy: ' + name, async t => {
  const root = tempFolder(t); put(root, '가.md', disk); const { recovered, notices, note } = await openStore(t, root, { journal: memory([{ path: '가.md', base: three, text: without, ...(at === null ? {} : { at: Date.now() + at }) }]) });
  assert.equal(recovered, 1); assert.ok(files(root).some(name => get(root, name) === disk), allText(root)); assert.ok(files(root).some(name => !get(root, name).includes('되살린'))); assert.equal(notices.length, 1); if (at === -60_000) assert.equal(note('가').content, disk);
});
test('N1: recovery of added text makes no copy', async t => {
  const root = tempFolder(t); put(root, '가.md', three + '\n밖'); await openStore(t, root, { journal: memory([{ path: '가.md', base: three, text: '안\n' + three, at: Date.now() + 1000 }]) }); assert.deepEqual(files(root), ['가.md']); assert.equal(get(root, '가.md'), '안\n' + three + '\n밖');
});
// ── N3, N5 ─────────────────────────────────────────────────────────────────
test('N3: a copy that cannot be written holds back only its own note, and is tried again', async t => {
  const root = tempFolder(t); for (const name of ['가', '나', '다']) put(root, name + '.md', '처음'); const { store, note, bridge, vault } = await openStore(t, root), { create } = bridge; store.retry = 300;
  bridge.create = async () => { throw new Error('disk full'); }; store.edit(note('가'), '안에서 바꿈'); store.stopTimers();
  for (const name of ['가', '나', '다']) put(root, name + '.md', '밖에서 바꿈 ' + name); put(root, '라.md', '새 글'); await vault.refresh();
  assert.ok(await until(() => note('나').content === '밖에서 바꿈 나' && note('다').content === '밖에서 바꿈 다' && note('라'), 2000)); assert.equal(note('가').content, '안에서 바꿈'); assert.equal(get(root, '가.md'), '밖에서 바꿈 가');
  bridge.create = create; assert.ok(await until(() => store.notes.some(item => item.title.includes('충돌') && item.content === '밖에서 바꿈 가'), 3000)); await store.flush(); assert.equal(get(root, '가.md'), '안에서 바꿈'); assert.equal(files(root).length, 5);
});
test('N3: a note without edits here takes the outside text once its copy can be written', async t => {
  const root = tempFolder(t); put(root, '가.md', body); const { store, note, bridge } = await openStore(t, root), { create } = bridge; store.retry = 300; store.edit(note('가'), body + '\n실수'); await store.flush();
  bridge.create = async () => { throw new Error('disk full'); }; put(root, '가.md', body); await sleep(500); assert.equal(note('가').content, body + '\n실수'); store.now = () => Date.now() + 7000; await store.move(note('가'), { title: '새 이름' }); store.now = Date.now; bridge.create = create;
  assert.ok(await until(() => note('새 이름').content === body, 3000)); await store.flush(); assert.equal(get(root, '새 이름.md'), body); assert.ok(allText(root).includes('실수'));
});
test('a late text that replaces everything does not take the place of what was just saved', async t => {
  const root = tempFolder(t); put(root, '가.md', body); const { store, note, notices } = await openStore(t, root), fd = fs.openSync(path.join(root, '가.md'), 'r+'); store.edit(note('가'), '안에서 다시 씀'); await store.flush();
  const late = Buffer.from('늦게 쓴 완전히 다른 글입니다'); fs.ftruncateSync(fd); fs.writeSync(fd, late, 0, late.length, 0); fs.closeSync(fd); assert.ok(await until(() => allText(root).includes('늦게 쓴'), 4000)); await store.flush();
  assert.equal(get(root, '가.md'), '안에서 다시 씀'); assert.ok(allText(root).includes(String(late))); assert.equal(notices.length, 1);
});
for (const [late, copies] of [['내 줄 1m 1n', 0], ['내 줄 1m 1k', 1]]) test(`a late text ${copies ? 'with a letter that the note does not have gets a copy' : 'that the note already has gets no copy'}`, async t => {
  const root = tempFolder(t); put(root, '가.md', '처음\n'); const { store, note, notices } = await openStore(t, root);
  for (const text of ['내 줄 1m\n', '내 줄 1m 1n 2a\n']) { store.edit(note('가'), text); await store.flush(); }
  await store.enqueue(() => store.absorb(note('가'), { text: late + '\n' }, { late: true })); await store.flush();
  assert.equal(get(root, '가.md'), '내 줄 1m 1n 2a\n'); assert.equal(store.notes.length, 1 + copies); assert.equal(notices.length, copies); assert.ok(!copies || allText(root).includes(late));
});
test('N5: text written late into a replaced file is kept in the history even if no copy can be made', async t => {
  const root = tempFolder(t); put(root, '가.md', body); const { store, note, bridge } = await openStore(t, root); store.retry = 60_000; const fd = fs.openSync(path.join(root, '가.md'), 'r+'); store.edit(note('가'), '안에서 다시 씀'); await store.flush();
  bridge.create = async () => { throw new Error('disk full'); }; const late = Buffer.from('늦게 쓴 완전히 다른 글입니다'); fs.ftruncateSync(fd); fs.writeSync(fd, late, 0, late.length, 0); fs.closeSync(fd); await sleep(2000); assert.equal(store.missed.length, 1);
  const kept = fs.readdirSync(path.join(root, '.folio'), { recursive: true }).map(String).filter(name => name.startsWith('history') && name.endsWith('.md')).map(name => get(root, '.folio/' + name)); assert.ok(kept.includes(String(late)), kept.join('|'));
});
test('late text is reported even if the history folder cannot be written', async t => {
  const root = tempFolder(t); put(root, '가.md', body); const { store, note, vault, errors } = await openStore(t, root), fd = fs.openSync(path.join(root, '가.md'), 'r+'); store.edit(note('가'), '안에서 다시 씀'); await store.flush();
  const { ownFolder } = vault; vault.ownFolder = function (name, ...rest) { if (name === 'history') throw new Error('disk full'); return ownFolder.call(this, name, ...rest); };
  const late = Buffer.from('늦게 쓴 완전히 다른 글입니다'); fs.ftruncateSync(fd); fs.writeSync(fd, late, 0, late.length, 0); fs.closeSync(fd);
  assert.ok(await until(() => allText(root).includes(String(late)), 4000)); assert.equal(get(root, '가.md'), '안에서 다시 씀'); assert.equal(errors.length, 1);
});
// ── M1, M3, M4, M5 ─────────────────────────────────────────────────────────
test('M1: one note that cannot be written does not hold back the others', async t => {
  const root = tempFolder(t); for (const name of ['가', '나', '다']) put(root, name + '.md', name); const journal = memory(), { store, note, bridge } = await openStore(t, root, { journal });
  const save = bridge.save, states = []; store.on.status = (kind, error) => states.push([kind, error?.message]); bridge.save = async (rel, ...rest) => { if (rel === '가.md') throw new Error('EACCES'); return save(rel, ...rest); };
  for (const name of ['가', '나', '다']) store.edit(note(name), name + '!'); await assert.rejects(store.flush(), /가.*EACCES/); store.stopTimers();
  assert.equal(get(root, '나.md'), '나!'); assert.equal(get(root, '다.md'), '다!'); assert.deepEqual(journal.saved.entries.map(entry => entry.path), ['가.md']); assert.equal(states.at(-1)[0], 'error');
  journal.write = () => { throw new Error('quota'); }; await assert.rejects(store.flush(), /임시 보관/); store.stopTimers(); bridge.save = save; await store.flush(); assert.equal(get(root, '가.md'), '가!');
});
test('M3: a write that takes only part of the bytes is continued', async t => {
  const root = tempFolder(t); put(root, '가.md', '1'); const { store, note } = await openStore(t, root), real = fs.writeSync;
  t.mock.method(fs, 'writeSync', (fd, data, offset, length, position) => typeof data === 'string' ? real(fd, data, offset, length) : real(fd, data, offset ?? 0, Math.min(12, length ?? data.length), position));
  const text = '가나다라마바사아자차카타파하'.repeat(20); store.edit(note('가'), text); await store.flush(); assert.equal(get(root, '가.md'), text);
});
test('M4: a file that stays empty for a while does not empty the note', async t => {
  const root = tempFolder(t); put(root, '가.md', body); const { store, note } = await openStore(t, root);
  put(root, '가.md', ''); await sleep(900); assert.equal(note('가').content, body); put(root, '가.md', body + '\n밖'); assert.ok(await until(() => note('가').content === body + '\n밖')); assert.deepEqual(files(root), ['가.md']);
  store.edit(note('가'), '안\n' + note('가').content); put(root, '가.md', ''); const saving = store.flush(); await sleep(700); put(root, '가.md', body + '\n밖\n밖 둘'); await saving; await sleep(300); await store.flush();
  assert.equal(get(root, '가.md'), '안\n' + body + '\n밖\n밖 둘'); assert.deepEqual(files(root), ['가.md']);
});
test('M4: a note emptied outside for good says so, and is written again only by an edit here', { timeout: 30_000 }, async t => {
  const root = tempFolder(t); put(root, '가.md', body); const { store, note, notices } = await openStore(t, root);
  put(root, '가.md', ''); assert.ok(await until(() => notices.some(text => text.includes('비')), 10_000)); await store.flush(); assert.equal(get(root, '가.md'), ''); assert.equal(note('가').content, body);
  store.edit(note('가'), body + '!'); await store.flush(); assert.equal(get(root, '가.md'), body + '!');
});
test('M5: an unreadable file does not hide other new files', { skip: process.getuid?.() === 0 }, async t => {
  const root = tempFolder(t); put(root, '가.md', '1'); const { store, note } = await openStore(t, root);
  put(root, '나.md', '잠김'); fs.chmodSync(path.join(root, '나.md'), 0o000); put(root, '다.md', '새 글'); assert.ok(await until(() => note('다'), 3000)); assert.ok(await until(() => note('나')?.readonly, 3000)); assert.equal(store.notes.length, 3);
  fs.chmodSync(path.join(root, '나.md'), 0o644); await store.vault?.refresh?.(); put(root, '나.md', '열림'); assert.ok(await until(() => note('나').content === '열림' && !note('나').readonly)); assert.equal(get(root, '나.md'), '열림');
});
test('a change the watcher misses while it starts is found a moment later', async t => {
  t.mock.method(fs, 'watch', () => ({ on() {}, close() {} })); const root = tempFolder(t); put(root, '가.md', '1'); const { note } = await openStore(t, root); put(root, '가.md', '감시 직전의 변경'); assert.ok(await until(() => note('가').content === '감시 직전의 변경', 3000));
});
// ── M7, M8, M9 ─────────────────────────────────────────────────────────────
test('M7: a byte order mark or half an emoji in one note does not stop the conversion', t => {
  const dir = tempFolder(t), json = path.join(dir, 'v.json'), target = path.join(dir, '새');
  fs.writeFileSync(json, JSON.stringify({ folders: [], notes: [make('a', '가', '\ufeff본문'), make('b', '나', '깨진 \ud83d 글'), make('c', '다\ud83d', '셋', { tags: ['태그\ud83d'] }), make('d', '라', '넷 😀')] }));
  const result = convertJsonVault(json, target); assert.equal(result.notes, 4); assert.equal(result.cleaned, 3); assert.equal(get(target, '가.md'), '본문'); assert.equal(get(target, '나.md'), '깨진 \ufffd 글'); assert.equal(get(target, '라.md'), '넷 😀');
});
test('M8: a tags property in a form we do not understand stays as it is and no tag is lost', () => {
  for (const front of ['tags: [가,\n  나]', 'tags: # 주석\n  - 가', 'tags:\n  - 가 # 주석', 'tags: |\n  가', '"tags": [가]', 'tags: &a [가]', 'tags:\n  가: 1']) {
    const text = `---\n${front}\nb: 2\n---\n본문`, next = addTags(text, ['새 것', '다']); assert.ok(next.includes(front + '\n'), front); assert.ok(next.endsWith('b: 2\nfolio-tags:\n  - "새 것"\n  - 다\n---\n본문'), next); assert.ok(info(make('x', 'x', next)).tagKeys.includes('다')); assert.ok(frontmatter(next).props.some(([key]) => key === 'b'));
  }
  assert.equal(addTags('---\ntags:\n- "a b"\n- 가\n---\n', ['다']), '---\ntags:\n- "a b"\n- 가\n- 다\n---\n'); assert.equal(addTags('---\ntags: 가, 나\n---\n', ['다']), '---\ntags:\n  - 가\n  - 나\n  - 다\n---\n');
});
test('M9: many notes with the same title are planned quickly and links still lead to the right one', () => {
  const notes = Array.from({ length: 6000 }, (_, i) => make('n' + i, i % 12 ? '노트 ' + i : '회의', `[[노트 ${i + 1}]] [[회의]] [[a:b/제목?|이름]]`, { folder: i % 12 ? '' : 'f' + i })); notes.push(make('q', '제목?', '', { folder: 'a:b' }), make('r', '회의', '[[회의]]'));
  notes.slice(0, 500).forEach(note => { note.folder = ''; if (note.title === '회의') return; note.title = '같음'; });
  const start = performance.now(), plan = planConversion({ notes, folders: [] }), time = performance.now() - start;
  assert.ok(time < 5000, `${Math.round(time)} ms`); assert.ok(plan.files[1000].text.endsWith('[[a-b/제목-|이름]]')); assert.equal(new Set(plan.files.map(file => file.path)).size, notes.length);
});
// ── Smaller ones ───────────────────────────────────────────────────────────
test('a file that is written again keeps its line endings and byte order mark', async t => {
  const root = tempFolder(t); put(root, '가.md', '\ufeff하나\r\n둘'); const { store, note } = await openStore(t, root); store.edit(note('가'), '하나\n둘\n셋'); fs.unlinkSync(path.join(root, '가.md')); await store.flush(); assert.equal(get(root, '가.md'), '\ufeff하나\r\n둘\r\n셋');
});
test('a heading with a very long run of spaces is read quickly', () => {
  const start = performance.now(); assert.deepEqual(info(make('a', 'a', '# 제목' + ' '.repeat(40_000) + 'x\n## 둘 ##  \n# 가 #나')).headings.map(h => h.text.replace(/ +/g, ' ')), ['제목 x', '둘', '가 #나']); assert.ok(performance.now() - start < 500);
});
test('a note that includes itself many times still has a preview', () => {
  const self = '![[나]]\n\n'.repeat(300), other = '![[가]]\n\n'.repeat(300); const html = markdown(self, { lookup: target => ({ content: target === '나' ? self : other }) }); assert.ok(html.includes('나')); assert.ok(html.length < 5e6);
});
// ── Checks that no test noticed when they were removed ─────────────────────
test('guard: a change that arrives while the new file is being prepared is not overwritten', async t => {
  const root = tempFolder(t); put(root, '가.md', body); const { store, note, vault } = await openStore(t, root), fill = vault.fill; let once = true;
  vault.fill = (...args) => { fill.apply(vault, args); if (once) { once = false; put(root, '가.md', body + '\n밖'); } }; store.edit(note('가'), '안 ' + body); const hash = store.record(note('가')).hash;
  assert.ok(vault.save('가.md', '안 ' + body, hash).conflict); assert.equal(get(root, '가.md'), body + '\n밖'); await store.flush(); assert.equal(get(root, '가.md'), '안 ' + body + '\n밖');
});
test('guard: a note that changed outside is not moved to the trash', async t => {
  const root = tempFolder(t); put(root, '가.md', '1'); const { store, note } = await openStore(t, root); put(root, '가.md', '밖에서 바뀜'); await assert.rejects(store.trash(note('가')), /방금 다른 앱에서/); assert.equal(get(root, '가.md'), '밖에서 바뀜'); assert.equal(note('가').content, '밖에서 바뀜');
});
test('guard: unsaved text is copied when the note becomes unreadable', async t => {
  const root = tempFolder(t); put(root, '가.md', '1'); const { store, note } = await openStore(t, root); store.edit(note('가'), '저장 전'); put(root, '가.md', BROKEN); await store.flush(); assert.ok(note('가').readonly); assert.ok(allText(root).includes('저장 전')); assert.deepEqual([...fs.readFileSync(path.join(root, '가.md'))], [...BROKEN]);
});
test('guard: recovery keeps both texts when the same line changed', async t => {
  const root = tempFolder(t); put(root, '가.md', '밖'); await openStore(t, root, { journal: memory([{ path: '가.md', base: '처음', text: '안' }]) }); const text = allText(root); assert.ok(text.includes('밖') && text.includes('안')); assert.equal(files(root).length, 2);
});
