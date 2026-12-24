const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { VaultFile } = require('../vault.cjs');
function fixture(t) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'folio-vault-test-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  return new VaultFile(directory);
}
const sample = () => ({ notes: [{ id: 'test-id', title: '한글 노트', content: '[[다른 노트|링크]]', folder: '일상', tags: ['태그'], created: 1, updated: 2 }], folders: ['일상'] });
test('new vault starts empty and saves/reloads UTF-8', t => {
  const file = fixture(t); const initial = file.load();
  assert.equal(initial.vault, null);
  const saved = file.save(sample(), initial.revision);
  assert.deepEqual(file.load().vault, sample());
  assert.equal(file.load().revision, saved.revision);
});
test('external edit is rejected without overwriting disk', t => {
  const file = fixture(t); const { revision } = file.save(sample(), null);
  const external = sample(); external.notes[0].title = '다른 앱 변경';
  const text = JSON.stringify(external); fs.writeFileSync(file.file, text);
  assert.throws(() => file.save(sample(), revision), /다른 곳/);
  assert.equal(fs.readFileSync(file.file, 'utf8'), text);
});
test('corrupted file cannot be overwritten', t => {
  const file = fixture(t); fs.writeFileSync(file.file, 'broken');
  assert.throws(() => file.load());
  assert.throws(() => file.save(sample(), null));
  assert.equal(fs.readFileSync(file.file, 'utf8'), 'broken');
});
test('rejects HTML attribute injection through note IDs', t => {
  const file = fixture(t); const vault = sample(); vault.notes[0].id = '" onclick="alert(1)';
  assert.throws(() => file.save(vault, null));
  assert.equal(fs.existsSync(file.file), false);
});
test('duplicate IDs and invalid timestamps are rejected', t => {
  const file = fixture(t); const vault = sample(); vault.notes.push({ ...vault.notes[0] });
  assert.throws(() => file.save(vault, null));
  vault.notes.pop(); vault.notes[0].updated = NaN;
  assert.throws(() => file.save(vault, null));
});
test('native metadata survives a desktop round trip', t => {
  const file = fixture(t); const vault = sample();
  vault.notes[0].attachments = [{ filename: 'uuid.pdf', name: 'paper.pdf' }];
  vault.notes[0].canvasX = 500;
  file.save(vault, null);
  assert.deepEqual(file.load().vault, vault);
});
test('stale revision cannot save after a successful write', t => {
  const file = fixture(t); file.save(sample(), null);
  assert.throws(() => file.save(sample(), null), /다른 곳/);
  assert.equal(fs.readdirSync(file.directory).filter(name => name.endsWith('.tmp')).length, 0);
});
const patchOf = (...notes) => ({ notes, removed: [], folders: null });
test('a patch changes only its notes and keeps unknown fields', t => {
  const file = fixture(t); const vault = sample(); vault.revision = 'native'; vault.notes.push({ ...vault.notes[0], id: 'other', canvasX: 3 });
  const { revision } = file.save(vault, null);
  assert.ok(file.savePatch(patchOf({ ...vault.notes[0], content: '바뀜' }), revision).revision);
  const saved = new VaultFile(file.directory).load().vault;
  assert.equal(saved.revision, 'native'); assert.equal(saved.notes[0].content, '바뀜'); assert.deepEqual(saved.notes[1], vault.notes[1]);
});
test('a patch on a changed file reports a conflict and writes nothing', t => {
  const file = fixture(t); const { revision } = file.save(sample(), null);
  const text = JSON.stringify({ notes: [], folders: [] }); fs.writeFileSync(file.file, text);
  assert.deepEqual(file.savePatch(patchOf(sample().notes[0]), revision), { conflict: true });
  assert.equal(fs.readFileSync(file.file, 'utf8'), text);
});
test('a patch with an unsafe ID is rejected', t => {
  const file = fixture(t); const { revision } = file.save(sample(), null);
  assert.throws(() => file.savePatch(patchOf({ ...sample().notes[0], id: '"><img>' }), revision));
});
test('files re-saved with a BOM or as UTF-16 still open', t => {
  const file = fixture(t); const text = JSON.stringify(sample());
  for (const data of [Buffer.from('\ufeff' + text), Buffer.from('\ufeff' + text, 'utf16le')]) {
    fs.writeFileSync(file.file, data); assert.deepEqual(file.load().vault, sample());
  }
});
test('the state before the first change of each day is kept for 14 days', t => {
  const directory = fixture(t).directory; let day = 1;
  const file = new VaultFile(directory, { now: () => new Date(2026, 0, day) });
  let { revision } = file.save(sample(), null);
  for (day = 2; day <= 20; day++) for (const edit of ['a', 'b']) ({ revision } = file.savePatch(patchOf({ ...sample().notes[0], content: day + edit }), revision));
  const names = fs.readdirSync(file.backups).sort();
  assert.equal(names.length, 14); assert.equal(names.at(-1), 'folio-vault-2026-01-20.json');
  assert.equal(JSON.parse(fs.readFileSync(path.join(file.backups, names.at(-1)))).notes[0].content, '19b');
});
test('5,000 Korean notes over the old 20 MB limit save and reload', t => {
  const file = fixture(t); const body = '한글 본문 [[노트 1]] '.repeat(170);
  const vault = { folders: [], notes: Array.from({ length: 5000 }, (_, i) => ({ ...sample().notes[0], id: 'n' + i, title: '노트 ' + i, content: body })) };
  const { revision } = file.save(vault, null);
  assert.ok(fs.statSync(file.file).size > 20 * 1024 * 1024);
  const start = performance.now(); file.savePatch(patchOf({ ...vault.notes[7], content: '수정' }), revision);
  assert.ok(performance.now() - start < 2000);
  assert.equal(new VaultFile(file.directory).load().vault.notes[7].content, '수정');
});
