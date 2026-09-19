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
