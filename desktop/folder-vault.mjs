import fs from 'node:fs';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { decodeFile, encodeText } from '../shared/filetext.js';
import { isHidden, pathKey, safeName, titleOf, folderOf, uniqueName } from '../shared/names.js';

const HISTORY_DAYS = 14;
const MAX_NOTE = 20 * 1024 * 1024;
const LATE_WRITE_MS = 1500;
const EMPTY = createHash('sha256').digest('hex');
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const hashOf = bytes => createHash('sha256').update(bytes).digest('hex');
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
const OWN_TEMP = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}(\.old)?$/;
const gone = error => ['ENOENT', 'ENOTDIR'].includes(error.code);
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
      if (!this.ownStat(dir)) fs.mkdirSync(dir, { mode: 0o700 });
      else if (!fs.lstatSync(dir).isDirectory()) throw new Error('.folio 안에 폴더가 아닌 항목이 있습니다.');
    }
    return dir;
  }
  ownStat(file) {
    const stat = fs.lstatSync(file, { throwIfNoEntry: false });
    if (stat?.isSymbolicLink()) throw new Error(`이 폴더의 ${path.relative(this.root, file)} 항목이 다른 곳을 가리키는 바로가기라서 사용하지 않았습니다.`);
    return stat;
  }
  checkOwn() { if (this.ownStat(this.own)) for (const name of fs.readdirSync(this.own)) this.ownStat(path.join(this.own, name)); }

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
  describe(rel, bytes, stat) {
    const decoded = bytes && decodeFile(bytes);
    return {
      path: rel, title: titleOf(rel), folder: folderOf(rel), text: decoded?.text ?? '', hash: bytes ? hashOf(bytes) : FolderVault.stamp(stat),
      created: Math.min(stat.birthtimeMs || stat.mtimeMs, stat.mtimeMs), updated: stat.mtimeMs,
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
  async open() {
    this.checkOwn();
    this.cleanTemp();
    this.watch(); // Before reading, so that a change during the scan is noticed.
    const { files, folders } = await this.list();
    this.watchFolders(folders);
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
    this.ready = true;
    // macOS drops events for a short time after a watcher starts, so look once more.
    this.settling = setTimeout(() => { if (!this.closed) void this.refresh(); }, 1000);
    if (this.pending.size || this.rescan) this.schedule();
    return { root: this.root, name: path.basename(this.root), notes, folders, starred: this.readState().starred, trash: this.listTrash() };
  }

  // ── Writing ──────────────────────────────────────────────────────────────
  /**
   * Replace a note only if the file still is what the caller last read (`baseHash`).
   * The new file is complete on disk before it takes the old one's place.
   */
  save(rel, text, baseHash) {
    const full = this.file(rel);
    const current = this.readSettled(full, baseHash);
    if (!current) return { missing: true };
    const before = this.describe(rel, current.bytes, current.stat);
    if (before.hash !== baseHash) return { conflict: true, file: this.outside(rel, before, current) };
    if (before.readonly) throw new Error(before.readonly);
    const { raw } = decodeFile(current.bytes);
    const bytes = Buffer.from(encodeText(raw, text), 'utf8');
    if (bytes.equals(current.bytes)) return { hash: before.hash, updated: before.updated };
    this.keepHistory(rel, current.bytes);
    const temp = path.join(this.ownFolder('tmp'), randomUUID());
    const old = temp + '.old';
    try {
      fs.copyFileSync(full, temp); // Brings along permissions and Finder tags.
      this.fill(temp, bytes, current.stat.birthtime);
      const check = this.readSettled(full, before.hash);
      if (!check) return { missing: true };
      if (!check.bytes?.equals(current.bytes)) return { conflict: true, file: this.outside(rel, this.describe(rel, check.bytes, check.stat), check) };
      try { fs.linkSync(full, old); } catch (error) { if (!noLinks(error)) throw error; }
      fs.renameSync(temp, full);
    } finally { fs.rmSync(temp, { force: true }); }
    this.watchLateWrite(rel, old, before.hash);
    const stat = fs.statSync(full);
    return { ...this.remember(rel, { hash: hashOf(bytes) }, stat), updated: stat.mtimeMs };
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
    const finish = () => {
      clearTimeout(this.late.get(old)?.timer); this.late.delete(old);
      try {
        const found = this.readBytes(old);
        if (found?.bytes?.length && hashOf(found.bytes) !== hash) {
          // This text is in no note yet, so it stays in the history even if merging it fails.
          const kept = path.join(this.ownFolder('history', localDay()), `늦은 쓰기 ${path.basename(old, '.old')}.md`);
          fs.copyFileSync(old, kept, fs.constants.COPYFILE_EXCL); this.versions?.push({ file: kept, size: found.bytes.length });
          this.onChange({ late: [this.describe(rel, found.bytes, found.stat)] });
        }
        fs.rmSync(old, { force: true });
      } catch (error) { this.onError(error); }
    };
    this.late.set(old, { finish, timer: setTimeout(finish, LATE_WRITE_MS) });
  }
  /** Add a note without ever replacing an existing file. */
  create(folder, title, text, { created, updated, format = '' } = {}) {
    if (folder) this.mkdir(folder);
    const taken = this.namesIn(folder);
    for (;;) {
      const name = uniqueName(safeName(title), item => taken.has(pathKey(item + '.md')));
      const rel = (folder ? folder + '/' : '') + name + '.md';
      const full = this.file(rel), temp = path.join(this.ownFolder('tmp'), randomUUID());
      try {
        fs.writeFileSync(temp, '', { flag: 'wx', mode: 0o644 });
        this.fill(temp, Buffer.from(encodeText(format, text), 'utf8'), created && new Date(created), updated ? new Date(updated) : undefined);
        moveNew(temp, full); // Fails if the name was taken meanwhile.
      } catch (error) { if (error.code !== 'EEXIST') throw error; taken.add(pathKey(name + '.md')); continue; }
      finally { fs.rmSync(temp, { force: true }); }
      return this.read(rel);
    }
  }
  namesIn(folder) { try { return new Set(fs.readdirSync(folder ? this.inside(folder) : this.root).map(pathKey)); } catch (error) { if (gone(error)) return new Set(); throw error; } }
  mkdir(folder) {
    if (isHidden(folder)) throw new Error('점으로 시작하는 폴더는 만들 수 없습니다.');
    fs.mkdirSync(this.inside(folder), { recursive: true });
  }
  /** Rename or move. Fails instead of replacing another note. */
  move(rel, folder, title = null) {
    const from = this.file(rel);
    title ??= path.basename(rel).replace(/\.md$/i, ''); // Keep the exact stored name.
    const target = (folder ? folder + '/' : '') + title + '.md';
    const to = this.file(target);
    if (target === rel) return { path: rel };
    if (folder) this.mkdir(folder);
    // On most disks a name that differs only in case or Unicode form is this very file. On others it can be another note.
    const there = fs.lstatSync(to, { bigint: true, throwIfNoEntry: false }), here = there && fs.lstatSync(from, { bigint: true, throwIfNoEntry: false });
    if (here && there.ino === here.ino && there.dev === here.dev && pathKey(target) === pathKey(rel)) fs.renameSync(from, to);
    else {
      try { moveNew(from, to); } catch (error) { throw error.code === 'EEXIST' ? new Error('같은 이름의 노트가 이미 있습니다.') : gone(error) ? new Error('파일을 찾을 수 없습니다.') : error; }
    }
    const known = this.known.get(rel);
    this.known.delete(rel);
    if (known) this.known.set(target, known);
    return { path: target };
  }

  // ── History, trash, stars ────────────────────────────────────────────────
  /** The version before the first change of each day. */
  keepHistory(rel, bytes) {
    try {
      const target = path.join(this.own, 'history', localDay(), rel);
      if (fs.existsSync(target)) return;
      this.ownFolder('history', localDay(), ...folderOf(rel).split('/').filter(Boolean));
      fs.writeFileSync(target, bytes, { flag: 'wx', mode: 0o600 });
      this.versions?.push({ file: target, size: bytes.length });
      if (this.prunedOn === localDay()) return;
      this.prunedOn = localDay();
      const days = fs.readdirSync(path.join(this.own, 'history')).filter(name => /^\d{4}-\d{2}-\d{2}$/.test(name)).sort();
      for (const day of days.slice(0, -HISTORY_DAYS)) fs.rmSync(path.join(this.own, 'history', day), { recursive: true, force: true });
      this.versions = null;
    } catch (error) { this.onError(error); } // Saving the note matters more.
  }
  /**
   * Is this exactly a version from the history? Then somebody put it back on purpose, however
   * much it looks like the text before our last save.
   */
  inHistory(bytes) {
    if (!this.versions) {
      this.versions = [];
      const walk = dir => { for (const entry of fs.readdirSync(dir, { withFileTypes: true })) { const file = path.join(dir, entry.name); if (entry.isDirectory()) walk(file); else if (entry.isFile()) this.versions.push({ file, size: fs.statSync(file).size }); } };
      try { if (this.ownStat(this.own) && this.ownStat(path.join(this.own, 'history'))) walk(path.join(this.own, 'history')); } catch (error) { this.onError(error); }
    }
    return this.versions.some(({ file, size }) => { if (size !== bytes.length) return false; try { return fs.readFileSync(file).equals(bytes); } catch { return false; } });
  }
  /** A version somebody else wrote, ready to be reported. */
  outside(rel, file, { bytes, stat }) { return this.remember(rel, { ...file, earlier: Boolean(bytes?.length) && this.inHistory(bytes) }, stat); }
  /** Move a note to Folio's trash, unless it changed since the caller read it. */
  trash(rel, baseHash) {
    const current = this.readSettled(this.file(rel), baseHash);
    if (!current) return { missing: true };
    const file = this.describe(rel, current.bytes, current.stat);
    if (file.hash !== baseHash) return { conflict: true, file: this.outside(rel, file, current) };
    const id = randomUUID(), dir = this.ownFolder('trash');
    fs.writeFileSync(path.join(dir, id + '.json'), JSON.stringify({ path: rel, deletedAt: Date.now() }), { mode: 0o600 });
    fs.renameSync(this.file(rel), path.join(dir, id + '.md'));
    this.known.delete(rel);
    return { item: { ...file, id, deletedAt: Date.now() } };
  }
  trashFile(id, extension) { if (!/^[0-9a-f-]{36}$/.test(id)) throw new Error('휴지통 항목이 올바르지 않습니다.'); return path.join(this.ownFolder('trash'), id + extension); }
  listTrash() {
    let names; try { names = fs.readdirSync(path.join(this.own, 'trash')); } catch { return []; }
    names = names.filter(name => ['.json', '.md'].every(end => fs.lstatSync(path.join(this.own, 'trash', name.replace(/\.json$/, end)), { throwIfNoEntry: false })?.isFile()));
    return names.filter(name => name.endsWith('.json')).flatMap(name => {
      try {
        const id = name.slice(0, -5), meta = JSON.parse(fs.readFileSync(this.trashFile(id, '.json'), 'utf8')), found = this.readBytes(this.trashFile(id, '.md'));
        return found ? [{ ...this.describe(String(meta.path), found.bytes, found.stat), id, deletedAt: meta.deletedAt }] : [];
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
    fs.rmSync(this.trashFile(id, '.json'), { force: true });
    return this.read(rel);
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
      else { const rel = path.join(folder, name).split(path.sep).join('/'); if (isHidden(rel)) return; this.pending.add(rel); }
      this.schedule();
    });
    watcher.on('error', error => { if (recursive || !gone(error)) this.onError(error); });
    this.watchers.set(folder, watcher);
  }
  watchFolders(folders) {
    if (process.platform !== 'linux' || this.closed) return;
    for (const [folder, watcher] of this.watchers) if (folder && !folders.includes(folder)) { watcher.close(); this.watchers.delete(folder); }
    for (const folder of folders) if (!this.watchers.has(folder)) try { this.watchFolder(folder, false); this.rescan = true; } catch (error) { if (!gone(error)) this.onError(error); }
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
    let scan = this.rescan; this.rescan = false;
    const everything = scan;
    const change = { changed: [], added: [], removed: [], renamed: [], folders: null };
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
    if (change.changed.length || change.added.length || change.removed.length || change.renamed.length || change.folders) this.onChange(change);
  }
  async close() {
    this.watchers?.forEach(watcher => watcher.close()); clearTimeout(this.timer); clearTimeout(this.settling);
    for (const { finish } of [...this.late.values()]) finish();
    this.closed = true; await this.working;
  }
}
