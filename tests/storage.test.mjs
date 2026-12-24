import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

const make = (id, content, extra = {}) => ({ id, title: id, content, folder: '', tags: [], created: 1, updated: 2, ...extra });
const vaultOf = (...notes) => ({ notes, folders: [] });
const clone = value => structuredClone(value);

/** A fake disk behind the desktop bridge. Each setup() is one app launch. */
function machine(initial = null) {
  const disk = { vault: clone(initial), revision: initial ? 1 : null, writes: 0, fail: null, gate: null };
  const values = new Map();
  let quota = Infinity;
  globalThis.localStorage = {
    getItem: key => values.get(key) ?? null,
    setItem: (key, value) => { if (value.length > quota) throw Error('QuotaExceededError'); values.set(key, value); },
    removeItem: key => values.delete(key),
  };
  return { disk, values, setQuota: value => { quota = value; }, async launch() {
    const ui = { closed: 0, cancelled: [], statuses: [], conflicts: [] };
    let close;
    globalThis.window = { folioDesktop: {
      loadVault: async () => ({ vault: clone(disk.vault), revision: disk.revision, path: '/test/folio-vault.json' }),
      savePatch: async (patch, expected) => {
        patch = clone(patch);
        if (disk.gate) await disk.gate;
        if (disk.fail) throw Error(disk.fail);
        if (expected !== disk.revision) return { conflict: true };
        const notes = new Map((disk.vault?.notes ?? []).map(n => [n.id, n]));
        patch.removed.forEach(id => notes.delete(id)); patch.notes.forEach(n => notes.set(n.id, n));
        disk.vault = { notes: [...notes.values()], folders: patch.folders ?? disk.vault?.folders ?? [] };
        disk.writes++; disk.revision = (disk.revision ?? 0) + 1;
        return { revision: disk.revision };
      },
      onCloseRequested: callback => { close = callback; }, readyToClose: () => { ui.closed++; }, cancelClose: message => { ui.cancelled.push(message); },
    } };
    const adapter = await import(`../storage.js?test=${crypto.randomUUID()}`);
    adapter.onStorage({ status: kind => ui.statuses.push(kind), merged: count => ui.conflicts.push(count) });
    return { adapter, ui, close: () => close() };
  } };
}
const content = (disk, id) => disk.vault.notes.find(n => n.id === id)?.content;

