// One folder that Folio already uses, for a command that runs for a moment next to Folio, Obsidian and other agents.
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { absorbed, declared, follow, fromRecord, newId, overlay, toRecord } from '../authorship/core.js';
import { isAwayError } from '../desktop/cloud.mjs';
import { FolderVault, textHash } from '../desktop/folder-vault.mjs';
import { claimsHuman } from '../notes.js';
import { alreadyIn, merge3 } from '../shared/merge.js';
import { invalidTitle, isHidden, pathKey, safeName } from '../shared/names.js';
import { judge, put, Refused, withoutLater } from './text.js';

const number = (name, fallback) => { const value = Number(process.env[name]); return Number.isFinite(value) && value > 0 ? value : fallback; }; // For the tests.
const PATIENCE = number('FOLIO_WAIT_MS', 8000);   // How long another program may take to save its text.
const SETTLE = number('FOLIO_SETTLE_MS', 3000);   // Obsidian saves up to 2 s after the first letter, and may not look at the file again.
const FETCH = number('FOLIO_FETCH_MS', 60_000);   // How long a note may take to come from iCloud. The first ones have taken up to 48 s.
const LOCK_LIFE = 60_000, REPAIRS = 5, EMPTY_WAIT = 2500, VERSIONS = 20;
const LOOKS = 10, TORN = 10; // How often a note is read again when it changes in the middle: at once, and after a pause.
const RECORD_WAIT = 300; // An app writes the record right after the text.
export const ADDED = '추가 전', REPLACED = '교체 전';
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const pause = ms => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
const OTHER = '.folio가 없는 폴더에서는 folio 명령을 쓰지 않습니다. 일반 Obsidian 보관함의 노트에는 [!ai] 콜아웃과 authorship 속성으로 표시하세요.';

/** The folder given, or the nearest one above `cwd`. Never made, never guessed. */
export function findRoot(given, cwd) {
  const isDir = dir => { try { return fs.lstatSync(dir).isDirectory(); } catch { return false; } };
  if (given !== undefined) { const root = path.resolve(cwd, given); if (!isDir(path.join(root, '.folio'))) throw new Refused('no-folder', `${given}: ${OTHER}`); return fs.realpathSync(root); }
  for (let dir = fs.realpathSync(cwd); ; dir = path.dirname(dir)) {
    if (isDir(path.join(dir, '.folio'))) return dir;
    // Another vault inside a Folio folder is not a part of it.
    if (isDir(path.join(dir, '.obsidian')) || path.dirname(dir) === dir) throw new Refused('no-folder', `${OTHER} 폴더를 직접 정하려면 --vault를 쓰세요.`);
  }
}

export class Folder {
  constructor(root) {
    this.late = []; this.bases = new Map(); this.warnings = []; this.stopped = false; this.copy = null;
    this.files = new FolderVault(root, { fetching: null, onChange: change => { for (const file of change.late ?? []) { this.late.push(file); if (file.told) this.warnings.push(file.told); } }, onError: error => this.warnings.push(error.message) });
    this.root = this.files.root; this.files.checkOwn();
  }
  /** `업무/회의`, `업무/회의.md` or a full path, as the name on the disk. Links are refused, wherever they lead. */
  path(name) {
    const outside = () => new Refused('no-folder', `${name || '(빈 경로)'}: 이 폴더 안의 노트 경로가 아닙니다.`);
    let rel = name; if (path.isAbsolute(name)) { let dir = path.dirname(name); try { dir = fs.realpathSync(dir); } catch { /* refused below or made later */ } rel = path.relative(this.root, path.join(dir, path.basename(name))); }
    rel = rel.split(path.sep).join('/'); if (!/\.md$/i.test(rel)) rel += '.md';
    if (isHidden(rel) || rel.split('/').some(part => !part || part === '..')) throw outside();
    const parts = []; let dir = this.root;
    for (const part of rel.split('/')) {
      let stat; try { stat = fs.lstatSync(path.join(dir, part), { throwIfNoEntry: false }); } catch (error) { if (error.code === 'ENAMETOOLONG') throw new Refused('usage', `${name}: 이름이 너무 깁니다.`); throw error; } if (stat?.isSymbolicLink()) throw new Refused('no-folder', `${name}: 바로가기를 거치는 경로는 쓰지 않습니다.`);
      let real = part; if (stat) { const names = fs.readdirSync(dir); real = names.includes(part) ? part : names.find(item => pathKey(item) === pathKey(part)) ?? part; }
      parts.push(real); dir = path.join(dir, real);
    }
    try { this.files.file(parts.join('/')); } catch { throw outside(); }
    return parts.join('/');
  }

