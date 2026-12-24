// Notes in memory and their files. Every disk operation runs one after another, and
// text that did not come from us is merged, never overwritten.
import { distance, merge3 } from './shared/merge.js';
import { invalidTitle, pathKey } from './shared/names.js';

const SAVE_DELAY = 400, MAX_DELAY = 2000, RETRY = 5000;
const RECENT = 10_000;      // How long an older version may still be what another app started from.
export const BUSY = 6000;   // Obsidian saves about every 2 s while typing; three times that means it stopped.
const TYPING = 3000;

export class NoteStore {
  /**
   * `on.text(note, text)` – a note changed from outside; `on.list()` – notes came or went;
   * `on.status(kind, error)`; `on.notice(message)`.
   */
  constructor(bridge, on = {}, { now = Date.now, journal = null } = {}) {
    this.bridge = bridge; this.now = now; this.journal = journal;
    this.on = { text() {}, list() {}, status() {}, notice() {}, ...on };
    this.notes = []; this.folders = []; this.records = new Map(); this.queue = Promise.resolve(); this.count = 0;
    bridge.onChange(change => this.enqueue(() => this.external(change)).catch(error => this.on.status('error', error)));
  }
  enqueue(work) { const run = this.queue.then(work); this.queue = run.catch(() => {}); return run; }
  record(note) { return this.records.get(note.id); }

  add(file, { deleted = false } = {}) {
    const note = { id: deleted ? file.id : 'n' + ++this.count, path: file.path, title: file.title, folder: file.folder, content: file.text, tags: [], star: false, created: file.created, updated: deleted ? file.deletedAt : file.updated, deleted, readonly: file.readonly };
    this.notes.push(note);
    // `base` is the text on disk as we last saw it; `recent` holds what our own saves replaced.
    this.records.set(note.id, { hash: file.hash, base: file.text, recent: [], typedAt: 0, externalAt: 0 });
    return note;
  }
  async load() {
    const vault = await this.bridge.open();
    this.root = vault.root; this.name = vault.name; this.folders = vault.folders;
    this.notes = []; this.records.clear();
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
      if (note?.content === entry.text) continue;
      count++;
      if (!note) { this.add(await this.bridge.create(...split(entry.path), entry.text)); continue; }
      const { text, conflict } = merge3(entry.base, entry.text, note.content);
      if (conflict) await this.keepCopy(note, note.content);
      note.content = text; this.schedule();
    }
    if (count) await this.enqueue(() => this.saveDirty());
    else this.journal?.clear(this.root);
    return count;
  }
  byPath(path) { const key = pathKey(path); return this.notes.find(note => !note.deleted && pathKey(note.path) === key); }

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
    try {
      for (let dirty; (dirty = this.notes.filter(note => this.isDirty(note))).length;) {
        this.writeJournal(dirty);
        for (const note of dirty) await this.saveNote(note);
      }
      this.journal?.clear(this.root); this.on.status('saved');
    } catch (error) { this.on.status('error', error); this.stopTimers(); this.timer = setTimeout(() => this.schedule(0), RETRY); throw error; }
  }
  /** Remember unsaved text outside the files. Synchronous, so it also works while the page closes. */
  writeJournal(notes = this.notes.filter(note => this.isDirty(note))) { this.journal?.write(this.root, notes.map(note => ({ path: note.path, base: this.record(note).base, text: note.content }))); }
  async saveNote(note) {
    for (let attempt = 0; attempt < 20 && this.isDirty(note); attempt++) {
      const record = this.record(note), text = note.content;
      const result = await this.bridge.save(note.path, text, record.hash);
      if (result.conflict) { await this.absorb(note, result.file); continue; }
      if (result.missing) {
        const file = await this.bridge.create(note.folder, note.title, text);
        Object.assign(record, { hash: file.hash, base: file.text, recent: [] }); this.place(note, file.path);
        this.on.notice(`“${note.title}” 파일이 사라져서 다시 만들었습니다.`); this.on.list();
        return;
      }
      record.recent.push({ text: record.base, at: this.now() });
      record.base = text; record.hash = result.hash;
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
    if (!late && file.hash === record.hash) return;
    if (file.readonly) { if (this.isDirty(note)) await this.keepCopy(note, note.content); Object.assign(note, { readonly: file.readonly, content: '' }); Object.assign(record, { base: '', hash: file.hash }); this.on.text(note, '', file.readonly); return; }
    record.recent = record.recent.filter(item => this.now() - item.at < RECENT);
    const candidates = [...record.recent.map(item => item.text), record.base];
    const ancestor = candidates.reduce((best, text) => { const away = distance(text, theirs); return !best || away < best.away ? { text, away } : best; }, null).text;
    let merged = merge3(ancestor, note.content, theirs);
    if (merged.conflict) {
      // Their text is safe in its own file before anything replaces it. Then merge again:
      // typing may have continued meanwhile.
      await this.keepCopy(note, theirs);
      merged = merge3(ancestor, note.content, theirs);
    }
    const { text } = merged;
    if (!late) { record.base = theirs; record.hash = file.hash; note.updated = file.updated; note.readonly = ''; }
    record.externalAt = this.now();
    note.content = text; this.on.text(note, text);
    if (this.isDirty(note)) this.schedule();
  }
  async keepCopy(note, text) {
    const time = new Date(this.now()), pad = value => String(value).padStart(2, '0');
    const title = `${note.title} (충돌 ${time.getFullYear()}-${pad(time.getMonth() + 1)}-${pad(time.getDate())} ${pad(time.getHours())}${pad(time.getMinutes())})`;
    this.add(await this.bridge.create(note.folder, title, text));
    this.on.list(); this.on.notice(`같은 줄이 다른 앱에서도 바뀌었습니다. 그 내용을 “${title}”에 따로 보관했습니다.`);
  }
  async external({ changed = [], added = [], removed = [], renamed = [], late = [], folders = null }) {
    for (const { from, to } of renamed) { const note = this.byPath(from); if (note) { this.place(note, to); this.on.text(note, note.content); } }
    if (renamed.length) await this.saveStars();
    for (const file of late) { const note = this.byPath(file.path); if (note) await this.absorb(note, file, { late: true }); else this.add(await this.bridge.create(file.folder, file.title, file.text)); }
    for (const file of [...changed, ...added]) { const note = this.byPath(file.path); if (note) await this.absorb(note, file); else this.add(file); }
    for (const path of removed) {
      const note = this.byPath(path);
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
      if (result.conflict) { await this.absorb(note, result.file); throw new Error('방금 다른 앱에서 바뀐 노트라 옮기지 않았습니다. 내용을 확인해 주세요.'); }
      this.forget(note);
      if (result.item) this.add(result.item, { deleted: true });
      this.on.list();
    });
  }
  restore(note) { return this.enqueue(async () => { const file = await this.bridge.restore(note.id); this.forget(note); const back = this.add(file); this.on.list(); return back; }); }
  purge(note) { return this.enqueue(async () => { await this.bridge.purge(note.id); this.forget(note); this.on.list(); }); }
}
const split = path => { const at = path.lastIndexOf('/'); return [at < 0 ? '' : path.slice(0, at), path.slice(at + 1).replace(/\.md$/i, '').normalize('NFC')]; };
