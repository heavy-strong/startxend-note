// What the plugin knows about each note, without anything from Obsidian: marks and their records, the text
// that is not saved yet, and versions from other programs that Obsidian wrote over.
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { absorbed, adopt, confirmation, declared, edits, follow, fromRecord, hasClaim, overlay, paint, saysMore, toRecord } from '../../authorship/core.js';
import { isAwayError } from '../../desktop/cloud.mjs';
import { FolderVault, textHash } from '../../desktop/folder-vault.mjs';
import { claimsHuman } from '../../notes.js';
import { distance, merge3 } from '../../shared/merge.js';
import { pathKey } from '../../shared/names.js';

const SAVE_DELAY = 1000, RECORD_RETRY = 30_000;
const BEAT = 1000;         // Folio believes a draft file for 5 s.
const GIVE_UP = 30_000;    // Obsidian saves after 2 s. Text that is still not in the file cannot be saved.
const SAVED = 2500;        // Typed and taken back: after this time Obsidian has nothing left to write.
const DEAD = 60_000;       // A draft file of an Obsidian that was killed.
const OWN = 6000;          // How long a version we had may still turn up in the file.
const MISSED = 700;        // After that, an outside change that the editor does not show will not come.
const WRITE_WAIT = 20_000; // How long Obsidian's own save waits for a file that has to come from iCloud first.
const MOVED = 1500;        // A rename outside is reported as a new file and a deleted one.
const sameMarks = (a, b) => a.runs === b.runs && a.origins === b.origins;

export class Notes {
  /**
   * `on.shows(note)`: is it in an editor now; `on.marks(note)`: show `note.marks`; `on.replace(note, text)`: put text into the editors, true if one took it;
   * `on.copy(note, text, marks)`: keep text in a new note; `on.rewrite(path, change)`: change a file that is not
   * open, `change` gets its text; `on.orphan(note, kept)`: the file is gone and had unsaved text; `on.notice(text)`.
   */
  constructor(root, on = {}, { now = Date.now, storage = null } = {}) {
    this.on = { shows: note => Boolean(note.shown), marks() {}, replace: () => false, copy: async () => {}, rewrite: async () => false, orphan() {}, notice() {}, error() {}, ...on };
    this.files = new FolderVault(root, { onError: error => this.on.error(error) }); this.files.fetched = (full, reason) => this.fetched(full, reason);
    this.now = now; this.storage = storage; this.notes = new Map(); this.id = 'obsidian-' + randomUUID().slice(0, 8);
    this.saveDelay = SAVE_DELAY; this.recordRetry = RECORD_RETRY; this.moved = MOVED; this.missed = MISSED;
    this.created = []; this.timers = new Set(); this.first = new Set(); this.closed = false; this.drafts = '';
  }
  /** Must be done before the first record is written: the list of first seen notes is only made in a new folder. */
  async start() {
    const read = await this.guard(async () => {
      this.files.checkOwn();
      if (this.files.isNew()) {
        // What a folder that could not be written held the first time is not known any more: later text may be of others.
        const notes = this.storage?.seen?.() ? [] : await this.files.readNotes((await this.files.list()).files);
        this.files.markFirst(notes);
      }
      this.first = this.files.firstSeen(); return true;
    });
    if (!read) this.quiet(() => this.storage?.seen?.(true));
    this.unsaved = this.storage?.load() ?? {};
    this.watchRecords(); this.quiet(() => this.clearDead());
  }
  async guard(work) { try { return await work(); } catch (error) { this.on.error(error); return null; } }
  after(delay, work) { const timer = setTimeout(() => { this.timers.delete(timer); if (!this.closed) void this.guard(work); }, delay); this.timers.add(timer); return timer; }