test('rapid edits become one write with the newest text and leave no journal', async () => {
  const pc = machine(vaultOf(make('a', '')));
  const { adapter } = await pc.launch(); const { vault } = await adapter.loadVault();
  for (const text of ['한', '한글', '한글 노트']) { vault.notes[0].content = text; adapter.saveVault(vault); }
  await adapter.flushVault();
  assert.equal(pc.disk.writes, 1); assert.equal(content(pc.disk, 'a'), '한글 노트'); assert.equal(pc.values.size, 0);
});
test('typing during a slow write is saved too, and closing waits for it', async () => {
  const pc = machine(vaultOf(make('a', '')));
  const { adapter, ui, close } = await pc.launch(); const { vault } = await adapter.loadVault();
  let release; pc.disk.gate = new Promise(resolve => { release = resolve; });
  vault.notes[0].content = 'first'; adapter.saveVault(vault); const closing = close();
  vault.notes[0].content = 'second'; adapter.saveVault(vault);
  await Promise.resolve(); assert.equal(ui.closed, 0);
  release(); await closing;
  assert.equal(ui.closed, 1); assert.equal(content(pc.disk, 'a'), 'second');
});
test('a failed save does not block later saves', async () => {
  const pc = machine(vaultOf(make('a', '')));
  const { adapter, ui, close } = await pc.launch(); const { vault } = await adapter.loadVault();
  pc.disk.fail = 'disk full'; vault.notes[0].content = 'keep me'; adapter.saveVault(vault);
  await close(); assert.equal(ui.closed, 0); assert.deepEqual(ui.cancelled, ['disk full']);
  assert.equal(ui.statuses.at(-1), 'error'); assert.equal(adapter.hasUnsaved(), true);
  pc.disk.fail = null; await close();
  assert.equal(ui.closed, 1); assert.equal(content(pc.disk, 'a'), 'keep me'); assert.equal(adapter.hasUnsaved(), false);
});
test('edits left by a crash are restored on the next launch', async () => {
  const pc = machine(vaultOf(make('a', 'old'), make('b', 'other')));
  const first = await pc.launch(); const { vault } = await first.adapter.loadVault();
  pc.disk.fail = 'killed'; vault.notes[0].content = '복구할 글'; first.adapter.saveVault(vault);
  await assert.rejects(first.adapter.flushVault());
  pc.disk.fail = null;
  const second = await pc.launch(); const loaded = await second.adapter.loadVault();
  assert.equal(loaded.recovered, 1); assert.equal(loaded.vault.notes.length, 2);
  await second.adapter.flushVault();
  assert.equal(content(pc.disk, 'a'), '복구할 글'); assert.equal(content(pc.disk, 'b'), 'other'); assert.equal(pc.values.size, 0);
});
test('the recovery copy of the previous version is adopted without losing the disk version', async () => {
  const pc = machine(vaultOf(make('a', 'disk')));
  pc.values.set('folio-desktop-recovery-v1', JSON.stringify({ serialized: JSON.stringify(vaultOf(make('a', 'pending'))) }));
  const { adapter } = await pc.launch(); await adapter.loadVault(); await adapter.flushVault();
  assert.deepEqual(pc.disk.vault.notes.map(n => n.content).sort(), ['disk', 'pending']); assert.equal(pc.values.size, 0);
});
test('an unreadable journal is set aside and does not block the vault', async () => {
  const pc = machine(vaultOf(make('a', 'x'))); pc.values.set('folio-journal-v2', '{broken');
  const { adapter } = await pc.launch(); assert.equal((await adapter.loadVault()).vault.notes.length, 1);
  assert.equal(pc.values.get('folio-journal-v2-unreadable'), '{broken');
});
test('a journal over the quota does not stop the disk write', async () => {
  const pc = machine(); pc.setQuota(1000);
  const { adapter } = await pc.launch(); await adapter.loadVault();
  adapter.saveVault(vaultOf(make('big', '가'.repeat(5000)))); await adapter.flushVault();
  assert.equal(content(pc.disk, 'big').length, 5000);
});
test('external edits to other notes are merged', async () => {
  const pc = machine(vaultOf(make('a', '1'), make('b', '1')));
  const { adapter, ui } = await pc.launch(); const { vault } = await adapter.loadVault();
  pc.disk.vault.notes[1].content = '외부'; pc.disk.vault.notes.push(make('c', '외부 새 노트')); pc.disk.revision++;
  vault.notes[0].content = '내 편집'; adapter.saveVault(vault); await adapter.flushVault();
  assert.deepEqual(['a', 'b', 'c'].map(id => content(pc.disk, id)), ['내 편집', '외부', '외부 새 노트']);
  assert.equal(vault.notes.length, 3); assert.deepEqual(ui.conflicts, [0]);
});
test('when both sides edit one note, both versions are kept', async () => {
  const pc = machine(vaultOf(make('a', '원본')));
  const { adapter, ui } = await pc.launch(); const { vault } = await adapter.loadVault();
  pc.disk.vault.notes[0].content = '외부'; pc.disk.revision++;
  vault.notes[0].content = '내 편집'; adapter.saveVault(vault); await adapter.flushVault();
  assert.equal(content(pc.disk, 'a'), '내 편집'); assert.equal(pc.disk.vault.notes.length, 2);
  assert.ok(pc.disk.vault.notes.some(n => n.content === '외부' && n.title.includes('충돌 사본'))); assert.deepEqual(ui.conflicts, [1]);
});
test('a note purged here but edited elsewhere survives', async () => {
  const pc = machine(vaultOf(make('a', '1'), make('b', '1')));
  const { adapter } = await pc.launch(); const { vault } = await adapter.loadVault();
  pc.disk.vault.notes[0].content = '외부'; pc.disk.revision++;
  vault.notes = vault.notes.filter(n => n.id === 'b'); adapter.saveVault(vault); await adapter.flushVault();
  assert.equal(content(pc.disk, 'a'), '외부');
});
test('web: two tabs merge instead of losing the second one', async () => {
  machine(); globalThis.window = {};
  const tab = async () => { const adapter = await import(`../storage.js?web=${crypto.randomUUID()}`); return { adapter, ...(await adapter.loadVault()) }; };
  localStorage.setItem('folio-vault-v1', JSON.stringify(vaultOf(make('a', ''), make('b', ''))));
  const one = await tab(), two = await tab();
  one.vault.notes[0].content = '탭 1'; one.adapter.saveVault(one.vault); await one.adapter.flushVault();
  two.vault.notes[1].content = '탭 2'; two.adapter.saveVault(two.vault); await two.adapter.flushVault();
  assert.deepEqual(JSON.parse(localStorage.getItem('folio-vault-v1')).notes.map(n => n.content), ['탭 1', '탭 2']);
});
test('a vault file that disappears while the app is open is written again with every note', async t => {
  const { VaultFile } = createRequire(import.meta.url)('../desktop/vault.cjs');
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'folio-missing-')); t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  machine(); const file = new VaultFile(directory); file.save({ notes: Array.from({ length: 100 }, (_, i) => make('n' + i, '글 ' + i)), folders: ['업무'] }, null);
  globalThis.window = { folioDesktop: { loadVault: async () => file.load(), savePatch: async (patch, revision) => file.savePatch(patch, revision), onCloseRequested() {} } };
  const adapter = await import(`../storage.js?missing=${crypto.randomUUID()}`); const { vault } = await adapter.loadVault();
  fs.renameSync(file.file, file.file + '.moved');
  vault.notes[3].content = '고친 글'; adapter.saveVault(vault); await adapter.flushVault();
  const disk = JSON.parse(fs.readFileSync(file.file, 'utf8'));
  assert.equal(vault.notes.length, 100); assert.equal(disk.notes.length, 100); assert.deepEqual(disk.folders, ['업무']); assert.equal(disk.notes.find(n => n.id === 'n3').content, '고친 글');
});
test('a journal older than the disk does not push the newer text into a copy', async () => {
  const pc = machine(vaultOf(make('a', '최신 글', { updated: 30 })));
  pc.values.set('folio-journal-v2', JSON.stringify({ base: [make('a', '처음', { updated: 10 })], patch: { notes: [make('a', '예전 글', { updated: 20 })], removed: [], folders: null } }));
  const { adapter } = await pc.launch(); const { vault } = await adapter.loadVault(); await adapter.flushVault();
  assert.equal(vault.notes.find(n => n.id === 'a').content, '최신 글'); assert.equal(content(pc.disk, 'a'), '최신 글');
  assert.ok(pc.disk.vault.notes.some(n => n.content === '예전 글' && n.title.includes('충돌 사본')));
});
test('the web vault is written again completely when its entry disappears', async () => {
  const values = new Map([['folio-vault-v1', JSON.stringify(vaultOf(make('a', '하나'), make('b', '둘')))]]);
  globalThis.window = {}; globalThis.localStorage = { getItem: key => values.get(key) ?? null, setItem: (key, value) => values.set(key, value), removeItem: key => values.delete(key) };
  const adapter = await import(`../storage.js?web=${crypto.randomUUID()}`); const { vault } = await adapter.loadVault();
  values.delete('folio-vault-v1'); vault.notes.find(n => n.id === 'a').content = '고침'; adapter.saveVault(vault); await adapter.flushVault();
  assert.equal(vault.notes.length, 2); assert.deepEqual(JSON.parse(values.get('folio-vault-v1')).notes.map(n => n.content).sort(), ['고침', '둘']);
});
