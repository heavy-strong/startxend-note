import fs, { copyToReplace } from './fs.mjs'; // `copyFileSync` of Node.js can wait for ever.
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { claimsHuman } from '../notes.js';
import { awayError, Cloud, Fetcher, isAwayError, isPassing } from './cloud.mjs';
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
const MAYBE_BACK = 1500, LEAVING = 2000; // How long a new "이름 2.md" may still be the other half of a conflict, and how long a reported rename may take to be known everywhere.
const LIST_WAIT = 15_000, READ_WAIT = 5000; // A folder or a file that does not answer must not hold back the others.
export const WAITING = 'iCloud에서 노트를 받는 중입니다. 다 받으면 바로 열립니다.';
const COPY = /^(.+) \d+\.json$/; // iCloud keeps the file of the other Mac under such a name.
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
  constructor(root, { onChange = () => {}, onError = () => {}, discard = file => fs.promises.rm(file), cloud = new Cloud(), fetching = {} } = {}) {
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
    this.recordStamps = new Map(); // relative path → stamp of that record file: iCloud reports a file also when only its content came or went
    this.cloud = cloud; this.fetcher = fetching ? new Fetcher(cloud, (full, reason) => this.fetched(full, reason), fetching) : null; // `null`: only `fetch` brings files.
    this.leaving = new Map(); // notes that are gone while a new "이름 2.md" is there, or that have just been found under another name → since when
    this.claims = new Map(); // notes that say `authorship: human` while the list of first seen notes is not here
    this.closing = new Promise(resolve => { this.endWaiting = resolve; });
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
  recordWork(work) { try { return work() ?? {}; } catch (error) { if (!isAwayError(error)) this.onError(error); return { recordFailed: error.message }; } }
  /** `.folio/authorship/<folder>/<title>.json`. A name that would become too long is shortened with a hash. */
  recordFile(rel, base = 'authorship') { return this.inside(path.join('.folio', base, this.recordName(rel))); }
  recordName(rel) {
    let name = path.basename(rel).replace(/\.md$/i, '') + '.json';
    if (Buffer.byteLength(name) > 255) name = [...name].slice(0, 40).join('') + '~' + textHash(pathKey(rel)).slice(0, 16) + '.json';
    return path.join(path.dirname(rel), name);
  }
  readJson(full, { strict = false, want = true } = {}) {
    try { const { bytes, stat } = this.readHere(full); if (bytes?.length < stat.size) throw awayError(full); // Not all of it: it says nothing yet, and is not damaged.
      const value = JSON.parse(bytes); return value && typeof value === 'object' ? { value, hash: hashOf(bytes), stamp: FolderVault.stamp(stat) } : null; }
    catch (error) { if (want && isAwayError(error)) this.want(full); if (!gone(error) && !(error instanceof SyntaxError)) { if (strict) throw error; if (!isAwayError(error)) this.onError(error); } return null; }
  }
  /** `stamp` is the one of our file, taken before it comes to its place: afterwards another program's could be there already. */
  writeJson(full, value) {
    const bytes = JSON.stringify(value), temp = path.join(this.ownFolder('tmp'), randomUUID()); let stamp;
    fs.mkdirSync(path.dirname(full), { recursive: true, mode: 0o700 });
    try { fs.writeFileSync(temp, bytes, { flag: 'wx', mode: 0o600 }); const stat = fs.statSync(temp); stamp = FolderVault.stamp(stat); fs.renameSync(temp, full); this.cloud.isHere(full, stat.ino); } finally { fs.rmSync(temp, { force: true }); }
    return { hash: hashOf(bytes), stamp };
  }
  /** A record somebody else wrote since we last looked, or null. `aside`: ours is about to take the place of a damaged one, which is kept. */
  newRecord(rel, { aside = false } = {}) {
    const file = this.recordFile(rel), stat = fs.statSync(file, { throwIfNoEntry: false }), stamp = stat && FolderVault.stamp(stat);
    if (stat && this.records.has(rel) && FolderVault.sameStamp(this.recordStamps.get(rel), stamp)) return null; // Without reading: see `changed`.
    const found = this.readJson(file, { strict: true }); // Never replace a record that is there but cannot be read.
    if (!found) { if (stat && aside) this.asideRecord(rel, '읽지 못함'); return null; }
    this.recordStamps.set(rel, stamp); if (found.hash === this.records.get(rel)) return null;
    this.records.set(rel, found.hash);
    return found.value;
  }
  /** Out of the way, but not gone: `회의 (읽지 못함 1a2b).json`. By its hash a readable one can still find its note. */
  asideRecord(rel, label) {
    const old = this.recordFile(rel); if (!this.ownStat(old)) return;
    const stem = [...path.basename(old, '.json')]; while (Buffer.byteLength(stem.join('')) > 200) stem.pop();
    moveNew(old, path.join(path.dirname(old), `${stem.join('')} (${label} ${randomUUID().slice(0, 8)}).json`)); this.records.delete(rel); this.recordStamps.delete(rel);
  }
  /** Store the record of a note. Another writer's newer record is returned instead of being replaced. */
  saveRecord(rel, record) {
    if (!fs.existsSync(this.file(rel))) return { missing: true };
    return this.recordWork(() => {
      const foreign = this.newRecord(rel, { aside: true });
      if (foreign) return { record: foreign };
      this.writeRecord(rel, record);
    });
  }
  fileRecord({ version, ...rest }) { return { version, hash: textHash(rest.text), ...rest }; }
  writeRecord(rel, record) { this.keepStamp(rel, this.writeJson(this.recordFile(rel), this.fileRecord(record))); this.recordWork(() => this.watchRecords()); }
  keepStamp(rel, { hash, stamp }) { this.records.set(rel, hash); this.recordStamps.set(rel, stamp); }
  moveRecord(from, to) {
    const old = this.recordFile(from);
    if (!fs.existsSync(old)) return;
    const next = this.recordFile(to), there = fs.statSync(next, { throwIfNoEntry: false }); if (there && there.ino !== fs.statSync(old).ino) this.asideRecord(to, '이전');
    fs.mkdirSync(path.dirname(next), { recursive: true, mode: 0o700 }); fs.renameSync(old, next);
    for (const map of [this.records, this.recordStamps]) { if (map.has(from)) map.set(to, map.get(from)); map.delete(from); } this.recordWork(() => this.watchRecords());
  }
  /**
   * Hashes of the notes that said `authorship: human` when this folder was opened for the first time. Text added
   * since then would get in, so nothing is added later, except a note that was only in iCloud at that time and is
   * still the same file: `waiting` has its size and date. Without the list there is no hint.
   */
  markFirst(notes) {
    const human = notes.filter(note => !note.readonly && claimsHuman(note.text)).map(note => [note, textHash(note.text)]);
    if (this.isNew()) try { const waiting = Object.fromEntries(notes.filter(note => note.away).map(note => [note.path, this.sizeAndDate(note.path)])); this.writeJson(this.inside('.folio/first-seen.json'), { version: 1, hashes: [...new Set(human.map(([, hash]) => hash))].sort(), ...(Object.keys(waiting).length && { waiting }) }); } finally { this.markOpened(); }
    else if (!this.ownStat(path.join(this.own, 'opened'))) this.markOpened();
    if (!human.length) return;
    const file = this.inside('.folio/first-seen.json'); let list; try { list = this.readJson(file, { strict: true })?.value; } catch (error) { if (!isAwayError(error)) throw error; for (const [note, hash] of human) this.claims.set(note.path, { hash, file: note.hash }); return; }
    if (list?.version !== 1 || !Array.isArray(list.hashes)) return;
    const hashes = new Set(list.hashes), late = human.filter(([note, hash]) => !hashes.has(hash) && this.isSameDate(list.waiting?.[note.path], this.sizeAndDate(note.path)));
    if (late.length) { for (const [note, hash] of late) { hashes.add(hash); delete list.waiting[note.path]; } this.writeJson(file, { ...list, hashes: [...hashes].sort() }); }
    for (const [note, hash] of human) if (hashes.has(hash)) note.first = true;
  }
  sizeAndDate(rel) { return (this.known.get(rel)?.stamp ?? '').split(':').slice(1).map(Number); }
  isSameDate(a, b) { return Array.isArray(a) && a.length === 2 && a[0] === b[0] && Math.abs(a[1] - b[1]) < 0.002; }
  /** Stays when the list is lost, so that a later one never takes its place. */
  markOpened() { this.ownFolder(); fs.writeFileSync(path.join(this.own, 'opened'), '', { flag: 'a', mode: 0o600 }); }
  /** Was this folder never opened with authorship before? */
  isNew() { return !this.ownStat(path.join(this.own, 'opened')) && !this.ownStat(path.join(this.own, 'first-seen.json')) && !this.ownStat(path.join(this.own, 'authorship')); }
  firstSeen() { const list = this.readJson(this.inside('.folio/first-seen.json'))?.value; return new Set(list?.version === 1 && Array.isArray(list.hashes) ? list.hashes : []); }
  /** Give each note its record. A record whose note was renamed while Folio was closed is found by its text. `known`: paths of all notes. */
  async attachRecords(notes, known = notes.map(note => note.path)) {
    const top = path.join(this.own, 'authorship');
    if (!fs.existsSync(top)) return;
    const list = async () => (await this.limited(fs.promises.readdir(top, { recursive: true }))).filter(name => name.endsWith('.json')).map(name => name.split(path.sep).join('/'));
    const left = new Set(await list()), keys = new Map([...left].map(name => [pathKey(name), name])), without = [], own = new Set(notes.map(note => note.path));
    await this.look([...left].map(name => path.join(top, name)));
    for (const note of notes) this.recordWork(() => {
      const file = this.recordFile(note.path);
      const name = path.relative(top, file).split(path.sep).join('/');
      // The name on disk can differ in case or Unicode form; where the disk minds that, it is another note's.
      if (!left.delete(name) && !(keys.has(pathKey(name)) && fs.existsSync(file) && left.delete(keys.get(pathKey(name))))) { if (!note.readonly) without.push(note); return; }
      if (note.readonly) return;
      let found; try { this.records.delete(note.path); found = this.newRecord(note.path); } catch (error) { if (!isPassing(error)) throw error; note.recordAway = true; this.want(file); return; }
      if (!found) { note.record = {}; return; } // Damaged: known to exist, but says nothing.
      note.record = found;
      if (found.hash === textHash(note.text)) delete note.record.text; // The page has it already.
    });
    for (const rel of known) if (!own.has(rel)) { const name = this.recordName(rel); if (!left.delete(name) && keys.has(pathKey(name))) left.delete(keys.get(pathKey(name))); }
    if (!left.size) return;
    const orphans = new Map(), at = new Map(notes.map(note => [pathKey(this.recordName(note.path)), note]));
    for (const name of await list()) if (left.has(name)) {
      const full = path.join(top, name), found = this.readJson(full); if (!found?.value.hash) continue;
      const note = at.get(pathKey(name.replace(COPY, '$1.json'))); if (note && COPY.test(name) && !note.readonly) (note.copies ??= []).push(found.value); // Of the same note, from another Mac.
      orphans.set(found.value.hash, { name, ...found });
    }
    for (const note of without) {
      const hash = textHash(note.text), found = note.text && orphans.get(hash);
      if (!found) continue;
      orphans.delete(hash);
      const target = this.recordFile(note.path);
      fs.mkdirSync(path.dirname(target), { recursive: true, mode: 0o700 }); fs.renameSync(path.join(top, found.name), target);
      this.keepStamp(note.path, found); note.record = found.value; delete note.record.text; delete note.copies;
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
      for (const name of [file, ...more]) { const found = this.readJson(name, { want: false }); if (found?.value.hash === hash) return found.value; }
    }
    return null;
  }

  // ── Thoughts, checks and questions (docs/growth.md) ──────────────────────
  growthFile(rel) { return this.recordFile(rel, 'growth'); }
  growthNames() { const top = path.join(this.own, 'growth'); if (!this.ownStat(this.own) || !this.ownStat(top)) return []; return fs.readdirSync(top, { recursive: true, withFileTypes: true }).filter(item => item.isFile() && item.name.endsWith('.json')).map(item => path.relative(top, path.join(item.parentPath, item.name))); }
  noteGrowth(full, stamp = FolderVault.stamp(fs.statSync(full))) { this.growthSeen.set(path.relative(path.join(this.own, 'growth'), full), stamp); }
  /** The entries in a file, or null if there is none. A file that is there but cannot be understood is an error. */
  loadGrowth(full) {
    if (!fs.existsSync(full)) return null;
    const name = path.relative(path.join(this.own, 'growth'), full); this.noteGrowth(full); // Before reading: a change in between is then noticed.
    let value; try { value = readGrowth(this.readJson(full, { strict: true })?.value); } catch (error) { this.growthSeen.delete(name); throw error; }
    if (!value) throw new Error(`${path.relative(this.root, full)} 파일을 읽을 수 없어 그대로 두었습니다.`);
    return value;
  }
  /** Add the caller's entries to those on disk. Returns everything that is there now. */
  saveGrowth(rel, value) {
    if (!fs.existsSync(this.file(rel))) return { missing: true };
    return this.recordWork(() => {
      const full = this.growthFile(rel), there = this.loadGrowth(full), growth = mergeGrowth(there, readGrowth(value));
      if (!holds(there, growth)) { this.noteGrowth(full, this.writeJson(full, growth).stamp); this.recordWork(() => this.watchRecords()); }
      return { growth };
    });
  }
  moveGrowth(from, to) {
    const old = this.growthFile(from); if (!fs.existsSync(old)) return;
    const next = this.growthFile(to), there = fs.statSync(next, { throwIfNoEntry: false }); if (there && there.ino !== fs.statSync(old).ino) this.asideGrowth(to);
    fs.mkdirSync(path.dirname(next), { recursive: true, mode: 0o700 }); const stamp = FolderVault.stamp(fs.statSync(old)); fs.renameSync(old, next); this.noteGrowth(next, stamp);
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
    const top = path.join(this.own, 'growth'), changed = new Set(this.growthNames().filter(name => { const stat = fs.statSync(path.join(top, name), { throwIfNoEntry: false }); return stat && !FolderVault.sameStamp(this.growthSeen.get(name), FolderVault.stamp(stat)); }).map(pathKey));
    if (!changed.size) return [];
    return [...this.known.keys()].filter(rel => changed.has(pathKey(this.recordName(rel)))).flatMap(rel => { const { growth } = this.recordWork(() => ({ growth: this.loadGrowth(this.growthFile(rel)) })); return growth ? [{ path: rel, growth }] : []; });
  }

  // ── Unsaved text in other programs (docs/drafts.md) ─────────────────────
  /** Does another program hold text for this note that is not in the file yet? */
  hasDraft(rel) {
    const dir = path.join(this.own, 'drafts'), key = pathKey(rel);
    let names; try { names = fs.readdirSync(dir).filter(name => name.endsWith('.json')); } catch { return false; }
    return names.some(name => {
      const value = this.readJson(path.join(dir, name), { want: false })?.value, age = Date.now() - value?.time;
      // Not renewed for a few seconds: that program was closed or crashed.
      return value?.version === 1 && Math.abs(age) < DRAFT_LIFE && Array.isArray(value.notes) && value.notes.some(item => typeof item === 'string' && pathKey(item) === key);
    });
  }

  // ── Reading ──────────────────────────────────────────────────────────────
  static stamp(stat) { return `${stat.ino}:${stat.size}:${stat.mtimeMs}`; }
  /** The same file with the same content? When iCloud brings one back, its date can differ by a rounding of less than a microsecond. */
  static sameStamp(a, b) { if (a === b) return true; if (!a || !b) return false; const [x, y] = [a, b].map(item => item.split(':')); return x[0] === y[0] && x[1] === y[1] && Math.abs(x[2] - y[2]) < 0.002; }
  /** Every read of the vault goes through here. A file whose content is only in iCloud would stop the whole program: it is an error instead (`EAWAY`). */
  readHere(full, most = Infinity) {
    const stat = fs.statSync(full); if (stat.isFile() && stat.size <= most && this.cloud.isAway(full, stat)) throw awayError(full);
    return { stat, bytes: stat.isFile() && stat.size <= most ? this.cloud.isBlank(full, stat) ? Buffer.alloc(0) : fs.readFileSync(full) : null };
  }
  isHere(full) { const stat = fs.statSync(full, { throwIfNoEntry: false }); return Boolean(stat) && !this.cloud.isAway(full, stat); }
  readBytes(full) {
    try { const { bytes, stat } = this.readHere(full, MAX_NOTE); return stat.isFile() ? { bytes, stat } : null; }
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
  /** Ask the system about many files at once, before they are read one by one. */
  look(files) { return this.cloud.look(files.flatMap(full => { const stat = fs.statSync(full, { throwIfNoEntry: false }); return stat ? [[full, stat]] : []; })); }
  /** Bring a file here, some time. What failed is tried again only when the file is another one. */
  want(full, options) {
    if (!this.fetcher || this.closed) return Promise.resolve('stopped');
    const stat = fs.statSync(full, { throwIfNoEntry: false }); return stat ? this.fetcher.want(full, FolderVault.stamp(stat).split(':').slice(1).join(':'), options) : Promise.resolve('gone');
  }
  /** Somebody waits for this note: bring it and what `.folio` has about it here, now. */
  async fetch(rel) {
    const fulls = [this.file(rel), this.recordFile(rel), this.growthFile(rel)].filter(full => fs.existsSync(full));
    const [reason] = await Promise.all(fulls.map(full => this.known.get(rel)?.away || !this.isHere(full) ? this.want(full, { first: true }) : ''));
    return { ok: !reason, reason: reason ?? 'gone' };
  }
  /** One try to bring a file here is over. The watcher may report it, too; then nothing is left to do. */
  fetched(full, reason) {
    if (this.closed) return; const rel = path.relative(this.root, full).split(path.sep).join('/');
    if (!rel.startsWith('.folio/')) { if (!reason) { this.pending.add(rel); this.schedule(); if (this.known.get(rel)?.away === undefined) this.onChange({ here: [rel] }); } else if (this.known.get(rel)?.away) this.onChange({ away: [{ path: rel, reason }] }); return; }
    if (reason) return;
    if (rel.startsWith('.folio/authorship/')) { this.pendingRecords.add(rel.slice(18)); this.schedule(); }
    else if (rel.startsWith('.folio/growth/')) { this.pendingGrowth = true; this.schedule(); }
    else if (rel.startsWith('.folio/trash/')) this.onChange({ trash: this.listTrash([path.basename(rel).replace(/\.[^.]+$/, '')]) });
    else if (rel === '.folio/state.json') this.onChange({ starred: this.readState().starred });
    else if (rel === '.folio/first-seen.json') { const hashes = this.firstSeen(), first = [...this.claims].filter(([name, { hash, file }]) => hashes.has(hash) && this.known.get(name)?.hash === file).map(([path, { file }]) => ({ path, hash: file })); this.claims.clear(); // Not for another text that has the name now.
      if (first.length) this.onChange({ first }); }
  }
  /** A note whose text is not here. It has a name and dates, and never an empty text to be taken for its own. */
  notHere(rel, stat) { return { path: rel, title: titleOf(rel), folder: folderOf(rel), text: '', hash: '', created: madeAt(stat), updated: stat.mtimeMs, format: '', readonly: WAITING, away: 'fetching' }; }
  rememberAway(rel, stat) { this.known.set(rel, { hash: '', ino: stat.ino, stamp: FolderVault.stamp(stat), away: true }); const file = this.notHere(rel, stat); file.seq = ++this.seq; return file; }
  /** Waits for a promise about files, but not for ever. */
  limited(work, limit = LIST_WAIT) {
    let timer; const late = new Promise((_resolve, fail) => { timer = setTimeout(() => fail(Object.assign(new Error('폴더나 파일이 응답하지 않습니다.'), { code: 'ETIMEDOUT' })), limit); this.closing.then(() => fail(Object.assign(new Error('폴더를 닫았습니다.'), { code: 'ECANCELED' }))); });
    return Promise.race([work, late]).finally(() => clearTimeout(timer));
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
  /** Read to its end, or not at all: see `readWhole`. */
  read(rel) { let found; for (let i = 0; ; i++) { found = this.readBytes(this.file(rel)); if (!(found?.bytes?.length < found?.stat.size)) break; if (i === 5) throw awayError(this.file(rel)); Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 10); } return found && this.remember(rel, this.describe(rel, found.bytes, found.stat), found.stat); }
  async list() {
    const files = [], folders = [], unread = []; // `unread`: folders that did not answer. Nothing is known about their notes, so none of them is gone.
    const walk = async (dir, prefix) => {
      let entries;
      try { entries = await this.limited(fs.promises.readdir(dir, { withFileTypes: true })); } catch (error) { if (gone(error)) return; if (!prefix || error.code === 'ECANCELED') throw error; unread.push(prefix); return; }
      await Promise.all(entries.map(async entry => {
        if (entry.name.startsWith('.')) return;
        const rel = prefix + entry.name;
        if (entry.isDirectory()) { folders.push(rel); await walk(path.join(dir, entry.name), rel + '/'); }
        else if (entry.isFile() && /\.md$/i.test(entry.name)) files.push(rel);
      }));
    };
    await walk(this.root, '');
    return { files: files.sort(), folders: folders.sort(), unread };
  }
  /** Paths of everything that is not a note: pictures, PDF, tables. Asked for only when a note with links to files moves. `skipped`: a folder could not be read. */
  async others() {
    const found = []; let skipped = false;
    const walk = async (dir, prefix) => {
      let entries;
      try { entries = await this.limited(fs.promises.readdir(dir, { withFileTypes: true })); } catch (error) { if (!prefix) throw error; skipped ||= !gone(error); return; }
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
    const { files, folders, unread } = await this.list();
    this.watchFolders(folders);
    const notes = await this.readNotes(files);
    await this.look([...['first-seen.json', 'state.json', 'links.json'].map(name => path.join(this.own, name)), ...this.trashNames().map(name => path.join(this.own, 'trash', name)), ...this.recordWork(() => ({ names: this.growthNames() })).names?.map(name => path.join(this.own, 'growth', name)) ?? []]);
    this.recordWork(() => this.markFirst(notes));
    await this.attachRecords(notes).catch(error => this.onError(error));
    let lostGrowth = []; this.recordWork(() => { lostGrowth = this.attachGrowth(notes); });
    this.recordWork(() => this.watchRecords());
    this.ready = true;
    // macOS drops events for a short time after a watcher starts, so look once more.
    this.settling = setTimeout(() => { if (!this.closed) void this.refresh(); }, 1000);
    if (this.pending.size || this.rescan) this.schedule();
    for (const note of notes.filter(note => note.away).sort((a, b) => b.updated - a.updated)) void this.want(path.join(this.root, note.path));
    return { root: this.root, name: path.basename(this.root), notes, folders, unread, starred: this.readState().starred, trash: this.listTrash(), lostGrowth, links: this.readJson(path.join(this.own, 'links.json'))?.value };
  }
  async readNotes(files) {
    const notes = [], doubtful = [];
    let next = 0, stuck = false;
    const read = async (rel, full, stat) => {
      try {
        let bytes = null; if (stat.size <= MAX_NOTE) for (let i = 1; ; i++) {
          if (stuck) throw awayError(full); // The threads for files are taken by reads that do not end.
          bytes = this.cloud.isBlank(full, stat) ? Buffer.alloc(0) : await this.limited(fs.promises.readFile(full), READ_WAIT); if (bytes.length >= stat.size) break;
          if (i === 5) throw awayError(full); await sleep(10); stat = await fs.promises.stat(full); // Being written, or iCloud answered with less than there is.
        }
        notes.push(this.remember(rel, this.describe(rel, bytes, stat), stat));
      } catch (error) { if (error.code === 'ETIMEDOUT') stuck = true; if (isPassing(error)) notes.push(this.rememberAway(rel, stat)); else if (!gone(error)) notes.push(this.unreadable(rel, error)); }
    };
    await Promise.all(Array.from({ length: 32 }, async () => {
      while (next < files.length) {
        const rel = files[next++], full = path.join(this.root, rel);
        let stat; try { stat = await fs.promises.stat(full); } catch (error) { if (!gone(error)) notes.push(this.unreadable(rel, error)); continue; }
        if (stat.blocks === 0 && this.cloud.on && stat.size <= MAX_NOTE) doubtful.push([full, stat, rel]); else await read(rel, full, stat);
      }
    }));
    await this.cloud.look(doubtful);
    for (const [full, stat, rel] of doubtful) if (this.cloud.isAway(full, stat)) notes.push(this.rememberAway(rel, stat)); else await read(rel, full, stat);
    return notes;
  }

  // ── Writing ──────────────────────────────────────────────────────────────
  /**
   * Replace a note only if the file still is what the caller last read (`baseHash`).
   * The new file is complete on disk before it takes the old one's place.
   */
  save(...args) { return this.unlessAway(() => this.saveHere(...args)); }
  /** `{ away: true }`: the file has to come from iCloud first, see `fetch`. Nothing was changed. */
  unlessAway(work) { try { return work(); } catch (error) { if (isAwayError(error)) return { away: true }; throw error; } }
  saveHere(rel, text, baseHash, record = null) {
    const full = this.file(rel);
    if (this.hasDraft(rel)) return { busy: true };
    const current = this.readWhole(full, baseHash);
    if (!current) return this.isLeaving(rel) ? { busy: true } : { missing: true };
    const before = this.describe(rel, current.bytes, current.stat);
    if (before.hash !== baseHash) return { conflict: true, file: this.outside(rel, before, current) };
    if (before.readonly) throw new Error(before.readonly);
    const { raw } = decodeFile(current.bytes);
    const bytes = Buffer.from(encodeText(raw, text), 'utf8');
    if (bytes.equals(current.bytes)) return { hash: before.hash, updated: before.updated, ...(record && this.saveRecord(rel, record)) };
    this.keepHistory(rel, current.bytes);
    const temp = path.join(this.ownFolder('tmp'), randomUUID());
    const old = temp + '.old'; let stat;
    try {
      const tagged = copyToReplace(full, temp); // Permissions come along in any case.
      this.fill(temp, bytes, current.stat.birthtimeMs / 1000); // A `Date` would round it, and by it a note is known again.
      const check = this.readWhole(full, before.hash);
      if (!check) return this.isLeaving(rel) ? { busy: true } : { missing: true };
      if (!check.bytes?.equals(current.bytes)) return { conflict: true, file: this.outside(rel, this.describe(rel, check.bytes, check.stat), check) };
      try { fs.linkSync(full, old); } catch (error) { if (!noLinks(error)) throw error; }
      stat = fs.statSync(temp); // Before it comes to its place: afterwards another program's file could be there already.
      fs.renameSync(temp, full); this.cloud.isHere(full, stat.ino); if (!tagged) this.onError(new Error(`${rel}: Finder 태그를 새 파일로 옮기지 못했습니다.`));
    } finally { fs.rmSync(temp, { force: true }); }
    this.watchLateWrite(rel, old, before.hash);
    const created = madeAt(stat), here = path => pathKey(path) === pathKey(rel);
    // Not every disk keeps the creation date. The list has to know the note by the new one then.
    const goals = this.links?.flatMap(item => item.changes.map(({ goal }) => goal)).filter(goal => goal.created !== created && here(goal.path)) ?? []; for (const goal of goals) goal.created = created;
    if (goals.length || this.links?.some(item => here(item.path))) this.linked(this.links.filter(item => !here(item.path)));
    const saved = this.remember(rel, { hash: hashOf(bytes) }, stat);
    return { ...saved, created, updated: stat.mtimeMs, ...(record && this.saveRecord(rel, record)) };
  }
  /** Has this note, whose file is gone, only got another name that is not reported yet? Written now, it would be there twice. */
  isLeaving(rel) {
    if (Date.now() - this.leaving.get(rel) < LEAVING) return true;
    const known = this.known.get(rel), folder = folderOf(rel), dir = path.dirname(this.file(rel)); if (!known?.ino) return false;
    let names = []; try { names = fs.readdirSync(dir); } catch { /* the folder is gone, too */ }
    const found = names.some(name => /\.md$/i.test(name) && !this.known.has((folder ? folder + '/' : '') + name) && fs.lstatSync(path.join(dir, name), { throwIfNoEntry: false })?.ino === known.ino);
    if (found && this.ready) { this.rescan = true; this.schedule(); } return found;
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
        const { ino } = fs.statSync(temp); moveNew(temp, full); this.cloud.isHere(full, ino); // Fails if the name was taken meanwhile.
      } catch (error) { if (error.code !== 'EEXIST' || exact) throw error; taken.add(pathKey(name + '.md')); continue; }
      finally { fs.rmSync(temp, { force: true }); }
      if (this.ready) this.recordWork(() => this.asideGrowth(rel));
      this.recordWork(() => this.asideRecord(rel, '이전')); // Of a note that is gone or has another name now.
      const kept = record && this.recordWork(() => this.writeRecord(rel, record));
      return { ...this.readOwn(rel), ...kept };
    }
  }
  /** A file that has just come to its place: known, even if its content is not here. */
  readOwn(rel) { try { return this.read(rel); } catch (error) { if (!isAwayError(error)) throw error; const file = this.rememberAway(rel, fs.statSync(this.file(rel))); void this.want(this.file(rel)); return file; } }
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
      this.recordWork(() => { const record = this.recordFile(rel); if (this.isHere(record)) fs.copyFileSync(record, this.recordFile(rel, path.join('history', localDay()))); });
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
    this.recordWork(() => { const record = this.recordFile(rel); if (this.isHere(record)) fs.copyFileSync(record, file.replace(/\.md$/, '.json')); });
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
    return this.versions.some(({ file, size }) => { if (size !== bytes.length) return false; try { const found = this.readHere(file); return found.stat.mtimeMs <= placed && found.bytes.equals(bytes); } catch { return false; } });
  }
  /** A version somebody else wrote, ready to be reported. */
  outside(rel, file, { bytes, stat }) { return this.remember(rel, { ...file, earlier: Boolean(bytes?.length) && this.inHistory(bytes, stat) }, stat); }
  /** Move a note to Folio's trash, unless it changed since the caller read it. `known` is the caller's record of it. */
  trash(...args) { return this.unlessAway(() => this.trashHere(...args)); }
  trashHere(rel, baseHash, known = null) {
    if (this.hasDraft(rel)) throw new Error(UNSAVED);
    const current = this.readSettled(this.file(rel), baseHash);
    if (!current) return { missing: true };
    const file = this.describe(rel, current.bytes, current.stat);
    if (file.hash !== baseHash) return { conflict: true, file: this.outside(rel, file, current) };
    const id = randomUUID(), dir = this.ownFolder('trash');
    // Nothing that was not read may go away with the note. What we have read before is known, wherever its content is now.
    const unread = [], stamp = full => { const stat = fs.statSync(full, { throwIfNoEntry: false }); return stat && FolderVault.stamp(stat); };
    this.recordWork(() => { const full = this.recordFile(rel), now = stamp(full); if (now && !this.isHere(full) && !(known && FolderVault.sameStamp(this.recordStamps.get(rel), now))) unread.push(full); });
    this.recordWork(() => { const full = this.growthFile(rel); if (stamp(full) && !this.isHere(full)) unread.push(full); });
    if (unread.length) throw awayError(unread[0]);
    let record = known ? this.fileRecord(known) : undefined; if (!record) this.recordWork(() => { record = this.readJson(this.recordFile(rel), { strict: true })?.value; });
    let growth; this.recordWork(() => { growth = this.loadGrowth(this.growthFile(rel)) ?? undefined; });
    fs.writeFileSync(path.join(dir, id + '.json'), JSON.stringify({ path: rel, deletedAt: Date.now(), record, growth }), { mode: 0o600 });
    fs.renameSync(this.file(rel), path.join(dir, id + '.md'));
    this.known.delete(rel);
    this.recordWork(() => { if (record) fs.rmSync(this.recordFile(rel), { force: true }); }); this.records.delete(rel); this.recordStamps.delete(rel);
    if (growth) this.recordWork(() => { fs.rmSync(this.growthFile(rel), { force: true }); });
    return { item: { ...file, id, record, growth, deletedAt: Date.now() } };
  }
  trashFile(id, extension) { if (!/^[0-9a-f-]{36}$/.test(id)) throw new Error('휴지통 항목이 올바르지 않습니다.'); return path.join(this.ownFolder('trash'), id + extension); }
  trashNames() { try { return fs.readdirSync(path.join(this.own, 'trash')).filter(name => ['.json', '.md'].some(end => name.endsWith(end)) && ['.json', '.md'].every(end => fs.lstatSync(path.join(this.own, 'trash', name.replace(/\.[^.]+$/, end)), { throwIfNoEntry: false })?.isFile())); } catch { return []; } }
  listTrash(ids = this.trashNames().filter(name => name.endsWith('.json')).map(name => name.slice(0, -5))) {
    return ids.flatMap(id => {
      try {
        const meta = this.readJson(this.trashFile(id, '.json'))?.value, full = this.trashFile(id, '.md'); if (!meta) return []; // Not here yet: it is told when it comes.
        let file; try { const found = this.readBytes(full); if (!found) return []; if (found.bytes?.length < found.stat.size) throw awayError(full); file = this.describe(String(meta.path), found.bytes, found.stat); } catch (error) { if (!isAwayError(error)) throw error; void this.want(full); file = this.notHere(String(meta.path), fs.statSync(full)); }
        return [{ ...file, id, record: meta.record, growth: readGrowth(meta.growth) ?? undefined, deletedAt: meta.deletedAt }];
      } catch { return []; }
    });
  }
  restore(id) {
    const [item] = this.listTrash([id]);
    if (!item) throw new Error('휴지통에서 노트를 찾지 못했습니다.');
    if (item.folder) this.mkdir(item.folder);
    const taken = this.namesIn(item.folder);
    const base = path.basename(item.path).replace(/\.md$/i, '');
    const name = uniqueName(base, value => taken.has(pathKey(value + '.md')));
    const rel = (item.folder ? item.folder + '/' : '') + name + '.md';
    moveNew(this.trashFile(id, '.md'), this.file(rel));
    this.recordWork(() => this.asideRecord(rel, '이전'));
    const kept = item.record && this.recordWork(() => { this.keepStamp(rel, this.writeJson(this.recordFile(rel), item.record)); });
    this.recordWork(() => this.asideGrowth(rel));
    const back = item.growth ? this.saveGrowth(rel, item.growth) : {};
    if (!back.recordFailed) fs.rmSync(this.trashFile(id, '.json'), { force: true }); // Without its note it is not listed, but nothing is lost.
    return { ...this.readOwn(rel), record: item.record, growth: item.growth, ...kept };
  }
  async purge(id) { await this.discard(this.trashFile(id, '.md')); fs.rmSync(this.trashFile(id, '.json'), { force: true }); }
  readState(strict = false) {
    const file = path.join(this.own, 'state.json'); let state = {};
    try { this.ownStat(file); state = this.readJson(file, { strict: true })?.value ?? {}; } catch (error) { if (strict && isPassing(error)) throw new Error('iCloud에서 즐겨찾기 목록을 아직 받지 못해 바꾸지 않았습니다. 잠시 후 다시 시도해 주세요.'); }
    return { ...state, starred: Array.isArray(state.starred) ? state.starred.filter(item => typeof item === 'string') : [] };
  }
  setStarred(starred) {
    const state = this.readState(true), temp = path.join(this.ownFolder('tmp'), randomUUID()), file = path.join(this.own, 'state.json'); // A list that is there and cannot be read is not replaced.
    let aside; if (this.ownStat(file) && !this.readJson(file)) { aside = `.folio/state (읽지 못함 ${randomUUID().slice(0, 8)}).json`; moveNew(file, path.join(this.root, aside)); } // Nor one that cannot be understood.
    fs.writeFileSync(temp, JSON.stringify({ ...state, version: 1, starred }, null, 2), { mode: 0o600 });
    fs.renameSync(temp, file); // Replaces a link, never what it points to.
    return { aside };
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
    this.watchers?.forEach(watcher => watcher.close()); this.watchers = new Map(); if (this.closed) return;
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
  /** Which names are there now? What is in the notes is not read again. */
  refreshNames() { this.namesOnly = true; return this.check(); }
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
      const full = path.join(this.root, rel), same = Boolean(now) && FolderVault.sameStamp(known?.stamp, FolderVault.stamp(now));
      // Tried in vain, and here now: Finder or another app has read it. Unsaved text may wait for that.
      if (now && known && !known.away && this.fetcher?.failed(full) && !this.cloud.isAway(full, now)) { this.fetcher.forget(full); this.onChange({ here: [rel] }); }
      // Only its content came or went: iCloud reports that like a change. Reading would bring back what macOS has just taken away to get space.
      if (same && !known.away) return null;
      if (now && now.size <= MAX_NOTE && this.cloud.isAway(full, now)) { if (known?.away && !same) known.stamp = FolderVault.stamp(now); void this.want(full); return null; } // Its end is reported by `fetched`.
      let found; try { found = this.readBytes(full); } catch (error) { if (!isPassing(error)) throw error; void this.want(full); return null; }
      if (!found) return null;
      if (found.bytes?.length < found.stat.size) { if (attempt < 20) { await sleep(attempt < 4 ? 40 : 100); continue; } if (known?.away) this.onChange({ away: [{ path: rel, reason: 'short' }] }); return null; } // A part of a text is no version of it.
      const file = this.describe(rel, found.bytes, found.stat);
      if (known?.away) { if (known !== this.known.get(rel)) return null; return Object.assign(this.remember(rel, file, found.stat), { arrived: true }); }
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
    const everything = scan; if (this.namesOnly) scan = true; this.namesOnly = false;
    const change = { changed: [], added: [], removed: [], renamed: [], records: [], growth: [], folders: null }, growth = this.pendingGrowth || scan; this.pendingGrowth = false;
    for (const rel of names) {
      if (this.known.has(rel) && fs.existsSync(path.join(this.root, rel))) { const file = await this.attempt(rel, () => this.changed(rel)); if (file) change.changed.push(file); }
      else scan = true;
    }
    if (scan) {
      let { files, folders, unread } = await this.list(), present = new Set(files);
      const absent = () => [...this.known].filter(([rel]) => !present.has(rel) && !unread.some(folder => rel.startsWith(folder))), again = async ms => { await sleep(ms); ({ files, folders, unread } = await this.list()); present = new Set(files); };
      // A replace by another app can look like a short absence.
      if (absent().length) await again(150);
      // When two Macs wrote, iCloud moves one text to "이름 2.md" and puts the other one at the old name. That is a note of its own and no rename.
      // Which of the two it is shows in a moment. Until then nothing is said about both, and the other notes go on.
      const held = new Set(), now = Date.now(); for (const [rel, since] of this.leaving) if (present.has(rel) || (!this.known.has(rel) && now - since >= LEAVING)) this.leaving.delete(rel);
      for (const [rel] of absent()) {
        const beside = files.filter(name => !this.known.has(name) && name.startsWith(rel.slice(0, -3) + ' ') && /^ \d+\.md$/i.test(name.slice(rel.length - 3))); if (!beside.length) continue;
        if (!this.leaving.has(rel)) this.leaving.set(rel, now); if (now - this.leaving.get(rel) < MAYBE_BACK) for (const name of [rel, ...beside]) held.add(name);
      }
      if (held.size) setTimeout(() => { if (!this.closed) void this.refreshNames(); }, 300).unref();
      const missing = absent().filter(([rel]) => !held.has(rel));
      for (const rel of files) {
        if (held.has(rel)) continue;
        if (this.known.has(rel)) { if (everything) { const file = await this.attempt(rel, () => this.changed(rel)); if (file) change.changed.push(file); } continue; }
        const full = path.join(this.root, rel); let found, file;
        try { found = this.readBytes(full); if (found?.bytes?.length < found?.stat.size) throw awayError(full); }
        catch (error) {
          if (!isPassing(error)) { this.onError(error); change.added.push(this.unreadable(rel, error)); continue; }
          const stat = fs.statSync(full, { throwIfNoEntry: false }); if (!stat) continue; found = { stat, bytes: null }; file = this.notHere(rel, stat); void this.want(full);
        }
        if (!found) continue;
        file ??= this.describe(rel, found.bytes, found.stat);
        const at = missing.findIndex(([, known]) => known.ino === found.stat.ino), moved = ({ stamp }) => stamp.slice(stamp.indexOf(':')), date = `0${moved({ stamp: FolderVault.stamp(found.stat) })}`;
        // Without its text, a note under a new name is known by size and date.
        const same = at >= 0 ? at : missing.findIndex(([, known]) => found.stat.size > 0 && (file.away || known.away ? FolderVault.sameStamp(`0${moved(known)}`, date) : known.hash === file.hash));
        if (same >= 0) {
          const [[from, known]] = missing.splice(same, 1);
          this.known.delete(from); this.leaving.set(from, Date.now());
          this.recordWork(() => this.moveRecord(from, rel)); this.recordWork(() => this.moveGrowth(from, rel));
          change.renamed.push({ from, to: rel });
          if (file.away) { this.known.set(rel, { ...known, ino: found.stat.ino }); continue; } // What we know of it stays; `changed` brings what is new.
          if (known.away) file.arrived = true;
          if (known.away || known.hash !== file.hash) change.changed.push(file);
        } else { change.added.push(file); if (file.away) { this.rememberAway(rel, found.stat); file.seq = this.seq; continue; } }
        this.remember(rel, file, found.stat);
      }
      for (const [rel] of missing) if (!fs.existsSync(path.join(this.root, rel))) { this.known.delete(rel); this.leaving.delete(rel); change.removed.push(rel); }
      change.folders = folders;
      this.watchFolders(folders);
      if (this.rescan) this.schedule(); // Files may have arrived in a new folder before it was watched.
    }
    // A record may arrive before or after the text it describes.
    const arrived = change.changed.filter(file => file.arrived);
    if (arrived.length) {
      await this.attachRecords(arrived, [...this.known.keys()]).catch(error => this.onError(error)); this.recordWork(() => this.markFirst(arrived));
      for (const file of arrived) this.recordWork(() => { const growth = this.loadGrowth(this.growthFile(file.path)); if (growth) file.growth = growth; });
    }
    const touched = new Set([...change.changed, ...change.added].filter(file => !file.arrived).map(file => file.path));
    if (recordNames.size || touched.size || everything) for (const rel of this.known.keys()) {
      if (this.known.get(rel).away) continue; // Comes with its text.
      if (!touched.has(rel) && !(everything && this.records.has(rel)) && !(recordNames.size && recordNames.has(pathKey(this.recordName(rel).split(path.sep).join('/'))))) continue;
      this.recordWork(() => { let record; try { record = this.newRecord(rel); } catch (error) { if (!isPassing(error)) throw error; void this.want(this.recordFile(rel)); } if (record) change.records.push({ path: rel, record }); });
    }
    if (recordNames.size) this.recordWork(() => { change.records.push(...this.strayRecords(recordNames)); }); // After the own ones, which count more.
    for (const file of change.changed) if (!file.arrived) this.recordWork(() => { const record = this.historyRecord(file.path, file.text); if (record) change.records.push({ path: file.path, record }); });
    if (change.added.length) this.recordWork(() => { change.lostGrowth = this.attachGrowth(change.added, [...this.known.keys()]); });
    if (growth) this.recordWork(() => { change.growth = this.newGrowth(); });
    if (this.closed) return; if (change.growth.length || change.records.length || change.changed.length || change.added.length || change.removed.length || change.renamed.length || change.folders) this.onChange(change);
  }
  /**
   * Records that came here and belong to no note by name: one from another Mac beside ours (`회의 2.json`), or one whose
   * note was renamed while the record was only in iCloud.
   */
  strayRecords(keys) {
    const top = path.join(this.own, 'authorship'), found = [], own = new Map([...this.known.keys()].map(rel => [pathKey(this.recordName(rel)), rel]));
    for (const key of keys) {
      if (own.has(key) || !fs.existsSync(path.join(top, key))) continue;
      const value = this.readJson(path.join(top, key))?.value; if (!value?.hash || typeof value.text !== 'string') continue;
      const beside = COPY.test(key) && own.get(key.replace(COPY, '$1.json')); if (beside && !this.known.get(beside).away) { found.push({ path: beside, record: value, copy: true }); continue; }
      const size = Buffer.byteLength(value.text), free = [...this.known].filter(([rel, known]) => !known.away && Number(known.stamp.split(':')[1]) === size && !fs.existsSync(this.recordFile(rel)));
      const same = free.filter(([rel]) => { try { const now = this.readBytes(this.file(rel)); return Boolean(now?.bytes) && textHash(decodeFile(now.bytes)?.text ?? '') === value.hash; } catch { return false; } }); // Not `read`: a change nobody has reported yet would never be.
      if (same.length === 1) found.push({ path: same[0][0], record: value });
    }
    return found;
  }
  async close() {
    this.closed = true; this.endWaiting(); this.fetcher?.stop(); this.cloud.stop();
    this.watchers?.forEach(watcher => watcher.close()); clearTimeout(this.timer); clearTimeout(this.settling);
    for (const { finish } of [...this.late.values()]) finish();
    await this.working;
  }
}