  // ── Marks ────────────────────────────────────────────────────────────────
  /** The note at this path, read from the disk when it is first needed. */
  get(rel) {
    const known = this.notes.get(rel); if (known) { known.usedAt = this.now(); return known; }
    // Neither is read when only iCloud has it: that would stop Obsidian. The editor will say what the text is.
    let file = null, away = false; try { file = this.files.read(rel); } catch (error) { if (isAwayError(error)) away = true; else this.on.error(error); }
    this.files.records.delete(rel); let stored = null, unread = false; this.files.recordWork(() => { try { stored = this.files.newRecord(rel); } catch (error) { unread = isAwayError(error); throw error; } });
    const text = file && !file.readonly ? file.text : away && stored && fromRecord(stored) ? stored.text : ''; if (file) this.quiet(() => { if (!stored && claimsHuman(text)) { this.files.markFirst([file]); if (file.first) this.first.add(textHash(text)); } });
    const recorded = stored && fromRecord(stored), first = !stored && claimsHuman(text) && this.first.has(textHash(text));
    let marks = recorded ? follow(recorded, stored.text, text) : declared(text, { first });
    if (recorded && marks !== recorded) marks = overlay(marks, declared(text, { property: false }));
    const note = { path: rel, text, marks, saved: marks, stored: Boolean(stored), disk: text, bases: [text], dirty: false, typedAt: 0, usedAt: this.now(), recent: [], taken: [], outside: [], stash: null, ahead: null, watcher: null, timer: null, away, waiting: unread };
    const waiting = this.waitingFor(rel, text); if (waiting) { note.marks = adopt(marks, text, waiting, text); note.saved = null; }
    this.notes.set(rel, note); if (note.saved === null) this.saveSoon(note);
    if (this.notes.size > 200) this.forgetOld();
    return note;
  }
  /** A record that could not be written before Obsidian was closed. The note may have another name now. */
  waitingFor(rel, text) {
    const names = Object.keys(this.unsaved ?? {}); if (!names.length || !text) return null;
    const hash = textHash(text), still = name => { const file = this.quiet(() => this.files.readBytes(path.join(this.files.root, name))); return Boolean(file?.bytes) && textHash(this.files.describe(name, file.bytes, file.stat).text) === hash; };
    const name = this.unsaved[rel]?.hash === hash ? rel : names.find(name => this.unsaved[name].hash === hash && !still(name)); // A copy says nothing about who wrote it.
    if (!name) return null; const { record } = this.unsaved[name];
    if (name !== rel) { this.unsaved[rel] = this.unsaved[name]; delete this.unsaved[name]; }
    return fromRecord(record, text);
  }
  forgetOld() { for (const note of [...this.notes.values()].sort((a, b) => a.usedAt - b.usedAt)) { if (this.notes.size <= 100) return; if (!this.on.shows(note) && !note.dirty && !this.recordDue(note)) this.drop(note); } }
  drop(note) { clearTimeout(note.timer); this.unwatch(note); if (this.notes.get(note.path) === note) this.notes.delete(note.path); }
  setMarks(note, marks) { if (sameMarks(marks, note.marks)) return; note.marks = marks; this.on.marks(note); this.saveSoon(note); }
  isClaimed(note) { return hasClaim(note.text, note.marks); }
  /** An editor shows the note. It can already hold text that was typed before we were ready. */
  opened(note, text, marks) {
    note.shown = true; if (note.away) this.came(note, text);
    if (text !== note.text && (text || !note.text)) this.changed(note, text);
    if (text === note.text && saysMore(marks)) this.setMarks(note, adopt(note.marks, text, marks, text));
    if (!note.stored && this.isClaimed(note)) { note.saved = null; this.saveSoon(note); }
  }
  /** Obsidian has read the file itself, so its text is known now. It was not there before, so nobody typed it here. */
  came(note, text) {
    if (!text) return; note.away = false; const first = !note.stored && claimsHuman(text) && this.first.has(textHash(text));
    const marks = note.stored ? overlay(follow(note.marks, note.text, text), declared(text, { property: false })) : declared(text, { first });
    Object.assign(note, { text, disk: text, bases: [text], marks, saved: marks });
  }
  /** One try to bring a file here is over. */
  fetched(full, reason) { if (reason || this.closed) return; if (full.includes(`${path.sep}.folio${path.sep}authorship${path.sep}`)) this.checkRecords(); }
  /** Before Obsidian writes: a file whose content is only in iCloud may be newer than what the editor started from. */
  isAway(rel) { return this.notes.has(rel) && this.quiet(() => { const full = path.join(this.files.root, rel); return fs.existsSync(full) && !this.files.isHere(full); }) === true; }
  async ready(rel) {
    let timer; await Promise.race([this.files.fetch(rel), new Promise(done => { timer = setTimeout(done, WRITE_WAIT); })]).catch(error => this.on.error(error)); clearTimeout(timer);
  }
  /**
   * The person or a command changed the text in an editor, which knows the marks. `doc` is the same text in a
   * form that shares memory between versions.
   */
  edited(note, text, marks, doc = text) {
    if (text !== note.text) {
      note.recent = [...note.recent.filter(item => this.now() - item.at < OWN).slice(-300), { doc, at: this.now() }];
      note.text = text; note.typedAt = this.now();
      if (!note.dirty && text !== note.disk) { note.dirty = true; note.recent.push({ doc: note.disk, at: this.now() }); this.watch(note); this.beat(); }
    }
    note.marks = marks; this.saveSoon(note);
  }
  /** Obsidian took in text from outside. What stayed the same keeps its marks. */
  changed(note, text) {
    if (text === note.text) return;
    let marks = overlay(follow(note.marks, note.text, text), declared(text, { property: false })); const before = note.text;
    if (note.dirty || this.now() - note.typedAt < OWN) this.checkTyped(note, before, note.marks, text);
    note.taken = [...note.taken.filter(item => this.now() - item.at < OWN).slice(-20), { before, after: text, at: this.now() }];
    note.text = text; if (note.stash && this.contains(note.stash, text, before)) { this.accept(note, note.stash.text); note.stash = null; } else if (text === note.disk) this.accept(note, text);
    const record = note.ahead?.text === text ? note.ahead : this.quiet(() => this.files.historyRecord(note.path, text)), found = record && absorbed(marks, text, record);
    if (found) { marks = found.marks; note.ahead = null; }
    this.setMarks(note, marks); if (note.dirty && text === note.disk) { this.settled(note); this.beat(); }
  }
  /**
   * When Obsidian starts to save while it is still reading a change from outside, it shows the file as it was,
   * without what was typed since the last save. The next save would then take that text out of the file.
   */
  checkTyped(note, typed, marks, text) {
    const base = this.startOf(note, text); if (typed === base || this.contains({ base, text: typed }, text, base)) return;
    const pieces = edits(base, typed).flatMap(change => change.insert.split('\n')).filter(line => line.trim()), count = (whole, part) => whole.split(part).length - 1;
    // Obsidian puts both together in its own way. Only the file as another program wrote it lacks the typed text.
    if (!pieces.length || !(note.outside.includes(text) || pieces.every(piece => count(text, piece) <= count(base, piece)))) return;
    // Saved already: then only a view that is older than the file lacks it. Otherwise another program took it out.
    if (!note.dirty) { const file = this.quiet(() => this.files.read(note.path)); if (!file?.text || file.readonly || file.text === text || !this.contains({ base, text: typed }, file.text, base)) return; }
    this.after(0, async () => {
      if (note.gone || this.contains({ base, text: typed }, note.text, base)) return;
      const { text: both, conflict } = merge3(base, note.text, typed); if (!conflict && both === note.text) return;
      if (conflict || !this.on.replace(note, both)) await this.on.copy(note, typed, marks); else this.setMarks(note, adopt(note.marks, note.text, marks, typed));
    });
  }
  /** The version that somebody who wrote `text` has started from. */
  startOf(note, text) { return note.bases.reduce((best, item) => { const away = distance(item, text); return !best || away < best.away ? { item, away } : best; }, null)?.item ?? ''; }
  quiet(work) { try { return work(); } catch (error) { this.on.error(error); return null; } }
  /** Make text of unknown origin 내 글, or only what was marked human when the folder was new. */
  confirm(note, { claimed = false } = {}) {
    const { pieces, origins, kept } = confirmation(note.marks, 0, note.text.length, new Date(this.now()).toISOString(), { claimed });
    if (pieces.length) this.setMarks(note, { runs: paint(note.marks.runs, pieces), origins: { ...note.marks.origins, ...origins } });
    return { count: pieces.length, kept };
  }

