// Notes in memory and their files. Every disk operation runs one after another, and
// text that did not come from us is merged, never overwritten.
import { changesBetween, distance, merge3 } from './shared/merge.js';
import { invalidTitle, pathKey } from './shared/names.js';

const SAVE_DELAY = 400, MAX_DELAY = 2000, RETRY = 5000;
const RECENT = 10_000;      // How long an older version may still be what another app started from.
export const BUSY = 6000;   // Obsidian saves about every 2 s while typing; three times that means it stopped.
const TYPING = 3000;
const EMPTY_WAIT = 3000;    // An emptied file is usually filled again well before this.
/** Does going from one text to the other lose anything? */
const removes = (from, to) => changesBetween(from, to).some(change => change.to > change.from);

export class NoteStore {
  /**
   * `on.text(note, text)` – a note changed from outside; `on.list()` – notes came or went;
   * `on.status(kind, error)`; `on.notice(message)`.
   */
  constructor(bridge, on = {}, { now = Date.now, journal = null } = {}) {
    this.bridge = bridge; this.now = now; this.journal = journal;
    this.on = { text() {}, list() {}, status() {}, notice() {}, ...on };
    this.notes = []; this.folders = []; this.records = new Map(); this.queue = Promise.resolve(); this.count = 0;
    this.kept = []; // journal entries that could not be brought back yet
    this.missed = []; this.retry = RETRY; // reports from outside that could not be taken in yet
    bridge.onChange(change => this.enqueue(() => this.external(change)).catch(error => this.on.status('error', error)));
  }
  enqueue(work) { const run = this.queue.then(work); this.queue = run.catch(() => {}); return run; }
  record(note) { return this.records.get(note.id); }

  add(file, { deleted = false } = {}) {
    const note = { id: deleted ? file.id : 'n' + ++this.count, path: file.path, title: file.title, folder: file.folder, content: file.text, tags: [], star: false, created: file.created, updated: deleted ? file.deletedAt : file.updated, deleted, readonly: file.readonly };
    this.notes.push(note);
    // `base` is the text on disk as we last saw it; `recent` holds what our own saves replaced; `past` the hashes of all earlier versions.
    this.records.set(note.id, { hash: file.hash, base: file.text, format: file.format, seq: file.seq ?? 0, recent: [], past: [], emptied: null, ours: null, typedAt: 0, externalAt: 0 });
    return note;
  }
  async load() {
    const vault = await this.bridge.open();
    this.root = vault.root; this.name = vault.name; this.folders = vault.folders;
    this.notes = []; this.kept = []; this.missed = []; this.records.clear();
    const starred = new Set(vault.starred.map(pathKey));
    for (const file of vault.notes) this.add(file).star = starred.has(pathKey(file.path));
    for (const item of vault.trash) this.add(item, { deleted: true });
    return this.recover();
  }
  /** Edits that a crash or a failed save kept from the disk. */
  async recover() {
    let count = 0;
    for (const entry of this.journal?.read(this.root) ?? []) {
      const note = this.byPath(entry.path);
      if (note && !note.readonly && note.content === entry.text) continue;
      try {
        if (!note) this.add(await this.bridge.create(...split(entry.path), entry.text));
        else if (note.readonly) await this.keepCopy(note, entry.text, 'journal');
        else {
          const { text, conflict } = merge3(entry.base, entry.text, note.content);
          // The entry can be older than the file: a deletion in it may have been undone and saved since. The
          // times only decide which text becomes the note. What is on disk never goes away without a copy.
          const unsure = conflict || removes(note.content, text);
          if (unsure && entry.at < note.updated) await this.keepCopy(note, entry.text, 'journal');
          else { if (unsure) await this.keepCopy(note, note.content, conflict ? 'conflict' : 'replaced'); note.content = text; }
        }
        count++;
      } catch (error) { this.kept.push(entry); this.on.status('error', error); }
    }
    // A note that still cannot be written stays unsaved and is tried again; the others must open.
    if (count) await this.enqueue(() => this.saveDirty()).catch(() => {});
    else this.settleJournal();
    return count;
  }
  exactly(path) { return this.notes.find(note => !note.deleted && note.path === path); }
  /** Some disks keep `x.md` and `X.md` apart, so the exact name comes first. */
  byPath(path) { const key = pathKey(path); return this.exactly(path) ?? this.notes.find(note => !note.deleted && pathKey(note.path) === key); }