  // ── Reading ──────────────────────────────────────────────────────────────
  /** Bring a note and its record here from iCloud, before anything is read or locked. What does not come in time is refused: nothing is written on top of it. */
  async bring(rel) {
    const end = Date.now() + FETCH, note = this.files.file(rel), record = this.files.recordFile(rel), top = path.join(this.files.own, 'authorship');
    const get = async full => { for (let i = 0; ; i++) { if (!fs.existsSync(full) || this.files.isHere(full)) return ''; const reason = await this.files.cloud.fetch(full, Math.max(1, end - Date.now())); if (!reason || reason === 'gone' || reason === 'slow' || i === 2 || Date.now() > end) return reason; await sleep(300); } };
    if (!fs.existsSync(note)) return;
    // Without a record under its name, the note may have been renamed: then one of those without a note is its.
    const stray = fs.existsSync(record) || !this.files.ownStat(top) ? [] : fs.readdirSync(top, { recursive: true }).filter(name => name.endsWith('.json') && !fs.existsSync(path.join(this.root, name.slice(0, -5) + '.md'))).map(name => path.join(top, name)).filter(full => !this.files.isHere(full));
    const [text, own, ...others] = await Promise.all([note, record, ...stray.slice(0, 8)].map(get));
    if (text) throw this.notHere(rel); if (own) throw new Refused('away', `${rel}: iCloud에서 이 노트의 출처 기록을 아직 받지 못했습니다. 누가 쓴 글인지 알 수 없어 읽거나 쓰지 않았습니다. 잠시 후 다시 실행해 주세요.`);
    if (others.some(Boolean) || stray.length > 8) this.warnings.push(`${rel}: iCloud에서 받지 못한 출처 기록이 있어서, 이름을 바꾼 노트라면 종류가 실제와 다를 수 있습니다.`);
  }
  notHere(rel) { return new Refused('away', `${rel}: iCloud에서 아직 받지 못한 노트입니다. 빈 노트가 아닙니다. 읽거나 쓰지 않았습니다. 인터넷 연결을 확인하고 잠시 후 다시 실행해 주세요.`); }
  marksFor(rel, text, stored) {
    if (stored && stored.version > 1) throw new Refused('unreadable', `${rel}: 이 버전의 folio가 모르는 새 형식의 출처 기록이 있어서 쓰지 않습니다.`);
    const recorded = stored && fromRecord(stored); let marks = recorded ? follow(recorded, stored.text, text) : declared(text, { first: !stored && claimsHuman(text) && this.files.firstSeen().has(textHash(text)) });
    return recorded && marks !== recorded ? overlay(marks, declared(text, { property: false })) : marks;
  }
  /** The note as it is on the disk now. `claim` moves the record of a renamed note to its new name. */
  load(rel, options) { try { return this.loadHere(rel, options); } catch (error) { if (isAwayError(error)) throw this.notHere(rel); throw error; } }
  loadHere(rel, { claim = false } = {}) {
    let file = null; const end = Date.now() + EMPTY_WAIT, record = () => { this.files.records.delete(rel); return this.files.newRecord(rel); };
    for (;;) { // Another program may have emptied the file and be about to fill it.
      file = this.files.read(rel); if (!file) throw new Refused('not-found', `${rel}: 노트가 없습니다.`);
      if (file.readonly) throw new Refused('unreadable', `${rel}: ${file.readonly}`);
      if (file.text || Date.now() > end || (Date.now() - file.updated > EMPTY_WAIT && !record()?.text)) break;
      pause(50);
    }
    let stored = record();
    if (!stored && !fs.existsSync(this.files.recordFile(rel))) { const orphans = claim ? this.files.orphanRecords() : this.orphans ??= this.files.orphanRecords(), name = orphans.get(textHash(file.text)); if (name) { if (claim) { this.files.adoptRecord(name, rel); stored = record(); } else stored = this.files.readJson(path.join(this.files.own, 'authorship', name))?.value; } }
    return { rel, text: file.text, hash: file.hash, updated: file.updated, marks: this.marksFor(rel, file.text, stored), recorded: Boolean(stored), fits: stored?.hash === textHash(file.text), made: stored?.file };
  }
  /** Which file and which record are there now. */
  stamps(rel) { return [this.files.file(rel), this.files.recordFile(rel)].map(file => { const stat = fs.statSync(file, { throwIfNoEntry: false }); return stat ? FolderVault.stamp(stat) : 'gone'; }).join(' '); }
  /** Text, file number and record of one and the same moment, or null when they change all the time. */
  look(rel) {
    for (let i = 0; i < LOOKS; i++) { const stamp = this.stamps(rel), file = this.inode(rel); if (!file) return { stamp, missing: true }; const note = this.load(rel); if (this.stamps(rel) === stamp) return { ...note, stamp, file }; pause(10); }
    return null;
  }
  /** Every note, without its marks. `away`: only its name is here. */
  async all() { const { files, unread } = await this.files.list(); if (unread.length) this.warnings.push(`폴더 ${unread.length}개를 읽지 못해 그 안의 노트는 찾아보지 못했습니다.`); return (await this.files.readNotes(files)).filter(file => !file.readonly || file.away).sort((a, b) => a.path < b.path ? -1 : 1); }

