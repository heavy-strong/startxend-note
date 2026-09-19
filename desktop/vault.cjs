const fs = require('node:fs');
const path = require('node:path');
const { createHash, randomUUID } = require('node:crypto');

const MAX_BYTES = 20 * 1024 * 1024;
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

class VaultFile {
  constructor(directory) {
    this.directory = directory;
    this.file = path.join(directory, 'folio-vault.json');
  }
  readRaw() {
    try {
      if (fs.statSync(this.file).size > MAX_BYTES) throw new Error('보관함이 20MB 제한을 초과했습니다.');
      return fs.readFileSync(this.file, 'utf8');
    } catch (error) { if (error.code === 'ENOENT') return null; throw error; }
  }
  load() {
    const raw = this.readRaw();
    return { vault: raw === null ? null : validateVault(JSON.parse(raw)), revision: revision(raw), path: this.file };
  }
  save(vault, expectedRevision) {
    validateVault(vault);
    const next = JSON.stringify(vault, null, 2);
    if (Buffer.byteLength(next) > MAX_BYTES) throw new Error('보관함이 20MB 제한을 초과했습니다. JSON으로 백업해 주세요.');
    fs.mkdirSync(this.directory, { recursive: true });
    // All app windows share one main process; reject modifications made outside it.
    const current = this.readRaw();
    if (revision(current) !== expectedRevision) throw new Error('보관함이 다른 곳에서 변경되었습니다. 현재 내용을 백업한 뒤 앱을 다시 열어 주세요.');
    if (current !== null) validateVault(JSON.parse(current));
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
    return { revision: revision(next) };
  }
}
module.exports = { VaultFile, validateVault };