  // ── Editing ──────────────────────────────────────────────────────────────
  edit(note, text) {
    if (note.readonly || note.deleted || note.content === text) return;
    note.content = text; note.updated = this.now();
    this.record(note).typedAt = this.now();
    this.schedule();
  }
  isDirty(note) { return !note.deleted && !note.readonly && note.content !== this.record(note).base; }
  hasUnsaved() { return this.notes.some(note => this.isDirty(note)); }
  /**
   * One note is edited in one app at a time: text that is being typed elsewhere can be lost
   * when the file is renamed, deleted or rewritten underneath it.
   */
  busyFor(note) {
    const record = this.record(note);
    if (!record || note.deleted || this.now() - record.typedAt < TYPING) return 0;
    return Math.max(0, record.externalAt + BUSY - this.now());
  }
  requireFree(note) { if (this.busyFor(note)) throw new Error('다른 앱에서 편집 중인 노트입니다. 입력이 멈춘 뒤 다시 시도해 주세요.'); }

  schedule(delay = SAVE_DELAY) {
    this.on.status('saving');
    const run = () => { this.stopTimers(); this.enqueue(() => this.saveDirty()).catch(() => {}); };
    clearTimeout(this.timer); this.timer = setTimeout(run, delay);
    this.deadline ??= setTimeout(run, Math.max(delay, MAX_DELAY));
  }
  stopTimers() { clearTimeout(this.timer); clearTimeout(this.deadline); this.deadline = undefined; }
  /** Resolves when every edit so far is on disk, rejects if it cannot be. */
  async flush() { this.stopTimers(); await this.enqueue(() => this.saveDirty()); }
  async saveDirty() {
    const failed = new Map(); // One note that cannot be written must not hold back the others.
    for (let dirty; (dirty = this.notes.filter(note => this.isDirty(note) && !failed.has(note))).length;) {
      this.writeJournal();
      for (const note of dirty) try { await this.saveNote(note); } catch (error) { failed.set(note, error); }
    }
    if (!failed.size) { this.settleJournal(); this.on.status('saved'); return; }
    this.writeJournal();
    const [[note, cause]] = failed;
    const error = new Error(`“${note.title}”${failed.size > 1 ? ` 외 ${failed.size - 1}개` : ''}: ${cause.message}${this.unprotected ? ' 임시 보관도 하지 못했습니다. 저장될 때까지 창을 닫지 마세요.' : ''}`, { cause });
    this.on.status('error', error); this.stopTimers(); this.timer = setTimeout(() => this.schedule(0), RETRY); throw error;
  }
  /** Remember unsaved text outside the files. Synchronous, so it also works while the page closes. */
  writeJournal() {
    const dirty = this.notes.filter(note => this.isDirty(note)).map(note => ({ path: note.path, base: this.record(note).base, text: note.content, at: this.now() }));
    try { this.journal?.write(this.root, [...this.kept, ...dirty]); this.unprotected = false; } catch { this.unprotected = true; }
  }
  /** Everything is on disk, except entries that could not be brought back at the start. */
  settleJournal() { if (this.kept.length) this.writeJournal(); else this.journal?.clear(this.root); }
  async saveNote(note) {
    const record = this.record(note);
    for (let attempt = 0; attempt < 20; attempt++) {
      if (record.emptied?.settled) Object.assign(record, { base: '', hash: record.emptied.hash, emptied: null });
      if (!this.isDirty(note)) return;
      const text = note.content;
      const result = await this.bridge.save(note.path, text, record.hash);
      if (result.conflict) {
        await this.absorb(note, result.file);
        const state = record.emptied; // Give whoever is writing the file time to finish.
        if (state && !state.settled) { if (++state.tries < 9) await new Promise(resolve => setTimeout(resolve, 250)); else state.settled = true; }
        continue;
      }
      if (result.missing) {
        const file = await this.bridge.create(note.folder, note.title, text, { format: record.format });
        Object.assign(record, { hash: file.hash, seq: file.seq ?? record.seq, base: file.text, recent: [], emptied: null }); this.place(note, file.path);
        this.on.notice(`“${note.title}” 파일이 사라져서 다시 만들었습니다.`); this.on.list();
        return;
      }
      record.recent.push({ text: record.base, at: this.now() });
      this.replaced(record); record.base = text; record.hash = result.hash; record.seq = result.seq ?? record.seq;
      return;
    }
    if (this.isDirty(note)) throw new Error(`“${note.title}” 노트가 계속 바뀌어 저장하지 못했습니다.`);
  }

