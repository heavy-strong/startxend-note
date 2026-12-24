const fs = require('node:fs');
const path = require('node:path');
const { createHash, randomUUID } = require('node:crypto');

const MAX_BYTES = 200 * 1024 * 1024;
const BACKUPS_KEPT = 14;
const revision = data => data === null ? null : createHash('sha256').update(data).digest('hex');

function validateVault(vault) {
  if (!vault || !Array.isArray(vault.notes) || !Array.isArray(vault.folders)
    || !vault.folders.every(folder => typeof folder === 'string')
    || !vault.notes.every(note => note && typeof note.id === 'string'
      && /^[a-zA-Z0-9_-]{1,128}$/.test(note.id) && typeof note.title === 'string'
      && typeof note.content === 'string' && typeof note.folder === 'string'
      && Array.isArray(note.tags) && note.tags.every(tag => typeof tag === 'string')
      && Number.isFinite(note.created) && Number.isFinite(note.updated))
    || new Set(vault.notes.map(note => note.id)).size !== vault.notes.length) {
    throw new Error('올바른 Folio 보관함 형식이 아닙니다.');
  }
  return vault;
}

function applyPatch(vault, patch) {
  if (!patch || !Array.isArray(patch.notes) || !Array.isArray(patch.removed)) throw new Error('올바른 저장 요청이 아닙니다.');
  const changed = new Map(patch.notes.map(note => [note?.id, note]));
  const removed = new Set(patch.removed);
  const notes = [];
  for (const note of vault?.notes ?? []) {
    if (removed.has(note.id)) continue;
    notes.push(changed.get(note.id) ?? note);
    changed.delete(note.id);
  }
  return { ...vault, notes: [...changed.values(), ...notes], folders: patch.folders ?? vault?.folders ?? [] };
}

const localDay = date => `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;

class VaultFile {
  constructor(directory, { now = () => new Date() } = {}) {
    this.directory = directory;
    this.file = path.join(directory, 'folio-vault.json');
    this.backups = path.join(directory, 'Backups');
    this.now = now;
    this.known = null; // { vault, revision, stamp } as last read or written here
  }
  stamp() {
    try { const s = fs.statSync(this.file, { bigint: true }); return `${s.ino}:${s.size}:${s.mtimeNs}:${s.ctimeNs}`; }
    catch (error) { if (error.code === 'ENOENT') return null; throw error; }
  }
  readRaw() {
    try {
      if (fs.statSync(this.file).size > MAX_BYTES) throw new Error('보관함이 200MB 제한을 초과했습니다.');
      const data = fs.readFileSync(this.file);
      // Some editors re-save UTF-8 with a BOM or as UTF-16; the notes inside are still fine.
      const encoding = data[0] === 0xff && data[1] === 0xfe ? 'utf-16le' : data[0] === 0xfe && data[1] === 0xff ? 'utf-16be' : 'utf-8';
      return new TextDecoder(encoding, { fatal: true }).decode(data);
    } catch (error) { if (error.code === 'ENOENT') return null; throw error; }
  }
  load() {
    this.known = null;
    const stamp = this.stamp();
    const raw = this.readRaw();
    let vault = null;
    if (raw !== null) {
      try { vault = validateVault(JSON.parse(raw)); }
      catch (error) { throw new Error(`보관함 파일을 읽지 못했습니다. 원본은 그대로 두었습니다. ${this.backups} 폴더의 날짜별 백업을 확인해 주세요. (${error.message})`); }
    }
    this.known = { vault, revision: revision(raw), stamp };
    return { vault, revision: this.known.revision, path: this.file };
  }
  /** The vault on disk if it still is what the caller last saw, otherwise null. */
  current(expectedRevision) {
    // Re-reading a large file for every save is slow, so trust an unchanged inode, size and time.
    if (!this.known || this.known.stamp !== this.stamp()) this.load();
    return this.known.revision === expectedRevision ? this.known : null;
  }
  savePatch(patch, expectedRevision) {
    const current = this.current(expectedRevision);
    if (!current) return { conflict: true };
    return this.write(applyPatch(current.vault, patch));
  }
  save(vault, expectedRevision) {
    if (!this.current(expectedRevision)) throw new Error('보관함이 다른 곳에서 변경되었습니다. 현재 내용을 백업한 뒤 앱을 다시 열어 주세요.');
    return this.write(vault);
  }
  write(vault) {
    validateVault(vault);
    const next = JSON.stringify(vault, null, 2);
    if (Buffer.byteLength(next) > MAX_BYTES) throw new Error('보관함이 200MB 제한을 초과했습니다. JSON으로 백업해 주세요.');
    fs.mkdirSync(this.directory, { recursive: true });
    this.backup();
    const temp = `${this.file}.${randomUUID()}.tmp`;
    let fd;
    try {
      fd = fs.openSync(temp, 'wx', 0o600);
      fs.writeFileSync(fd, next, 'utf8');
      fs.fsyncSync(fd);
      fs.closeSync(fd); fd = undefined;
      fs.renameSync(temp, this.file);
    } finally {
      if (fd !== undefined) fs.closeSync(fd);
      if (fs.existsSync(temp)) fs.unlinkSync(temp);
    }
    this.known = { vault, revision: revision(next), stamp: this.stamp() };
    return { revision: this.known.revision };
  }
  /** Keep the file as it was before the first change of each day. */
  backup() {
    const target = path.join(this.backups, `folio-vault-${localDay(this.now())}.json`);
    try {
      if (!fs.existsSync(this.file) || fs.existsSync(target)) return;
      fs.mkdirSync(this.backups, { recursive: true, mode: 0o700 });
      const temp = `${target}.tmp`;
      fs.copyFileSync(this.file, temp);
      fs.renameSync(temp, target);
      const old = fs.readdirSync(this.backups).filter(name => /^folio-vault-\d{4}-\d{2}-\d{2}\.json$/.test(name)).sort().slice(0, -BACKUPS_KEPT);
      for (const name of old) fs.unlinkSync(path.join(this.backups, name));
    } catch (error) { console.error('Folio backup failed:', error.message); } // Saving the note matters more.
  }
}
module.exports = { VaultFile, validateVault, applyPatch };
