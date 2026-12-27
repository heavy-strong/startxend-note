import fs, { copyToReplace } from './fs.mjs'; // `copyFileSync` of Node.js can wait for ever.
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { claimsHuman } from '../notes.js';
import { decodeFile, encodeText } from '../shared/filetext.js';
import { holds, mergeGrowth, readGrowth } from '../shared/growth.js';
import { isHidden, pathKey, safeName, titleOf, folderOf, uniqueName } from '../shared/names.js';

const HISTORY_DAYS = 14;
const MAX_NOTE = 20 * 1024 * 1024;
const LATE_WRITE_MS = 1500, LATE_QUIET_MS = 100, LATE_TRIES = 10; // Then its writer had a second more to come to an end.
const EMPTY = createHash('sha256').digest('hex');
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const hashOf = bytes => createHash('sha256').update(bytes).digest('hex');
/** What a record describes: the text as the editor sees it, without BOM and with \n line breaks. */
export const textHash = text => createHash('sha256').update(text, 'utf8').digest('hex');
const noLinks = error => ['ENOTSUP', 'EOPNOTSUPP', 'EPERM', 'ENOSYS'].includes(error.code);
/** Give a file a new name without replacing anything. Some network and USB disks have no hard links. */
function moveNew(from, to) {
  try { fs.linkSync(from, to); fs.unlinkSync(from); }
  catch (error) {
    if (!noLinks(error)) throw error;
    if (fs.existsSync(to)) throw Object.assign(new Error('exists'), { code: 'EEXIST' });
    fs.renameSync(from, to);
  }
}
/** A new file, complete or not there at all: on a full disk an empty one would stay behind and look like a copy. */
function writeWhole(file, bytes) {
  try { fs.writeFileSync(file, bytes, { flag: 'wx', mode: 0o600 }); } catch (error) { if (error.code !== 'EEXIST') fs.rmSync(file, { force: true }); throw error; }
}
/**
 * A new file `<start><four hex digits><end>`. A number that is taken, also by another program at this
 * moment, is never written over: the next free one is used, and a long one if all of them are taken.
 */