  // ── Changes from other programs ──────────────────────────────────────────
  /**
   * Take in a version somebody else wrote. The writer may have started from the text
   * before our last save, so the closest known version is used as the common ancestor.
   * `late` means the text never reached the current file and only exists here.
   */
  async absorb(note, file, { late = false } = {}) {
    const record = this.record(note), theirs = file.text;
    if (late && file.readonly) { this.on.notice(`“${note.title}” 노트에 다른 앱이 읽을 수 없는 내용을 썼습니다. 지금 내용은 그대로입니다.`); return; }
    if (!late) {
      // Reported before our last save, which has already taken it in.
      if (file.seq < record.seq) return;
      record.seq = file.seq ?? record.seq;
      if (file.hash === record.hash) { record.emptied = null; return; }
      if (theirs === '' && !file.readonly && !note.readonly && record.base !== '') { this.emptied(note, file); return; }
      record.emptied = null;
    }
    record.recent = record.recent.filter(item => this.now() - item.at < RECENT);
    if (file.readonly) {
      const unsaved = this.isDirty(note);
      if (unsaved) await this.keepCopy(note, note.content);
      // What we saved a moment ago may be missing from the text that comes back.
      record.ours = !unsaved && record.recent.length ? record.base : null;
      Object.assign(note, { readonly: file.readonly, content: '' }); Object.assign(record, { base: '', hash: file.hash, recent: [] });
      this.on.text(note, '', file.readonly); return;
    }
    if (note.readonly && !late) {
      // The empty text shown meanwhile was never anybody's edit, so there is nothing to merge.
      const { ours } = record;
      if (ours !== null && removes(ours, theirs)) await this.keepCopy(note, ours, 'back');
      record.ours = null; this.accept(note, file); note.content = theirs; this.on.text(note, theirs);
      return;
    }
    let ancestor = null;
    if (record.recent.length && (file.earlier || record.past.includes(file.hash))) {
      // Exactly an earlier version: somebody went back to it on purpose. It wins, ours is kept next to it.
      if (late) { await this.keepCopy(note, theirs); return; }
      await this.keepCopy(note, note.content, 'back'); ancestor = record.base;
    }
    // Whoever wrote into the replaced file cannot have seen the save that replaced it.
    if (late && !record.recent.length) { await this.keepCopy(note, theirs); return; }
    ancestor ??= [...record.recent.map(item => item.text), ...(late ? [] : [record.base])].reduce((best, text) => { const away = distance(text, theirs); return !best || away < best.away ? { text, away } : best; }, null).text;
    let merged = merge3(ancestor, note.content, theirs);
    // Repeating our last edit on their text must not take anything out of it silently.
    if (merged.conflict || (ancestor !== record.base && removes(theirs, merged.text))) {
      // Their text is safe in its own file before anything replaces it. Then merge again:
      // typing may have continued meanwhile.
      await this.keepCopy(note, theirs);
      merged = merge3(ancestor, note.content, theirs);
    }
    if (!late) {
      if (ancestor === record.base) record.recent = []; // They have seen our last save; later changes are meant.
      this.accept(note, file);
    }
    record.externalAt = this.now();
    note.content = merged.text; this.on.text(note, merged.text);
    if (this.isDirty(note)) this.schedule();
  }
  /** The file now holds this version. */
  accept(note, file) {
    const record = this.record(note);
    this.replaced(record); Object.assign(record, { base: file.text, hash: file.hash, format: file.format, externalAt: this.now() });
    note.updated = file.updated; note.readonly = '';
  }
  replaced(record) { if (record.hash) record.past = [...record.past.slice(-99), record.hash]; }
  /**
   * Other programs empty a file before they write it, and a slow disk can keep it that way for a
   * while. The text stays here; the file is written again only if the user goes on with the note.
   */
  emptied(note, file) {
    const record = this.record(note); record.externalAt = this.now();
    if (record.emptied) return;
    const state = record.emptied = { hash: file.hash, settled: false, tries: 0 };
    setTimeout(() => {
      if (record.emptied !== state || this.records.get(note.id) !== record) return;
      state.settled = true; this.on.notice(`다른 앱이 “${note.title}” 파일을 비웠습니다. 여기에 남은 이전 내용은 앱을 닫으면 사라집니다. 남기려면 노트를 고쳐 저장하세요.`);
    }, EMPTY_WAIT).unref?.();
  }
  async keepCopy(note, text, reason = 'conflict') {
    const time = new Date(this.now()), pad = value => String(value).padStart(2, '0');
    const title = `${note.title} (충돌 ${time.getFullYear()}-${pad(time.getMonth() + 1)}-${pad(time.getDate())} ${pad(time.getHours())}${pad(time.getMinutes())})`;
    const copy = this.add(await this.bridge.create(note.folder, title, text));
    this.on.list(); this.on.notice({
      conflict: `같은 줄이 다른 앱에서도 바뀌었습니다. 그 내용을 “${copy.title}”에 따로 보관했습니다.`,
      back: `다른 앱이 이전 내용으로 되돌렸습니다. 되돌리기 전 내용을 “${copy.title}”에 따로 보관했습니다.`,
      replaced: `지난번에 저장하지 못한 내용을 복구했습니다. 복구하기 전 내용은 “${copy.title}”에 따로 보관했습니다.`,
      journal: `지난번에 저장하지 못한 내용을 “${copy.title}”에 보관했습니다.`,
    }[reason]);
  }
  /**
   * Take in one report. If that fails, usually because a copy cannot be written, the others go on
   * and this one is tried again: the file layer reports each version only once.
   */
  async take(file, { late = false, added = false, note = added ? this.exactly(file.path) : this.byPath(file.path) } = {}) {
    try {
      if (note) await this.absorb(note, file, { late });
      else this.add(late ? await this.bridge.create(file.folder, file.title, file.text) : file);
    } catch (error) {
      if (!this.missed.length) this.on.status('error', error);
      this.missed.push({ file, late, note });
      this.missedTimer ??= setTimeout(() => { this.missedTimer = null; void this.enqueue(() => this.takeMissed()); }, this.retry);
    }
  }
  async takeMissed() {
    const list = this.missed; this.missed = [];
    for (const { file, late, note } of list) if (!note || this.notes.includes(note)) await this.take(file, { late, note });
    if (list.length && !this.missed.length) { this.on.list(); if (!this.hasUnsaved()) this.on.status('saved'); }
  }
  async external({ changed = [], added = [], removed = [], renamed = [], late = [], folders = null }) {
    for (const { from, to } of renamed) { const note = this.byPath(from); if (note) { this.place(note, to); this.on.text(note, note.content); } }
    if (renamed.length) await this.saveStars().catch(error => this.on.status('error', error));
    for (const file of late) await this.take(file, { late: true });
    for (const file of changed) await this.take(file);
    for (const file of added) await this.take(file, { added: true });
    for (const path of removed) {
      const note = this.exactly(path);
      if (!note) continue;
      if (this.isDirty(note)) { this.schedule(); continue; } // Saving creates it again.
      this.forget(note); this.on.text(note, null);
    }
    if (folders) this.folders = folders;
    if (added.length || removed.length || renamed.length || folders) this.on.list();
  }
  forget(note) { this.notes = this.notes.filter(item => item !== note); this.records.delete(note.id); }
  place(note, path) { note.path = path; [note.folder, note.title] = split(path); }