  // ── Records ──────────────────────────────────────────────────────────────
  recordDue(note) { return !note.gone && !note.away && !(note.saved && sameMarks(note.saved, note.marks)) && (note.stored || saysMore(note.marks)); }
  saveSoon(note, delay = this.saveDelay) { if (note.timer && delay >= this.saveDelay) return; clearTimeout(note.timer); note.timer = this.after(delay, () => { note.timer = null; this.saveRecord(note); }); }
  saveRecord(note) {
    clearTimeout(note.timer); note.timer = null;
    for (let i = 0; i < 5 && this.recordDue(note); i++) {
      const { marks, text } = note, record = toRecord(marks, text), result = this.quiet(() => this.files.saveRecord(note.path, record)) ?? { recordFailed: '' };
      if (result.record) { this.absorb(note, result.record); continue; }
      if (result.missing) return;
      if (result.recordFailed !== undefined) { this.failed(note, record); return; }
      note.saved = marks; note.stored = true;
      if (this.unsaved?.[note.path]) { delete this.unsaved[note.path]; this.quiet(() => this.storage?.save(this.unsaved)); this.told = Object.keys(this.unsaved).length > 0; }
    }
  }
  /** The note is not affected. The record waits in Obsidian's own storage, also across a restart. */
  failed(note, record) {
    this.unsaved = { ...this.unsaved, [note.path]: { hash: textHash(record.text), record: { ...record, text: undefined } } };
    let kept = true; try { this.storage?.save(this.unsaved); } catch { kept = false; }
    if (!this.told) { this.told = true; this.on.notice(`출처 기록을 저장하지 못했습니다. 노트 내용은 저장되며, ${kept ? '기록은 임시로 보관하고 저장될 때까지 다시 시도합니다.' : '저장될 때까지 다시 시도합니다. 임시로 보관하지 못했으므로 그전에 Obsidian을 닫으면 그 부분은 출처 모름이 됩니다.'}`); }
    note.timer = this.after(this.recordRetry, () => { note.timer = null; this.saveRecord(note); });
  }
  absorb(note, stored) {
    note.waiting = false; if (note.away) { const marks = fromRecord(stored); if (marks) Object.assign(note, { text: stored.text, marks, saved: marks, stored: true }); return; }
    const found = absorbed(note.marks, note.text, stored); if (!found) return;
    note.stored = true; note.ahead = found.ahead; const changed = !sameMarks(found.marks, note.marks);
    note.marks = found.marks; note.saved = found.write ? null : found.marks;
    if (changed) this.on.marks(note);
    if (found.write) this.saveSoon(note);
  }
  /** Folio or another program may write a record for a note that is open here. */
  watchRecords() {
    if (this.closed || this.recordWatcher) return;
    this.quiet(() => {
      const top = path.join(this.files.own, 'authorship'); if (!this.files.ownStat(top)) { this.after(5000, () => this.watchRecords()); return; }
      this.recordWatcher = fs.watch(top, { recursive: true, persistent: false }, () => { this.checking ??= this.after(60, () => { this.checking = null; this.checkRecords(); }); });
      this.recordWatcher.on('error', error => { this.on.error(error); this.recordWatcher?.close(); this.recordWatcher = null; });
      this.checkRecords();
    });
  }
  checkRecords() { for (const note of this.notes.values()) { let found = null; this.files.recordWork(() => { found = this.files.newRecord(note.path); }); if (found) this.absorb(note, found); } }