function writeNumbered(start, end, bytes) {
  const first = parseInt(randomUUID().slice(0, 4), 16);
  for (let i = 0; ; i++) {
    const file = start + (i < 0x10000 ? ((first + i) % 0x10000).toString(16).padStart(4, '0') : randomUUID()) + end;
    try { writeWhole(file, bytes); return file; } catch (error) { if (error.code !== 'EEXIST') throw error; }
  }
}
const DRAFT_LIFE = 5000; // docs/drafts.md
const UNSAVED = '다른 앱에 저장하지 않은 글이 있는 노트입니다. 잠시 후 다시 시도해 주세요.';
const OWN_TEMP = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}(\.old)?$/;
const gone = error => ['ENOENT', 'ENOTDIR'].includes(error.code);
const madeAt = stat => Math.min(stat.birthtimeMs || stat.mtimeMs, stat.mtimeMs);
const localDay = (date = new Date()) => `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;

/**
 * A folder of Markdown files, possibly open in Obsidian at the same time.
 * Only `.md` files outside hidden folders are read or written. Folio's own data lives in `.folio/`.
 */
export class FolderVault {
  constructor(root, { onChange = () => {}, onError = () => {}, discard = file => fs.promises.rm(file) } = {}) {
    this.root = fs.realpathSync(root);
    if (!fs.statSync(this.root).isDirectory()) throw new Error('폴더가 아닙니다.');
    this.own = path.join(this.root, '.folio');
    this.temp = path.join(this.own, 'tmp');
    this.onChange = onChange; this.onError = onError; this.discard = discard;
    this.seq = 0; // Counts readings and writes, so that a report overtaken by a newer one can be recognised.
    this.known = new Map(); // relative path → { hash, ino, stamp }
    this.pending = new Set(); this.rescan = false; this.timer = null; this.working = null;
    this.records = new Map(); // relative path → hash of the record file we last read or wrote
    this.pendingRecords = new Set();
    this.growthSeen = new Map(); this.pendingGrowth = false; // name below `.folio/growth` → stamp of the file we last read or wrote
    this.late = new Map(); // links to replaced files that another program may still be writing
  }

  // ── Paths ────────────────────────────────────────────────────────────────
  /** Absolute path for a note. Refuses hidden folders and anything that leaves the vault. */
  file(rel) {
    if (typeof rel !== 'string' || !/\.md$/i.test(rel) || isHidden(rel)) throw new Error('노트 경로가 올바르지 않습니다.');
    return this.inside(rel);
  }
  inside(rel) {
    if (typeof rel !== 'string' || rel.includes('\0') || path.isAbsolute(rel) || rel.split('/').some(part => part === '..' || part === '.' || part === '')) throw new Error('보관함 밖의 경로는 사용할 수 없습니다.');
    const full = path.join(this.root, rel);
    let parent = path.dirname(full);
    while (!fs.existsSync(parent)) parent = path.dirname(parent);
    const real = fs.realpathSync(parent);
    if (real !== this.root && !real.startsWith(this.root + path.sep)) throw new Error('보관함 밖의 경로는 사용할 수 없습니다.');
    if (fs.lstatSync(full, { throwIfNoEntry: false })?.isSymbolicLink()) throw new Error('바로가기 파일은 편집할 수 없습니다.');
    return full;
  }
  /**
   * A folder of our own below `.folio`. A vault can come from anywhere, so a link in its place
   * is refused: otherwise we would write to, or clean up, a folder somewhere else.
   */
  ownFolder(...parts) {
    let dir = this.own;
    for (const part of ['', ...parts]) {
      dir = path.join(dir, part);
      if (!this.ownStat(dir)) try { fs.mkdirSync(dir, { mode: 0o700 }); } catch (error) { if (error.code !== 'EEXIST') throw error; } // Another program was faster.
      if (!fs.lstatSync(dir).isDirectory()) throw new Error('.folio 안에 폴더가 아닌 항목이 있습니다.');
    }
    return dir;
  }
  ownStat(file) {
    const stat = fs.lstatSync(file, { throwIfNoEntry: false });
    if (stat?.isSymbolicLink()) throw new Error(`이 폴더의 ${path.relative(this.root, file)} 항목이 다른 곳을 가리키는 바로가기라서 사용하지 않았습니다.`);
    return stat;
  }
  checkOwn() { if (this.ownStat(this.own)) for (const name of fs.readdirSync(this.own)) this.ownStat(path.join(this.own, name)); }

  // ── Authorship records (docs/authorship.md) ──────────────────────────────
  // The note itself comes first: a record that cannot be read or written is reported as `recordFailed`,
  // and never stops the note from being saved, renamed, trashed or restored.
  recordWork(work) { try { return work() ?? {}; } catch (error) { this.onError(error); return { recordFailed: error.message }; } }
  /** `.folio/authorship/<folder>/<title>.json`. A name that would become too long is shortened with a hash. */
  recordFile(rel, base = 'authorship') { return this.inside(path.join('.folio', base, this.recordName(rel))); }
  recordName(rel) {
    let name = path.basename(rel).replace(/\.md$/i, '') + '.json';
    if (Buffer.byteLength(name) > 255) name = [...name].slice(0, 40).join('') + '~' + textHash(pathKey(rel)).slice(0, 16) + '.json';
    return path.join(path.dirname(rel), name);
  }
  readJson(full, { strict = false } = {}) {
    try { const bytes = fs.readFileSync(full), value = JSON.parse(bytes); return value && typeof value === 'object' ? { value, hash: hashOf(bytes) } : null; }
    catch (error) { if (!gone(error) && !(error instanceof SyntaxError)) { if (strict) throw error; this.onError(error); } return null; }
  }
  writeJson(full, value) {
    const bytes = JSON.stringify(value), temp = path.join(this.ownFolder('tmp'), randomUUID());
    fs.mkdirSync(path.dirname(full), { recursive: true, mode: 0o700 });
    try { fs.writeFileSync(temp, bytes, { flag: 'wx', mode: 0o600 }); fs.renameSync(temp, full); } finally { fs.rmSync(temp, { force: true }); }
    return hashOf(bytes);
  }
  /** A record somebody else wrote since we last looked, or null. */
  newRecord(rel) {
    const found = this.readJson(this.recordFile(rel), { strict: true }); // Never replace a record that is there but cannot be read.
    if (!found || found.hash === this.records.get(rel)) return null;
    this.records.set(rel, found.hash);
    return found.value;
  }
  /** Store the record of a note. Another writer's newer record is returned instead of being replaced. */
  saveRecord(rel, record) {
    if (!fs.existsSync(this.file(rel))) return { missing: true };
    return this.recordWork(() => {
      const foreign = this.newRecord(rel);
      if (foreign) return { record: foreign };
      this.writeRecord(rel, record);
    });
  }
  fileRecord({ version, ...rest }) { return { version, hash: textHash(rest.text), ...rest }; }
  writeRecord(rel, record) { this.records.set(rel, this.writeJson(this.recordFile(rel), this.fileRecord(record))); this.recordWork(() => this.watchRecords()); }
  moveRecord(from, to) {
    const old = this.recordFile(from);
    if (!fs.existsSync(old)) return;
    const next = this.recordFile(to);
    fs.mkdirSync(path.dirname(next), { recursive: true, mode: 0o700 }); fs.renameSync(old, next);
    this.records.set(to, this.records.get(from)); this.records.delete(from); this.recordWork(() => this.watchRecords());
  }
  /**
   * Hashes of the notes that said `authorship: human` when this folder was opened for the first time. The
   * list is never written again: text added since then would get in. Without the list there is no hint.
   */
  markFirst(notes) {
    const human = notes.filter(note => !note.readonly && claimsHuman(note.text)).map(note => [note, textHash(note.text)]);
    if (this.isNew()) try { this.writeJson(this.inside('.folio/first-seen.json'), { version: 1, hashes: [...new Set(human.map(([, hash]) => hash))].sort() }); } finally { this.markOpened(); }
    else if (!this.ownStat(path.join(this.own, 'opened'))) this.markOpened();
    const hashes = this.firstSeen();
    for (const [note, hash] of human) if (hashes.has(hash)) note.first = true;
  }
  /** Stays when the list is lost, so that a later one never takes its place. */
  markOpened() { this.ownFolder(); fs.writeFileSync(path.join(this.own, 'opened'), '', { flag: 'a', mode: 0o600 }); }
  /** Was this folder never opened with authorship before? */
  isNew() { return !this.ownStat(path.join(this.own, 'opened')) && !this.ownStat(path.join(this.own, 'first-seen.json')) && !this.ownStat(path.join(this.own, 'authorship')); }
  firstSeen() { const list = this.readJson(this.inside('.folio/first-seen.json'))?.value; return new Set(list?.version === 1 && Array.isArray(list.hashes) ? list.hashes : []); }
  /** Give each note its record. A record whose note was renamed while Folio was closed is found by its text. */
  async attachRecords(notes) {
    const top = path.join(this.own, 'authorship');
    if (!fs.existsSync(top)) return;
    const left = new Set((await fs.promises.readdir(top, { recursive: true })).filter(name => name.endsWith('.json')).map(name => name.split(path.sep).join('/'))), keys = new Map([...left].map(name => [pathKey(name), name])), without = [];
    for (const note of notes) this.recordWork(() => {
      if (note.readonly) return;
      const file = this.recordFile(note.path);
      const name = path.relative(top, file).split(path.sep).join('/');
      // The name on disk can differ in case or Unicode form; where the disk minds that, it is another note's.
      if (!left.delete(name) && !(keys.has(pathKey(name)) && fs.existsSync(file) && left.delete(keys.get(pathKey(name))))) { without.push(note); return; }
      const found = this.readJson(file);
      if (!found) { note.record = {}; return; } // Damaged: known to exist, but says nothing.
      this.records.set(note.path, found.hash);
      note.record = found.value;
      if (found.value.hash === textHash(note.text)) delete note.record.text; // The page has it already.
    });
    if (!left.size || !without.length) return;
    const orphans = new Map();
    for (const name of await fs.promises.readdir(top, { recursive: true })) if (left.has(name.split(path.sep).join('/'))) { const found = this.readJson(path.join(top, name)); if (found?.value.hash) orphans.set(found.value.hash, { name, ...found }); }
    for (const note of without) {
      const hash = textHash(note.text), found = note.text && orphans.get(hash);
      if (!found) continue;
      orphans.delete(hash);
      const target = this.recordFile(note.path);
      fs.mkdirSync(path.dirname(target), { recursive: true, mode: 0o700 }); fs.renameSync(path.join(top, found.name), target);
      this.records.set(note.path, found.hash); note.record = found.value; delete note.record.text;
    }
  }
  /** Records whose note is gone, by the hash of their text: the note may have been renamed while no app was open. */
  orphanRecords() {
    const top = path.join(this.own, 'authorship'), found = new Map(); if (!this.ownStat(top)) return found;
    for (const name of fs.readdirSync(top, { recursive: true })) {
      // A shortened name does not tell which note it belongs to, so that one may still be there.
      if (!name.endsWith('.json') || /~[0-9a-f]{16}\.json$/.test(name) || fs.existsSync(path.join(this.root, name.slice(0, -5) + '.md'))) continue;
      const record = this.readJson(path.join(top, name))?.value; if (record?.text && record.hash === textHash(record.text)) found.set(record.hash, name);
    }
    return found;
  }
  adoptRecord(name, rel) { const from = this.inside(path.join('.folio/authorship', name)), to = this.recordFile(rel); fs.mkdirSync(path.dirname(to), { recursive: true, mode: 0o700 }); fs.renameSync(from, to); }
  /** The record kept with an earlier version, for a file that somebody put back from the history. */
  historyRecord(rel, text) {
    let days; try { days = fs.readdirSync(path.join(this.own, 'history')); } catch { return null; }
    const hash = textHash(text);
    for (const day of days.filter(name => /^\d{4}-\d{2}-\d{2}$/.test(name)).sort().reverse()) {
      const file = this.recordFile(rel, path.join('history', day)), start = path.basename(rel).replace(/\.md$/i, '') + ' (';
      let more = []; try { more = fs.readdirSync(path.dirname(file)).filter(name => name.startsWith(start) && name.endsWith('.json')).map(name => path.join(path.dirname(file), name)); } catch { /* no version of that day */ }
      for (const name of [file, ...more]) { const found = this.readJson(name); if (found?.value.hash === hash) return found.value; }
    }
    return null;
  }

  // ── Thoughts, checks and questions (docs/growth.md) ──────────────────────
  growthFile(rel) { return this.recordFile(rel, 'growth'); }
  growthNames() { const top = path.join(this.own, 'growth'); if (!this.ownStat(this.own) || !this.ownStat(top)) return []; return fs.readdirSync(top, { recursive: true, withFileTypes: true }).filter(item => item.isFile() && item.name.endsWith('.json')).map(item => path.relative(top, path.join(item.parentPath, item.name))); }
  noteGrowth(full) { this.growthSeen.set(path.relative(path.join(this.own, 'growth'), full), FolderVault.stamp(fs.statSync(full))); }
  /** The entries in a file, or null if there is none. A file that is there but cannot be understood is an error. */
  loadGrowth(full) {
    if (!fs.existsSync(full)) return null;
    this.noteGrowth(full); // Before reading: a change in between is then noticed.
    const value = readGrowth(this.readJson(full, { strict: true })?.value);
    if (!value) throw new Error(`${path.relative(this.root, full)} 파일을 읽을 수 없어 그대로 두었습니다.`);
    return value;
  }
  /** Add the caller's entries to those on disk. Returns everything that is there now. */
  saveGrowth(rel, value) {
    if (!fs.existsSync(this.file(rel))) return { missing: true };
    return this.recordWork(() => {
      const full = this.growthFile(rel), there = this.loadGrowth(full), growth = mergeGrowth(there, readGrowth(value));
      if (!holds(there, growth)) { this.writeJson(full, growth); this.noteGrowth(full); this.recordWork(() => this.watchRecords()); }
      return { growth };
    });
  }
  moveGrowth(from, to) {
    const old = this.growthFile(from); if (!fs.existsSync(old)) return;
    const next = this.growthFile(to), there = fs.statSync(next, { throwIfNoEntry: false }); if (there && there.ino !== fs.statSync(old).ino) this.asideGrowth(to);
    fs.mkdirSync(path.dirname(next), { recursive: true, mode: 0o700 }); fs.renameSync(old, next); this.noteGrowth(next);
  }
  /** Another note had this name before. Its file is kept, but not for the note that has the name now. */
  asideGrowth(rel) {
    const old = this.growthFile(rel); if (!fs.existsSync(old)) return;
    const stem = [...path.basename(old, '.json')]; while (Buffer.byteLength(stem.join('')) > 200) stem.pop();
    const next = path.join(path.dirname(old), `${stem.join('')}~before-${randomUUID().slice(0, 8)}.json`); moveNew(old, next); return path.relative(path.join(this.own, 'growth'), next);
  }
  /** Gives notes their entries. Returns `{ name, growth }` for files whose note is not in `known`. */
  attachGrowth(notes, known = notes.map(note => note.path)) {
    const left = new Map(this.growthNames().map(name => [pathKey(name), name])), lost = []; if (!left.size) return lost;
    const wanted = new Set(notes);
    for (const rel of known) left.delete(pathKey(this.recordName(rel)));
    for (const note of wanted) this.recordWork(() => { const growth = this.loadGrowth(this.growthFile(note.path)); if (growth) note.growth = growth; });
    for (const name of left.values()) this.recordWork(() => { const growth = this.loadGrowth(this.inside(path.join('.folio/growth', name))); if (growth) lost.push({ name, growth }); });
    return lost;
  }
  /** The page found out which note a file without one belongs to. */
  adoptGrowth(name, rel) {
    return this.recordWork(() => {
      const from = this.inside(path.join('.folio/growth', name)), growth = this.loadGrowth(from); if (!growth) return {};
      const saved = this.saveGrowth(rel, growth); if (saved.growth && from !== this.growthFile(rel)) fs.rmSync(from, { force: true });
      return saved;
    });
  }
  /** Files another program wrote since we last looked. */
  newGrowth() {
    const top = path.join(this.own, 'growth'), changed = new Set(this.growthNames().filter(name => { const stat = fs.statSync(path.join(top, name), { throwIfNoEntry: false }); return stat && this.growthSeen.get(name) !== FolderVault.stamp(stat); }).map(pathKey));
    if (!changed.size) return [];
    return [...this.known.keys()].filter(rel => changed.has(pathKey(this.recordName(rel)))).flatMap(rel => { const { growth } = this.recordWork(() => ({ growth: this.loadGrowth(this.growthFile(rel)) })); return growth ? [{ path: rel, growth }] : []; });
  }

  // ── Unsaved text in other programs (docs/drafts.md) ─────────────────────
  /** Does another program hold text for this note that is not in the file yet? */
  hasDraft(rel) {
    const dir = path.join(this.own, 'drafts'), key = pathKey(rel);
    let names; try { names = fs.readdirSync(dir).filter(name => name.endsWith('.json')); } catch { return false; }
    return names.some(name => {
      const value = this.readJson(path.join(dir, name))?.value, age = Date.now() - value?.time;
      // Not renewed for a few seconds: that program was closed or crashed.
      return value?.version === 1 && Math.abs(age) < DRAFT_LIFE && Array.isArray(value.notes) && value.notes.some(item => typeof item === 'string' && pathKey(item) === key);
    });
  }

  // ── Reading ──────────────────────────────────────────────────────────────
  static stamp(stat) { return `${stat.ino}:${stat.size}:${stat.mtimeMs}`; }
  readBytes(full) {
    try { const stat = fs.statSync(full); if (!stat.isFile()) return null; return { bytes: stat.size > MAX_NOTE ? null : fs.readFileSync(full), stat }; }
    catch (error) { if (gone(error)) return null; throw error; }
  }
  /** Obsidian empties a file before writing it. Give it a moment before believing an unexpected empty file. */
  readSettled(full, expected) {
    let found = this.readBytes(full);
    for (let i = 0; i < 4 && found?.stat.size === 0 && expected !== EMPTY; i++) { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 40); found = this.readBytes(full); }
    return found;
  }
  /**
   * The same, read to its end. Shorter than its size: once, because it is just being written; again and again, because it
   * cannot be read, as iCloud has done. A part of a text is no version of it, and what was not read must not be replaced.
   */
  readWhole(full, expected) {
    for (let i = 1; ; i++) {
      const found = this.readSettled(full, expected); if (!(found?.bytes?.length < found?.stat.size)) return found;
      if (i === 5) throw Object.assign(new Error('파일의 내용을 끝까지 읽지 못해서 저장하지 않았습니다.'), { code: 'EBUSY' });
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 10);
    }
  }
  describe(rel, bytes, stat) {
    const decoded = bytes && decodeFile(bytes);
    return {
      path: rel, title: titleOf(rel), folder: folderOf(rel), text: decoded?.text ?? '', hash: bytes ? hashOf(bytes) : FolderVault.stamp(stat),
      created: madeAt(stat), updated: stat.mtimeMs,
      // Byte order mark and line ending, for the case that the file has to be written again.
      format: decoded ? (decoded.raw.startsWith('\ufeff') ? '\ufeff' : '') + (decoded.raw.match(/\r\n?/)?.[0] ?? '') : '',
      readonly: decoded ? '' : bytes ? 'UTF-8이 아닌 파일이라 내용을 표시하거나 바꾸지 않습니다.' : '20MB가 넘는 파일이라 열지 않습니다.',
    };
  }
  unreadable(rel, error) { this.known.set(rel, { hash: '', ino: null, stamp: '' }); return { path: rel, title: titleOf(rel), folder: folderOf(rel), text: '', hash: '', created: 0, updated: 0, format: '', readonly: `읽지 못했습니다: ${error.message}` }; }
  remember(rel, file, stat) { this.known.set(rel, { hash: file.hash, ino: stat.ino, stamp: FolderVault.stamp(stat) }); file.seq = ++this.seq; return file; }
  read(rel) { const found = this.readBytes(this.file(rel)); return found && this.remember(rel, this.describe(rel, found.bytes, found.stat), found.stat); }
  async list() {
    const files = [], folders = [];
    const walk = async (dir, prefix) => {
      let entries;
      try { entries = await fs.promises.readdir(dir, { withFileTypes: true }); } catch (error) { if (gone(error) || error.code === 'EACCES') return; throw error; }
      await Promise.all(entries.map(async entry => {
        if (entry.name.startsWith('.')) return;
        const rel = prefix + entry.name;
        if (entry.isDirectory()) { folders.push(rel); await walk(path.join(dir, entry.name), rel + '/'); }
        else if (entry.isFile() && /\.md$/i.test(entry.name)) files.push(rel);
      }));
    };
    await walk(this.root, '');
    return { files: files.sort(), folders: folders.sort() };
  }
  /** Paths of everything that is not a note: pictures, PDF, tables. Asked for only when a note with links to files moves. `skipped`: a folder could not be read. */
  async others() {
    const found = []; let skipped = false;
    const walk = async (dir, prefix) => {
      let entries;
      try { entries = await fs.promises.readdir(dir, { withFileTypes: true }); } catch (error) { if (!prefix) throw error; skipped ||= !gone(error); return; }
      await Promise.all(entries.map(async entry => {
        if (entry.name.startsWith('.')) return;
        if (entry.isDirectory()) await walk(path.join(dir, entry.name), prefix + entry.name + '/'); else if (entry.isFile() && !/\.md$/i.test(entry.name)) found.push(prefix + entry.name);
      }));
    };
    await walk(this.root, ''); return { files: found.sort(), skipped };
  }
  async open() {
    this.checkOwn();
    this.cleanTemp();
    this.watch(); // Before reading, so that a change during the scan is noticed.
    const { files, folders } = await this.list();
    this.watchFolders(folders);
    const notes = await this.readNotes(files);
    this.recordWork(() => this.markFirst(notes));
    await this.attachRecords(notes).catch(error => this.onError(error));
    let lostGrowth = []; this.recordWork(() => { lostGrowth = this.attachGrowth(notes); });
    this.recordWork(() => this.watchRecords());
    this.ready = true;
    // macOS drops events for a short time after a watcher starts, so look once more.
    this.settling = setTimeout(() => { if (!this.closed) void this.refresh(); }, 1000);
    if (this.pending.size || this.rescan) this.schedule();
    return { root: this.root, name: path.basename(this.root), notes, folders, starred: this.readState().starred, trash: this.listTrash(), lostGrowth, links: this.readJson(path.join(this.own, 'links.json'))?.value };
  }
  async readNotes(files) {
    const notes = [];
    let next = 0;
    await Promise.all(Array.from({ length: 32 }, async () => {
      while (next < files.length) {
        const rel = files[next++];
        try {
          const full = path.join(this.root, rel), stat = await fs.promises.stat(full);
          const bytes = stat.size > MAX_NOTE ? null : await fs.promises.readFile(full);
          notes.push(this.remember(rel, this.describe(rel, bytes, stat), stat));
        } catch (error) { if (!gone(error)) notes.push(this.unreadable(rel, error)); }
      }
    }));
    return notes;
  }

  // ── Writing ──────────────────────────────────────────────────────────────
  /**
   * Replace a note only if the file still is what the caller last read (`baseHash`).
   * The new file is complete on disk before it takes the old one's place.
   */
  save(rel, text, baseHash, record = null) {
    const full = this.file(rel);
    if (this.hasDraft(rel)) return { busy: true };
    const current = this.readWhole(full, baseHash);
    if (!current) return { missing: true };
    const before = this.describe(rel, current.bytes, current.stat);
    if (before.hash !== baseHash) return { conflict: true, file: this.outside(rel, before, current) };
    if (before.readonly) throw new Error(before.readonly);
    const { raw } = decodeFile(current.bytes);
    const bytes = Buffer.from(encodeText(raw, text), 'utf8');
    if (bytes.equals(current.bytes)) return { hash: before.hash, updated: before.updated, ...(record && this.saveRecord(rel, record)) };
    this.keepHistory(rel, current.bytes);
    const temp = path.join(this.ownFolder('tmp'), randomUUID());
    const old = temp + '.old';
    try {
      const tagged = copyToReplace(full, temp); // Permissions come along in any case.
      this.fill(temp, bytes, current.stat.birthtimeMs / 1000); // A `Date` would round it, and by it a note is known again.
      const check = this.readWhole(full, before.hash);
      if (!check) return { missing: true };
      if (!check.bytes?.equals(current.bytes)) return { conflict: true, file: this.outside(rel, this.describe(rel, check.bytes, check.stat), check) };
      try { fs.linkSync(full, old); } catch (error) { if (!noLinks(error)) throw error; }
      fs.renameSync(temp, full); if (!tagged) this.onError(new Error(`${rel}: Finder 태그를 새 파일로 옮기지 못했습니다.`));
    } finally { fs.rmSync(temp, { force: true }); }
    this.watchLateWrite(rel, old, before.hash);
    const stat = fs.statSync(full), created = madeAt(stat), here = path => pathKey(path) === pathKey(rel);
    // Not every disk keeps the creation date. The list has to know the note by the new one then.
    const goals = this.links?.flatMap(item => item.changes.map(({ goal }) => goal)).filter(goal => goal.created !== created && here(goal.path)) ?? []; for (const goal of goals) goal.created = created;
    if (goals.length || this.links?.some(item => here(item.path))) this.linked(this.links.filter(item => !here(item.path)));
    const saved = this.remember(rel, { hash: hashOf(bytes) }, stat);
    return { ...saved, created, updated: stat.mtimeMs, ...(record && this.saveRecord(rel, record)) };
  }
  /** Write and sync a temporary file, keeping the creation date that other apps sort by. */
  fill(temp, bytes, created, modified = new Date()) {
    const fd = fs.openSync(temp, 'r+');
    try { fs.ftruncateSync(fd); fs.writeFileSync(fd, bytes); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
    // On macOS an earlier modification time also moves the creation time back.
    if (created) fs.utimesSync(temp, created, created);
    fs.utimesSync(temp, modified, modified);
  }
  /**
   * A program that opened the old file just before we replaced it writes into a file no
   * longer in the folder. Keep a link to it for a moment and report text that arrives there.
   */
  watchLateWrite(rel, old, hash) {
    let tries = LATE_TRIES;
    /** `last`: the folder is being closed, so there is no later. */
    const finish = (last = true) => {
      clearTimeout(this.late.get(old)?.timer);
      try {
        let found, failed = '';
        try { found = last ? this.readSettled(old, hash) : this.readBytes(old); } catch (error) { found = { bytes: null, stat: fs.statSync(old) }; failed = error.message; }
        if (found?.bytes && found.bytes.length < found.stat.size) { found.bytes = null; failed = '파일의 크기보다 적게 읽혔습니다.'; }
        const isLate = found && (found.bytes ? found.bytes.length && hashOf(found.bytes) !== hash : true); // What cannot be read is not known to be the old text.
        const quiet = !found || (!failed && FolderVault.stamp(fs.statSync(old)) === FolderVault.stamp(found.stat) && (last || (found.stat.size && !(isLate && Math.abs(Date.now() - found.stat.mtimeMs) < LATE_QUIET_MS))));
        if (!quiet && !last && tries-- > 0) { this.late.set(old, { finish, timer: setTimeout(finish, LATE_QUIET_MS, false) }); return; } // Its writer is not done.
        this.late.delete(old);
        if (isLate) {
          // This text is in no note yet, so it stays in the history even if merging it fails. The file itself goes there:
          // that needs no space, and it also has what its writer adds from now on.
          // What is no text is never reported as one: merged, it would take the text out of the note.
          const file = this.describe(rel, found.bytes, found.stat); if (failed) file.readonly = failed; else if (!file.readonly && !file.text) file.readonly = '내용이 없습니다.'; else if (file.text.includes('\0')) file.readonly = '글이 아닌 내용(NUL)이 들어 있습니다.';
          const name = `늦은 쓰기 ${path.basename(old, '.old')}.md`; let told = '', place = '';
          try {
            const kept = path.join(this.ownFolder('history', localDay()), name); fs.renameSync(old, kept); place = path.relative(this.root, kept); this.versions?.push({ file: kept, size: found.stat.size });
            if (file.readonly) told = `다른 앱이 “${titleOf(rel)}” 노트의 이전 파일에 읽을 수 없는 내용을 썼습니다. 노트에 합치지 않고 ${place} 파일에 보관했습니다. ${file.readonly}`;
            else if (!quiet) told = `다른 앱이 “${titleOf(rel)}” 노트의 이전 파일에 계속 쓰고 있어서 마지막에 쓴 글은 노트에 없을 수 있습니다. 전체 내용은 ${place} 파일에 있습니다.`;
          } catch (error) { this.onError(error); told = `다른 앱이 “${titleOf(rel)}” 노트에 늦게 쓴 글을 .folio/history에 보관하지 못했습니다. ${file.readonly ? `읽을 수 없는 내용이라 노트에 합치지 않았습니다. ${path.relative(this.root, old)} 파일은 다음에 폴더를 열 때 지워질 수 있습니다.` : '그 글이 노트나 충돌 노트에 있는지 확인해 주세요.'} ${error.message}`; }
          this.onChange({ late: [{ ...file, base: hash, place, ...(told && { told }) }] }); // `base`: what its writer had started from. `place`: where it is kept.
        } else fs.rmSync(old, { force: true });
      } catch (error) { this.late.delete(old); this.onError(error); }
    };
    this.late.set(old, { finish, timer: setTimeout(finish, LATE_WRITE_MS, false) });
  }
  /** Add a note without ever replacing an existing file. With `exact`, a taken name is an error (`EEXIST`). */
  create(folder, title, text, { created, updated, record, format = '', exact = false } = {}) {
    if (folder) this.mkdir(folder);
    const taken = this.namesIn(folder);
    for (;;) {
      const name = uniqueName(safeName(title), item => taken.has(pathKey(item + '.md')));
      if (exact && name !== title) throw Object.assign(new Error('같은 이름의 노트가 이미 있습니다.'), { code: 'EEXIST' });
      const rel = (folder ? folder + '/' : '') + name + '.md';
      const full = this.file(rel), temp = path.join(this.ownFolder('tmp'), randomUUID());
      try {
        fs.writeFileSync(temp, '', { flag: 'wx', mode: 0o644 });
        this.fill(temp, Buffer.from(encodeText(format, text), 'utf8'), created && new Date(created), updated ? new Date(updated) : undefined);
        moveNew(temp, full); // Fails if the name was taken meanwhile.
      } catch (error) { if (error.code !== 'EEXIST' || exact) throw error; taken.add(pathKey(name + '.md')); continue; }
      finally { fs.rmSync(temp, { force: true }); }
      if (this.ready) this.recordWork(() => this.asideGrowth(rel));
      const kept = record && this.recordWork(() => this.writeRecord(rel, record));
      return { ...this.read(rel), ...kept };
    }
  }
  namesIn(folder) { try { return new Set(fs.readdirSync(folder ? this.inside(folder) : this.root).map(pathKey)); } catch (error) { if (gone(error)) return new Set(); throw error; } }
  mkdir(folder) {
    if (isHidden(folder)) throw new Error('점으로 시작하는 폴더는 만들 수 없습니다.');
    fs.mkdirSync(this.inside(folder), { recursive: true });
  }
  /** Rename or move. Fails instead of replacing another note. `links`: see `linked`. */
  move(rel, folder, title = null, links = null) {
    const from = this.file(rel);
    title ??= path.basename(rel).replace(/\.md$/i, ''); // Keep the exact stored name.
    const target = (folder ? folder + '/' : '') + title + '.md';
    const to = this.file(target);
    if (target === rel) return { path: rel };
    if (this.hasDraft(rel)) throw new Error(UNSAVED);
    if (folder) this.mkdir(folder);
    if (links) this.linked(links);
    // On most disks a name that differs only in case or Unicode form is this very file. On others it can be another note.
    const there = fs.lstatSync(to, { bigint: true, throwIfNoEntry: false }), here = there && fs.lstatSync(from, { bigint: true, throwIfNoEntry: false });
    if (here && there.ino === here.ino && there.dev === here.dev && pathKey(target) === pathKey(rel)) fs.renameSync(from, to);
    else {
      try { moveNew(from, to); } catch (error) { throw error.code === 'EEXIST' ? new Error('같은 이름의 노트가 이미 있습니다.') : gone(error) ? new Error('파일을 찾을 수 없습니다.') : error; }
    }
    const known = this.known.get(rel);
    this.known.delete(rel);
    if (known) this.known.set(target, known);
    this.recordWork(() => this.moveGrowth(rel, target));
    return { path: target, ...this.recordWork(() => this.moveRecord(rel, target)) };
  }

  /** Links that follow a rename and are not in their files yet. In `.folio/links.json`, so that they can still be written if the app is stopped. `save` takes its note off the list. */
  linked(list) { this.links = list; const file = path.join(this.own, 'links.json'); this.recordWork(() => { if (list.length) this.writeJson(file, list); else fs.rmSync(file, { force: true }); }); }

  // ── History, trash, stars ────────────────────────────────────────────────
  /** The version before the first change of each day. */
  keepHistory(rel, bytes) {
    try {
      const target = path.join(this.own, 'history', localDay(), rel);
      if (fs.existsSync(target)) return;
      this.ownFolder('history', localDay(), ...folderOf(rel).split('/').filter(Boolean));
      writeWhole(target, bytes);
      this.versions?.push({ file: target, size: bytes.length });
      this.recordWork(() => { const record = this.recordFile(rel); if (fs.existsSync(record)) fs.copyFileSync(record, this.recordFile(rel, path.join('history', localDay()))); });
      if (this.prunedOn === localDay()) return;
      this.prunedOn = localDay();
      const days = fs.readdirSync(path.join(this.own, 'history')).filter(name => /^\d{4}-\d{2}-\d{2}$/.test(name)).sort();
      for (const day of days.slice(0, -HISTORY_DAYS)) fs.rmSync(path.join(this.own, 'history', day), { recursive: true, force: true });
      this.versions = null;
    } catch (error) { if (error.code !== 'EEXIST') this.onError(error); } // Saving the note matters more. EEXIST: another program has just kept it.
  }
  /** One more version of today, for a change by a command. Unlike `keepHistory` it must succeed. `most`: keep the first and the newest ones. */
  keepVersion(rel, baseHash, label, most = 0) {
    const current = this.readBytes(this.file(rel)); if (!current?.bytes || hashOf(current.bytes) !== baseHash) return;
    const stem = [...path.basename(rel).replace(/\.md$/i, '')]; while (Buffer.byteLength(stem.join('')) > 180) stem.pop();
    const dir = this.ownFolder('history', localDay(), ...folderOf(rel).split('/').filter(Boolean)), start = path.join(dir, `${stem.join('')} (${label} `);
    const file = writeNumbered(start, ').md', current.bytes); this.versions?.push({ file, size: current.bytes.length });
    this.recordWork(() => { const record = this.recordFile(rel); if (fs.existsSync(record)) fs.copyFileSync(record, file.replace(/\.md$/, '.json')); });
    if (most) this.thinVersions(dir, `${stem.join('')} (${label} `, most);
    return path.relative(this.root, file);
  }
  thinVersions(dir, start, most) {
    try {
      const list = fs.readdirSync(dir).filter(name => name.startsWith(start) && /^[0-9a-f]{4}\)\.md$/.test(name.slice(start.length))).map(name => ({ name, time: fs.statSync(path.join(dir, name)).mtimeMs })).sort((a, b) => a.time - b.time);
      for (const { name } of list.slice(1, 1 + Math.max(0, list.length - most))) for (const file of [name, name.replace(/\.md$/, '.json')]) fs.rmSync(path.join(dir, file), { force: true });
    } catch (error) { this.onError(error); }
  }
  /**
   * Is this exactly a version from the history? Then somebody put it back on purpose, however
   * much it looks like the text before our last save. A version kept after the file came to its place
   * does not count: a command that is about to write has just copied it, and nobody went back.
   */
  inHistory(bytes, stat) {
    // Some disks (HFS+, exFAT, FAT) do not date a file that takes the place of another one. There every version counts.
    const placed = stat.ctimeMs !== stat.mtimeMs && stat.ctimeMs % 1000 ? stat.ctimeMs : Infinity;
    if (!this.versions) {
      this.versions = [];
      const walk = dir => { for (const entry of fs.readdirSync(dir, { withFileTypes: true })) { const file = path.join(dir, entry.name); if (entry.isDirectory()) walk(file); else if (entry.isFile() && /\.md$/i.test(entry.name)) this.versions.push({ file, size: fs.statSync(file).size }); } };
      try { if (this.ownStat(this.own) && this.ownStat(path.join(this.own, 'history'))) walk(path.join(this.own, 'history')); } catch (error) { this.onError(error); }
    }
    return this.versions.some(({ file, size }) => { if (size !== bytes.length) return false; try { return fs.statSync(file).mtimeMs <= placed && fs.readFileSync(file).equals(bytes); } catch { return false; } });
  }
  /** A version somebody else wrote, ready to be reported. */
  outside(rel, file, { bytes, stat }) { return this.remember(rel, { ...file, earlier: Boolean(bytes?.length) && this.inHistory(bytes, stat) }, stat); }
  /** Move a note to Folio's trash, unless it changed since the caller read it. `known` is the caller's record of it. */
  trash(rel, baseHash, known = null) {
    if (this.hasDraft(rel)) throw new Error(UNSAVED);
    const current = this.readSettled(this.file(rel), baseHash);
    if (!current) return { missing: true };
    const file = this.describe(rel, current.bytes, current.stat);
    if (file.hash !== baseHash) return { conflict: true, file: this.outside(rel, file, current) };
    const id = randomUUID(), dir = this.ownFolder('trash');
    let record = known ? this.fileRecord(known) : undefined; if (!record) this.recordWork(() => { record = this.readJson(this.recordFile(rel))?.value; });
    let growth; this.recordWork(() => { growth = this.loadGrowth(this.growthFile(rel)) ?? undefined; });
    fs.writeFileSync(path.join(dir, id + '.json'), JSON.stringify({ path: rel, deletedAt: Date.now(), record, growth }), { mode: 0o600 });
    fs.renameSync(this.file(rel), path.join(dir, id + '.md'));
    this.known.delete(rel); this.records.delete(rel);
    this.recordWork(() => { fs.rmSync(this.recordFile(rel), { force: true }); });
    if (growth) this.recordWork(() => { fs.rmSync(this.growthFile(rel), { force: true }); });
    return { item: { ...file, id, record, growth, deletedAt: Date.now() } };
  }
  trashFile(id, extension) { if (!/^[0-9a-f-]{36}$/.test(id)) throw new Error('휴지통 항목이 올바르지 않습니다.'); return path.join(this.ownFolder('trash'), id + extension); }
  listTrash() {
    let names; try { names = fs.readdirSync(path.join(this.own, 'trash')); } catch { return []; }
    names = names.filter(name => ['.json', '.md'].every(end => fs.lstatSync(path.join(this.own, 'trash', name.replace(/\.json$/, end)), { throwIfNoEntry: false })?.isFile()));
    return names.filter(name => name.endsWith('.json')).flatMap(name => {
      try {
        const id = name.slice(0, -5), meta = JSON.parse(fs.readFileSync(this.trashFile(id, '.json'), 'utf8')), found = this.readBytes(this.trashFile(id, '.md'));
        return found ? [{ ...this.describe(String(meta.path), found.bytes, found.stat), id, record: meta.record, growth: readGrowth(meta.growth) ?? undefined, deletedAt: meta.deletedAt }] : [];
      } catch { return []; }
    });
  }
  restore(id) {
    const item = this.listTrash().find(entry => entry.id === id);
    if (!item) throw new Error('휴지통에서 노트를 찾지 못했습니다.');
    if (item.folder) this.mkdir(item.folder);
    const taken = this.namesIn(item.folder);
    const base = path.basename(item.path).replace(/\.md$/i, '');
    const name = uniqueName(base, value => taken.has(pathKey(value + '.md')));
    const rel = (item.folder ? item.folder + '/' : '') + name + '.md';
    moveNew(this.trashFile(id, '.md'), this.file(rel));
    const kept = item.record && this.recordWork(() => { this.records.set(rel, this.writeJson(this.recordFile(rel), item.record)); });
    this.recordWork(() => this.asideGrowth(rel));
    const back = item.growth ? this.saveGrowth(rel, item.growth) : {};
    if (!back.recordFailed) fs.rmSync(this.trashFile(id, '.json'), { force: true }); // Without its note it is not listed, but nothing is lost.
    return { ...this.read(rel), record: item.record, growth: item.growth, ...kept };
  }
  async purge(id) { await this.discard(this.trashFile(id, '.md')); fs.rmSync(this.trashFile(id, '.json'), { force: true }); }
  readState() { try { this.ownStat(path.join(this.own, 'state.json')); const state = JSON.parse(fs.readFileSync(path.join(this.own, 'state.json'), 'utf8')); return { ...state, starred: Array.isArray(state.starred) ? state.starred.filter(item => typeof item === 'string') : [] }; } catch { return { starred: [] }; } }
  setStarred(starred) {
    const temp = path.join(this.ownFolder('tmp'), randomUUID());
    fs.writeFileSync(temp, JSON.stringify({ ...this.readState(), version: 1, starred }, null, 2), { mode: 0o600 });
    fs.renameSync(temp, path.join(this.own, 'state.json')); // Replaces a link, never what it points to.
  }
  cleanTemp() {
    if (!this.ownStat(this.own) || !this.ownStat(this.temp)) return;
    for (const name of fs.readdirSync(this.temp)) {
      const file = path.join(this.temp, name), stat = OWN_TEMP.test(name) && fs.lstatSync(file, { throwIfNoEntry: false });
      if (stat && stat.isFile() && Date.now() - stat.ctimeMs > 60_000) fs.rmSync(file, { force: true });
    }
  }

  // ── Watching ─────────────────────────────────────────────────────────────
  watch() {
    this.watchers = new Map();
    this.watchFolder('', process.platform !== 'linux');
  }
  /** Node's recursive watcher on Linux loses a file once it has been replaced, so there every folder gets its own. */
  watchFolder(folder, recursive) {
    const watcher = fs.watch(path.join(this.root, folder), { recursive }, (_event, name) => {
      if (name === null) this.rescan = true;
      else { const rel = path.join(folder, name).split(path.sep).join('/'); if (rel.startsWith('.folio/growth/')) { if (!rel.endsWith('.json')) { if (process.platform === 'linux') this.recordWork(() => this.watchRecords()); return; } this.pendingGrowth = true; } else if (rel.startsWith('.folio/authorship/')) { if (!rel.endsWith('.json') && process.platform === 'linux') this.watchRecords(); if (rel.endsWith('.json')) this.pendingRecords.add(rel.slice(18)); else return; } else if (isHidden(rel)) return; else this.pending.add(rel); }
      this.schedule();
    });
    watcher.on('error', error => { if (recursive || !gone(error)) this.onError(error); });
    this.watchers.set(folder, watcher);
  }
  watchFolders(folders) {
    if (process.platform !== 'linux' || this.closed) return;
    for (const [folder, watcher] of this.watchers) if (folder && !folder.startsWith('.folio/') && !folders.includes(folder)) { watcher.close(); this.watchers.delete(folder); }
    for (const folder of folders) if (!this.watchers.has(folder)) try { this.watchFolder(folder, false); this.rescan = true; } catch (error) { if (!gone(error)) this.onError(error); }
  }
  /** Only needed on Linux, see watchFolder. */
  watchRecords() {
    if (process.platform !== 'linux' || this.closed || !this.watchers) return;
    for (const name of ['authorship', 'growth']) {
      const top = '.folio/' + name; this.ownFolder(name);
      for (const entry of [top, ...fs.readdirSync(path.join(this.root, top), { recursive: true, withFileTypes: true }).filter(item => item.isDirectory()).map(item => path.relative(this.root, path.join(item.parentPath, item.name)))]) if (!this.watchers.has(entry)) try { this.watchFolder(entry, false); this.rescan = true; } catch (error) { if (!gone(error)) this.onError(error); }
    }
  }
  schedule(delay = 40) { this.timer ??= setTimeout(() => { this.timer = null; void this.check(); }, delay); }
  /** Look at the whole folder again, for example when the window gets focus. */
  refresh() { this.rescan = true; return this.check(); }
  check() {
    this.working = (this.working ?? Promise.resolve()).then(() => this.closed || !this.ready ? null : this.collect()).catch(error => this.onError(error));
    return this.working;
  }
  /** Current content if it differs from what we know. Waits out half-finished writes. */
  async changed(rel) {
    const known = this.known.get(rel);
    for (let attempt = 0; ; attempt++) {
      const now = fs.statSync(path.join(this.root, rel), { throwIfNoEntry: false });
      if (now && known?.stamp === FolderVault.stamp(now)) return null; // Without reading: iCloud may have to download it.
      const found = this.readBytes(path.join(this.root, rel));
      if (!found) return null;
      const file = this.describe(rel, found.bytes, found.stat);
      if (known !== this.known.get(rel)) return null; // Saved by us meanwhile; its own event follows.
      if (file.hash === known?.hash) { this.remember(rel, file, found.stat); return null; }
      const after = fs.statSync(path.join(this.root, rel), { throwIfNoEntry: false });
      // Obsidian empties a file before writing it, so an empty one is only believed after a while.
      const settled = after && FolderVault.stamp(after) === FolderVault.stamp(found.stat) && (found.stat.size > 0 || attempt >= 4);
      if (settled || attempt >= 20) return this.outside(rel, file, found);
      await sleep(attempt < 4 ? 40 : 100);
    }
  }
  /** One file that cannot be read must not hide what happened to the others. */
  async attempt(rel, work) { try { return await work(); } catch (error) { if (!gone(error)) this.onError(error); return null; } }
  async collect() {
    const names = [...this.pending]; this.pending.clear();
    const recordNames = new Set([...this.pendingRecords].map(pathKey)); this.pendingRecords.clear();
    let scan = this.rescan; this.rescan = false;
    const everything = scan;
    const change = { changed: [], added: [], removed: [], renamed: [], records: [], growth: [], folders: null }, growth = this.pendingGrowth || scan; this.pendingGrowth = false;
    for (const rel of names) {
      if (this.known.has(rel) && fs.existsSync(path.join(this.root, rel))) { const file = await this.attempt(rel, () => this.changed(rel)); if (file) change.changed.push(file); }
      else scan = true;
    }
    if (scan) {
      let { files, folders } = await this.list();
      // A replace by another app can look like a short absence.
      if ([...this.known.keys()].some(rel => !files.includes(rel))) { await sleep(150); ({ files, folders } = await this.list()); }
      const present = new Set(files);
      const missing = [...this.known].filter(([rel]) => !present.has(rel));
      for (const rel of files) {
        if (this.known.has(rel)) { if (everything) { const file = await this.attempt(rel, () => this.changed(rel)); if (file) change.changed.push(file); } continue; }
        let found;
        try { found = this.readBytes(path.join(this.root, rel)); } catch (error) { this.onError(error); change.added.push(this.unreadable(rel, error)); continue; }
        if (!found) continue;
        const file = this.describe(rel, found.bytes, found.stat);
        const at = missing.findIndex(([, known]) => known.ino === found.stat.ino);
        const same = at >= 0 ? at : missing.findIndex(([, known]) => found.stat.size > 0 && known.hash === file.hash);
        if (same >= 0) {
          const [[from, known]] = missing.splice(same, 1);
          this.known.delete(from);
          this.recordWork(() => this.moveRecord(from, rel)); this.recordWork(() => this.moveGrowth(from, rel));
          change.renamed.push({ from, to: rel });
          if (known.hash !== file.hash) change.changed.push(file);
        } else change.added.push(file);
        this.remember(rel, file, found.stat);
      }
      for (const [rel] of missing) if (!fs.existsSync(path.join(this.root, rel))) { this.known.delete(rel); change.removed.push(rel); }
      change.folders = folders;
      this.watchFolders(folders);
      if (this.rescan) this.schedule(); // Files may have arrived in a new folder before it was watched.
    }
    // A record may arrive before or after the text it describes.
    const touched = new Set([...change.changed, ...change.added].map(file => file.path));
    if (recordNames.size || touched.size || everything) for (const rel of this.known.keys()) {
      if (!touched.has(rel) && !(everything && this.records.has(rel)) && !(recordNames.size && recordNames.has(pathKey(this.recordName(rel).split(path.sep).join('/'))))) continue;
      this.recordWork(() => { const record = this.newRecord(rel); if (record) change.records.push({ path: rel, record }); });
    }
    for (const file of change.changed) this.recordWork(() => { const record = this.historyRecord(file.path, file.text); if (record) change.records.push({ path: file.path, record }); });
    if (change.added.length) this.recordWork(() => { change.lostGrowth = this.attachGrowth(change.added, [...this.known.keys()]); });
    if (growth) this.recordWork(() => { change.growth = this.newGrowth(); });
    if (change.growth.length || change.records.length || change.changed.length || change.added.length || change.removed.length || change.renamed.length || change.folders) this.onChange(change);
  }
  async close() {
    this.watchers?.forEach(watcher => watcher.close()); clearTimeout(this.timer); clearTimeout(this.settling);
    for (const { finish } of [...this.late.values()]) finish();
    this.closed = true; await this.working;
  }
}