  // ── Files ────────────────────────────────────────────────────────────────
  create(folder, title, text = '', dates) {
    return this.enqueue(async () => { const note = this.add(await this.bridge.create(folder, title, text, dates)); this.on.list(); return note; });
  }
  /** Rename and/or move. Pass null to keep either part. */
  move(note, { title = null, folder = null }) {
    return this.enqueue(async () => {
      this.requireFree(note);
      if (title !== null && invalidTitle(title)) throw new Error('제목은 비울 수 없고 \\ / : * ? " < > | 문자를 쓸 수 없습니다.');
      await this.saveNote(note);
      const { path } = await this.bridge.move(note.path, folder ?? note.folder, title?.trim().normalize('NFC') ?? undefined);
      const star = note.star; this.place(note, path);
      if (star) await this.saveStars();
      this.on.list();
    });
  }
  mkdir(folder) { return this.enqueue(async () => { await this.bridge.mkdir(folder); if (!this.folders.includes(folder)) this.folders.push(folder); this.on.list(); }); }
  star(note) { note.star = !note.star; return this.enqueue(() => this.saveStars()); }
  saveStars() { return this.bridge.setStarred(this.notes.filter(note => note.star && !note.deleted).map(note => note.path)); }
  trash(note) {
    return this.enqueue(async () => {
      this.requireFree(note);
      await this.saveNote(note);
      const result = await this.bridge.trash(note.path, this.record(note).hash);
      if (result.conflict) { await this.take(result.file); throw new Error('방금 다른 앱에서 바뀐 노트라 옮기지 않았습니다. 내용을 확인해 주세요.'); }
      this.forget(note);
      if (result.item) this.add(result.item, { deleted: true });
      this.on.list();
    });
  }
  restore(note) { return this.enqueue(async () => { const file = await this.bridge.restore(note.id); this.forget(note); const back = this.add(file); this.on.list(); return back; }); }
  purge(note) { return this.enqueue(async () => { await this.bridge.purge(note.id); this.forget(note); this.on.list(); }); }
}
const split = path => { const at = path.lastIndexOf('/'); return [at < 0 ? '' : path.slice(0, at), path.slice(at + 1).replace(/\.md$/i, '').normalize('NFC')]; };