  // ── Text that is not in the file yet (docs/drafts.md) ────────────────────
  /** Tell other programs which notes hold unsaved text. At once for the first letter, then once a second. */
  beat() {
    clearTimeout(this.beating); this.timers.delete(this.beating); if (this.closed) return;
    for (const note of this.notes.values()) if (note.dirty && this.now() - note.typedAt > (note.text === note.disk ? SAVED : GIVE_UP)) this.settled(note);
    const notes = [...this.notes.values()].filter(note => note.dirty).map(note => note.path);
    this.quiet(() => {
      if (notes.length) { this.files.ownFolder('drafts'); this.drafts = this.files.inside(`.folio/drafts/${this.id}.json`); this.files.writeJson(this.drafts, { version: 1, time: this.now(), notes }); }
      else this.clearDrafts();
    });
    if (notes.length) this.beating = this.after(BEAT, () => this.beat());
  }
  /** Files of an Obsidian that ended without warning. Others ignore them after a few seconds. */
  clearDead() {
    const dir = path.join(this.files.own, 'drafts'); if (!this.files.ownStat(dir)) return;
    for (const name of fs.readdirSync(dir)) {
      if (!/^obsidian-[0-9a-f]{8}\.json$/.test(name)) continue;
      const file = path.join(dir, name), stat = fs.lstatSync(file), time = this.files.readJson(file)?.value?.time;
      if (stat.isFile() && this.now() - stat.mtimeMs > DEAD && !(this.now() - time < DEAD)) fs.rmSync(file, { force: true });
    }
  }
  clearDrafts() { if (this.drafts) fs.rmSync(this.drafts, { force: true }); this.drafts = ''; }
  settled(note) { note.dirty = false; this.unwatch(note); }
  /** Obsidian reports that the file changed: by its own save, or by another program. */
  async modified(rel) {
    const note = this.notes.get(rel); if (!note) return;
    const file = this.quiet(() => this.files.read(rel)); if (!file || file.readonly) return;
    if (note.away) this.came(note, file.text); note.disk = file.text;
    // Nobody looks at it and nothing is unsaved: what is in the file is the note, also a version we once had.
    if (!note.dirty && file.text !== note.text && !this.on.shows(note)) { this.changed(note, file.text); return; }
    if (!this.isOurs(note, file.text)) {
      // The editor usually takes it in within a moment. Obsidian misses a change that follows its own save closely.
      this.setAside(note, file.text); this.after(this.missed, () => { if (!note.gone && !note.dirty && !this.on.shows(note)) return this.modified(note.path); if (!note.gone && (!note.dirty || note.bases.includes(note.text))) return this.bringBack(note); }); return; // While the person types, our next save does it.
    }
    this.accept(note, file.text); this.saveRecord(note); // Before the draft ends, so that Folio finds both.
    if (note.stash) await this.bringBack(note);
    if (note.dirty && note.text === note.disk) { this.settled(note); this.beat(); }
  }
  /** The editor and the file have both had this text. */
  accept(note, text) { note.bases = [text, ...note.bases.filter(item => item !== text)].slice(0, 5); }
  isOurs(note, text) { return text === note.text || note.recent.some(item => item.doc.length === text.length && item.doc.toString() === text); }