  // ── One command at a time ────────────────────────────────────────────────
  /** Folio and Obsidian do not know this lock. It keeps commands apart, for the few milliseconds of a write. */
  async lock(end) {
    const file = path.join(this.files.own, 'lock'), id = randomUUID(), read = () => { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; } };
    for (;;) {
      const temp = path.join(this.files.ownFolder('tmp'), randomUUID()); fs.writeFileSync(temp, JSON.stringify({ id, pid: process.pid, time: Date.now() }), { flag: 'wx', mode: 0o600 });
      try { try { fs.linkSync(temp, file); } catch (error) { if (error.code === 'EEXIST') throw error; fs.writeFileSync(file, fs.readFileSync(temp), { flag: 'wx', mode: 0o600 }); } return () => { if (read()?.id === id) fs.rmSync(file, { force: true }); }; }
      catch (error) { if (error.code !== 'EEXIST') throw error; } finally { fs.rmSync(temp, { force: true }); }
      const held = read() ?? { time: fs.statSync(file, { throwIfNoEntry: false })?.mtimeMs ?? Date.now(), pid: process.pid }; if (!this.alive(held)) this.breakLock(file, held);
      if (Date.now() > end) throw new Refused('busy', '다른 folio 명령이 이 폴더에 쓰고 있습니다. 잠시 후 다시 실행해 주세요. 쓰지 않았습니다.');
      await sleep(15 + Math.random() * 25);
    }
  }
  alive({ pid, time }) { if (Math.abs(Date.now() - time) > LOCK_LIFE) return false; try { process.kill(pid, 0); return true; } catch (error) { return error.code !== 'ESRCH'; } }
  /** Several may see the same dead lock. Whoever took a living one away by mistake puts it back. */
  breakLock(file, dead) {
    const aside = path.join(this.files.temp, randomUUID()); try { fs.renameSync(file, aside); } catch { return; }
    try { if (JSON.parse(fs.readFileSync(aside, 'utf8')).id !== dead.id) fs.linkSync(aside, file); } catch { /* somebody holds it again */ } finally { fs.rmSync(aside, { force: true }); }
  }
  /** Runs `work` alone. `null` from it means that another program has unsaved text: try again until the time is up. */
  async alone(work) {
    const end = Date.now() + PATIENCE;
    for (;;) {
      const release = await this.lock(end); let done; try { done = await work(); } finally { release(); }
      if (done) return done;
      if (Date.now() > end || this.stopped) throw new Refused('busy', '다른 앱에 저장하지 않은 글이 있는 노트입니다. 그 글을 덮어쓰지 않으려고 쓰지 않았습니다. 잠시 후 다시 실행해 주세요.');
      await sleep(100);
    }
  }
  /** As the apps do: the list of notes marked human has to exist before the first record. */
  async prepare() { if (this.files.isNew()) this.files.markFirst(await this.files.readNotes((await this.files.list()).files)); }

  // ── Writing ──────────────────────────────────────────────────────────────
  who({ agent, model }) { const now = new Date(), pad = value => String(value).padStart(2, '0'); return { id: newId(), agent, model, time: now.toISOString(), day: `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}` }; }
  /** The record also has the number of the file that a command made last. The apps leave it out, so it tells their files from ours. */
  recordWith(marks, text, file) { return { ...toRecord(marks, text), ...(file && { file }) }; }
  /** Save text and record. The other side's record is taken in, as in the apps. */
  settleRecord(rel, { text, marks }, result, file) {
    for (let i = 0; i < 10; i++) {
      if (result.recordFailed !== undefined || result.missing) return false;
      if (!result.record) return true;
      const found = absorbed(marks, text, result.record); if (found) marks = found.marks; if (found && !found.write) return true;
      result = this.files.saveRecord(rel, this.recordWith(marks, text, file));
    }
    return false;
  }
  /** `change(note)` says what to do with the text that is there now, so it can be asked again after a conflict. */
  async commit(rel, change, { version = '' } = {}) {
    return this.alone(async () => {
      await this.prepare();
      for (let i = 0; i < 20; i++) {
        const note = this.load(rel, { claim: true }), next = change(note); if (!next) return { note, text: note.text, marks: note.marks, same: true };
        if (this.files.hasDraft(rel)) return null;
        const kept = version && this.files.keepVersion(rel, note.hash, version, version === ADDED ? VERSIONS : 0);
        const result = this.files.save(rel, next.text, note.hash);
        if (result.busy) return null; if (result.away) throw this.notHere(rel);
        if (result.conflict) { pause(20); continue; }
        if (result.missing) throw new Refused('not-found', `${rel}: 노트가 방금 사라졌습니다.`);
        this.bases.set(note.hash, note.text); const file = this.inode(rel); return { note, ...next, kept, file, recorded: this.settleRecord(rel, next, this.files.saveRecord(rel, this.recordWith(next.marks, next.text, file)) ?? {}, file) };
      }
      return null;
    });
  }
  async add(rel, text, who) {
    const cut = rel.lastIndexOf('/'), dir = cut < 0 ? '' : rel.slice(0, cut), title = rel.slice(cut + 1).replace(/\.md$/i, '');
    if (rel.split('/').some((part, i, all) => invalidTitle(i === all.length - 1 ? title : part)) || safeName(title) !== title.normalize('NFC')) throw new Refused('usage', `${rel}: 이름에 쓸 수 없는 글자가 있거나 이름이 너무 깁니다.`);
    return this.alone(async () => {
      await this.prepare(); const taken = () => new Refused('exists', `${rel}: 같은 이름의 노트가 이미 있습니다. 쓰지 않았습니다. 그 노트에 더하려면 append를, 새 노트로 두려면 다른 이름을 쓰세요.`);
      if (fs.existsSync(this.files.file(rel))) throw taken();
      const next = put({ text: '', marks: { runs: [], origins: {} } }, { from: 0, to: 0, insert: text }, who);
      const old = this.files.recordFile(rel); if (fs.existsSync(old)) fs.renameSync(old, old.replace(/\.json$/, ` ${randomUUID().slice(0, 8)}.json`)); // Of a note that has another name now.
      try { const file = this.files.create(dir, title.normalize('NFC'), next.text, { record: toRecord(next.marks, next.text), exact: true }); return { note: { text: '' }, ...next, file: this.inode(rel), recorded: this.settleRecord(rel, next, file.recordFailed === undefined ? {} : file) }; }
      catch (error) { if (error.code === 'EEXIST') throw taken(); throw error; }
    });
  }
  /**
   * Obsidian and Folio had time to save now. Text of ours that they wrote over goes in again, and text they
   * wrote into the file we replaced goes into the note.
   */
  async keep(rel, first, change, body, passage) {
    let last = first, repaired = 0, torn = 0, end = Date.now() + SETTLE, seen = '', gone = '';
    const again = result => { if (result.same) return; last = { ...last, ...result }; end = Date.now() + SETTLE; seen = ''; };
    const mine = Object.keys(first.marks.origins).find(id => first.marks.origins[id].how === 'command' && !first.note.marks?.origins[id]);
    const unsure = () => new Refused('not-kept', `${rel}: 썼지만 노트가 계속 바뀌어 확인하지 못했습니다. 글이 빠졌을 수 있으니 folio read로 확인하세요.`);
    /** `lost` is written again, `late` as well if no record comes. Everything else stays as it is. */
    const stateOf = note => {
      if (!note.text && last.text) return 'empty';
      const theirs = withoutLater(note, last.marks), state = judge(last, note, mine, body, passage); if (state !== 'lost') return state;
      // Folio puts a new file in the place of the old one, with its record, and had read ours: there it is no accident.
      // Another command does the same, but only adds to what it finds.
      return gone || ([last.file, note.made].includes(note.file) || theirs !== note.text ? 'lost' : note.fits ? 'undone' : 'late');
    };
    /** Other commands write text and record in one go, so nothing of theirs is half done here. With `finish`, the record is written, too. */
    const check = finish => this.alone(async () => {
      const note = this.look(rel); if (!note) return { state: 'torn' }; if (note.missing) return { state: 'missing' };
      const state = stateOf(note), found = { state, stamp: note.stamp }; if (!finish || ['lost', 'late', 'empty'].includes(state)) return found;
      if (!note.fits && note.text !== last.text && Math.abs(Date.now() - note.updated) < RECORD_WAIT && Date.now() < end + SETTLE) return { ...found, soon: true };
      try {
        const back = state !== 'kept' && last.note.marks && note.text === last.note.text; if (back && note.fits) return { ...found, ok: true };
        const marks = back ? last.note.marks : follow(last.marks, last.text, note.text); if (!back) this.files.records.delete(rel);
        return { ...found, ok: this.settleRecord(rel, { text: note.text, marks }, this.files.saveRecord(rel, this.recordWith(marks, note.text, note.made)), note.made) };
      } catch (error) { this.warnings.push(error.message); return { ...found, ok: last.recorded }; }
    });
    try {
      for (;;) {
        while (this.late.length) {
          const file = this.late[0], result = await this.takeLate(rel, this.bases.get(file.base) ?? last.note.text, file); this.late.shift(); // Not before: see `close`.
          // If our text had been written over before, what we wrote is still the measure.
          if (!result.same && judge(last, result, mine, body, passage) === 'kept') again({ ...result, note: { text: file.text } }); else { end = Date.now() + SETTLE; seen = ''; }
        }
        if (this.stopped) { await this.files.close(); if (this.late.length) continue; await check(true).catch(error => this.warnings.push(error.message)); throw new Refused('not-kept', `${rel}: 쓰기는 했지만 도중에 멈춰서 글이 남았는지 확인하지 못했습니다. folio read로 확인하세요.`); }
        const finish = Date.now() > end && !this.files.late.size; if (!finish && this.stamps(rel) === seen) { await sleep(60); continue; }
        // With our own text there is nothing to judge, and no need to wait for other commands.
        const same = () => { const note = this.look(rel); return note?.text === last.text ? { state: 'kept', stamp: note.stamp, ok: last.recorded } : null; };
        const found = (!finish && same()) || await check(finish).catch(error => { const found = finish && error.code === 'busy' && same(); if (!found) throw error; this.warnings.push(error.message); return found; }); let { state } = found;
        if (state === 'missing') throw new Refused('not-kept', `${rel}: 쓴 직후 노트가 옮겨지거나 지워졌습니다.`);
        if (state === 'torn') { if (++torn === TORN) throw unsure(); await sleep(60); continue; }
        if (state === 'late' && Date.now() < end + SETTLE) { const until = Date.now() + RECORD_WAIT; while (Date.now() < until && this.stamps(rel) === found.stamp) await sleep(20); if (this.stamps(rel) !== found.stamp) continue; }
        if (state === 'lost' || state === 'late') {
          if (repaired === REPAIRS) throw new Refused('not-kept', `${rel}: 다른 앱이 계속 덮어써서 글이 노트에 남지 않았습니다.`);
          const result = await this.commit(rel, note => ['lost', 'late'].includes(stateOf({ ...note, file: this.inode(rel) })) ? change(note) : null); if (!result.same) repaired++; else if (++torn === TORN) throw unsure(); again(result); continue;
        }
        if (state === 'kept') gone = ''; else if (state !== 'empty' || finish) gone ||= state;
        seen = found.stamp; if (!finish || found.soon) { await sleep(60); continue; }
        if (gone) throw new Refused('not-kept', gone === 'undone' ? `${rel}: 썼지만 누군가 바로 되돌렸습니다. 다시 쓰지 마세요.` : `${rel}: 썼지만 그 뒤에 노트가 바뀌어 글이 남지 않았습니다. 사람이 고쳤을 수 있으니 folio read로 확인하고, 묻지 않고 다시 쓰지 마세요.`);
        return { repaired, recorded: found.ok, kept: first.kept };
      }
    } catch (error) {
      if (error.code === 'not-kept') throw error; // Whatever happened, the text was written once: it must not look as if it was not.
      throw new Refused('not-kept', `${rel}: 썼지만 글이 남았는지 확인하지 못했습니다. folio read로 확인하세요. ${error.message}`);
    }
  }
  inode(rel) { return fs.statSync(this.files.file(rel), { throwIfNoEntry: false })?.ino; }
  /** Written into the replaced file, so its writer had not seen our text. `base` is what that file had: the note may have newer text by now. */
  async takeLate(rel, base, file) {
    if (file.readonly) return { same: true }; // Not text: it is in the history, and `told` is among the warnings.
    let copy = ''; const result = await this.commit(rel, note => {
      const { text, conflict } = merge3(base, note.text, file.text); if (conflict) { if (!alreadyIn(base, note.text, file.text)) copy = file.text; return null; }
      return text === note.text ? null : { text, marks: overlay(follow(note.marks, note.text, text), declared(text, { property: false })) };
    });
    if (copy) {
      const cut = rel.lastIndexOf('/'), now = new Date(), pad = value => String(value).padStart(2, '0'), title = `${rel.slice(cut + 1).replace(/\.md$/i, '')} (충돌 ${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())} ${pad(now.getHours())}${pad(now.getMinutes())})`;
      const record = toRecord(follow(result.marks, result.text, copy), copy);
      // One note for one command, with the newest text. Earlier ones stay in the history.
      if (this.copy) { const { path: old, hash } = this.copy; if (this.files.keepVersion(old, hash, '충돌')) { const saved = this.files.save(old, copy, hash, record); if (saved.hash) this.copy.hash = saved.hash; } }
      else { const made = this.copy = this.files.create(cut < 0 ? '' : rel.slice(0, cut), title, copy, { record }); this.warnings.push(`같은 줄이 다른 앱에서도 바뀌어 그 내용을 “${made.title}”에 따로 보관했습니다. 그 전의 내용은 .folio/history에 있습니다.`); }
    }
    return result;
  }
  stop() { this.stopped = true; }
  /** Text that came late and is in no note, because the command ended before that: it says where it is. */
  async close() {
    await this.files.close();
    for (const { title, place, told } of this.late.splice(0)) if (!told && place) this.warnings.push(`다른 앱이 “${title}” 노트에 늦게 쓴 글을 노트에 합치지 못했습니다. ${place} 파일에 보관했습니다.`);
  }
}