  // ── Versions that Obsidian writes over ───────────────────────────────────
  /** While there is unsaved text, look at every version of the file: Obsidian may replace it before it has read it. */
  watch(note) {
    this.unwatch(note); if (!fs.existsSync(path.join(this.files.root, note.path))) return;
    this.quiet(() => {
      note.watcher = fs.watch(path.join(this.files.root, note.path), { persistent: false }, event => { this.look(note); if (event === 'rename' && note.watcher) this.after(20, () => { if (note.dirty) this.watch(note); }); });
      note.watcher.on('error', () => this.unwatch(note));
      this.after(0, () => this.look(note)); // The watcher starts with the next turn of the event loop.
    });
  }
  unwatch(note) { note.watcher?.close(); note.watcher = null; }
  look(note) {
    const file = this.quiet(() => this.files.readBytes(path.join(this.files.root, note.path))); if (!file?.bytes ) return;
    const { text, readonly } = this.files.describe(note.path, file.bytes, file.stat);
    if (readonly || text === note.disk || this.isOurs(note, text)) return;
    // Half of a file that is just being written is no version of its own.
    if (!text || [note.disk, note.text, note.stash?.text ?? '', ...note.recent.map(item => item.doc)].some(whole => whole.length > text.length && (whole.sliceString?.(0, text.length) ?? whole.slice(0, text.length)) === text)) return;
    this.setAside(note, text);
  }
  /** Obsidian is about to write the file. What is there now has to be seen first. */
  beforeWrite(rel, data) { const note = this.notes.get(rel); if (!note) return; this.look(note); if (typeof data === 'string') this.accept(note, data.replace(/^\ufeff/, '').replace(/\r\n?/g, '\n')); }
  /** Keep a version from outside until the editor has its changes. Its writer started from the closest text we both had. */
  setAside(note, text) {
    if (note.stash?.text === text) return;
    note.outside = [...note.outside.slice(-4), text]; const base = this.startOf(note, text);
    // An earlier one that this one does not contain was written over, too.
    if (note.stash && !this.contains(note.stash, text, note.stash.base)) { const { stash } = note; note.stash = null; this.after(0, () => this.bringBack(note, stash)); }
    if (this.contains({ base, text }, note.text) || note.taken.some(item => this.contains({ base, text }, item.after, item.before))) { this.accept(note, text); return; }
    note.stash = { base, text };
  }
  /**
   * Has `now` the changes that lead from `base` to `text`? `before` is what the editor showed until it took
   * something in from outside: every piece of text has to be there more often than in that.
   */
  contains({ base, text }, now, before = null) {
    const merged = merge3(base, now, text); if (!merged.conflict && merged.text === now) return true;
    const count = (whole, part) => whole.split(part).length - 1, lines = part => part.split('\n').filter(line => line.trim());
    if (before !== null) {
      const pieces = new Map(); for (const { insert } of edits(base, text)) for (const line of lines(insert)) pieces.set(line, (pieces.get(line) ?? 0) + 1);
      return pieces.size > 0 && [...pieces].every(([piece, times]) => count(now, piece) >= count(before, piece) + times);
    }
    if (!merged.conflict) return false;
    // Both sides wrote at the same place. Obsidian puts such lines one after the other.
    const whole = (all, line) => all.split('\n').filter(item => item === line).length, news = edits(base, text).flatMap(change => lines(change.insert));
    return news.length > 0 && news.every(line => whole(text, line) && whole(now, line) >= whole(text, line));
  }
  /** Put the changes of a version that nobody here has seen back into the note. */
  async bringBack(note, stash = note.stash) {
    if (!stash) return; if (note.stash === stash) note.stash = null;
    const { base, text: theirs } = stash, { text, conflict } = merge3(base, note.text, theirs);
    if (!conflict && text === note.text) return;
    const marks = overlay(follow(note.marks, note.text, conflict ? theirs : text), declared(conflict ? theirs : text, { property: false }));
    if (!conflict && this.on.replace(note, text)) return;
    // The person has left the note: both texts belong into the file.
    if (!conflict && !this.on.shows(note) && await this.on.rewrite(note.path, now => { const next = merge3(base, now, theirs); return next.conflict ? null : next.text; })) return;
    try { await this.on.copy(note, conflict ? theirs : text, marks); }
    catch (error) { this.on.error(error); const kept = this.quiet(() => this.keep(note, theirs)); this.on.notice(`“${note.path}”에 밖에서 쓴 글을 합치지 못했습니다. ${kept ? `${kept}에 보관했습니다.` : '보관하지도 못했습니다. 그 글을 쓴 프로그램에서 확인하세요.'}`); }
  }

  // ── Files that come, go and move ─────────────────────────────────────────
  added(rel) { this.created = [...this.created.filter(item => this.now() - item.at < 2 * MOVED), { path: rel, at: this.now() }]; }
  /** Renamed in Obsidian, which keeps the editor and its text. */
  renamed(from, to) {
    const note = this.notes.get(from); this.files.recordWork(() => this.files.moveRecord(from, to));
    if (this.unsaved?.[from]) { this.unsaved[to] = this.unsaved[from]; delete this.unsaved[from]; this.quiet(() => this.storage?.save(this.unsaved)); }
    if (!note) return;
    this.notes.delete(from); this.unwatch(note); note.path = to; this.notes.set(to, note);
    if (note.dirty) { this.watch(note); this.beat(); }
  }
  /**
   * The file is gone. Text that was typed and not saved yet goes into the renamed file, if there is one.
   * Otherwise it is kept in the history: the note may have been deleted on purpose.
   */
  async removed(rel) {
    const note = this.notes.get(rel); if (!note) return;
    const typed = note.dirty && note.text !== note.disk; note.gone = true; note.shown = false; this.settled(note); this.drop(note); this.beat();
    if (!typed) return;
    const target = await this.findMoved(note);
    if (target) {
      const done = await this.on.rewrite(target, now => { const { text, conflict } = merge3(note.bases[0], note.text, now); return conflict ? null : text; });
      if (done) { this.absorb(this.get(target), toRecord(note.marks, note.text)); return; }
    }
    this.on.orphan(note, this.quiet(() => this.keep(note)));
  }
  async findMoved(note) {
    for (const end = this.now() + this.moved; ;) {
      for (const { path: rel } of this.created) { const file = pathKey(rel) !== pathKey(note.path) && this.quiet(() => this.files.read(rel)); if (file && !file.readonly && file.text === note.disk) return rel; }
      if (this.now() >= end || this.closed) return null;
      await new Promise(resolve => setTimeout(resolve, 50));
    }
  }
  keep(note, text = note.text) {
    const day = new Date(this.now()), name = `${day.getFullYear()}-${String(day.getMonth() + 1).padStart(2, '0')}-${String(day.getDate()).padStart(2, '0')}`;
    const file = path.join(this.files.ownFolder('history', name), `저장하지 않은 글 ${randomUUID().slice(0, 8)}.md`); fs.writeFileSync(file, text, { flag: 'wx', mode: 0o600 }); return path.relative(this.files.root, file);
  }

  /** Nothing of ours stays behind except records that are already written. */
  close() {
    for (const note of this.notes.values()) { if (this.recordDue(note)) this.quiet(() => this.saveRecord(note)); }
    this.closed = true; for (const timer of this.timers) clearTimeout(timer);
    for (const note of this.notes.values()) this.unwatch(note);
    void this.files.close();
    this.recordWatcher?.close(); this.recordWatcher = null; this.quiet(() => this.clearDrafts());
  }
}
