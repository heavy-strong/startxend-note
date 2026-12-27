// Notes in memory and their files. Every disk operation runs one after another, and
// text that did not come from us is merged, never overwritten.
import { absorbed, adopt, confirmation, declared, fill, follow, fromRecord, hasClaim, kindOf, lengthOf, overlay, paint, propertyChange, splice, toRecord, UNKNOWN } from './authorship/core.js';
import { alreadyIn, changesBetween, distance, merge3 } from './shared/merge.js';
import { holds, mergeGrowth, quickHash, readGrowth, seenAt } from './shared/growth.js';
import { invalidTitle, pathKey } from './shared/names.js';
import { aboutOf, belongs, isAbout, isOther, mayBelong } from './growth.js';
import { applied, carried, fileIndex, followNote, leadsTo, linksOf, pending, pointsToFiles, retarget, stillRight, undone, fits } from './links.js';
import { buildIndex } from './notes.js';

const SAVE_DELAY = 400, MAX_DELAY = 2000, RETRY = 5000, RECORD_RETRY = 30_000;
const RECENT = 10_000;      // How long an older version may still be what another app started from.
export const BUSY = 6000;   // Obsidian saves about every 2 s while typing; three times that means it stopped.
const TYPING = 3000;
const PATIENCE = 8000;       // How long closing waits for another program to save its text.
const EMPTY_WAIT = 3000;    // An emptied file is usually filled again well before this.
const LACKING = 5000, LACK_AGAIN = 60_000, LACK_TRIES = 3; // A file that has to come from iCloud before it can be saved: how often to look, and to ask for it.
const BRING = 3000, BRING_ONE = 30_000; // How long a rename waits for all notes, and moving one to the trash for that one.
export const NOT_HERE = '아직 iCloud에서 받지 못한 노트입니다. 다 받은 뒤 다시 시도해 주세요.';
const wait = ms => new Promise(resolve => { setTimeout(resolve, ms).unref?.(); });
const nfc = path => path.normalize('NFC');
/** By this a note is known again under another name: saving, renaming and editing keep it. */
const time = value => typeof value === 'string' ? Date.parse(value) : value, isSame = (a, b) => Math.abs(time(a.created) - time(b.created)) < 0.005; // milliseconds; a file keeps microseconds
const isPending = item => typeof item?.path === 'string' && typeof item.print === 'string' && Array.isArray(item.changes) && item.changes.every((change, i) => change && Number.isInteger(change.from) && change.from >= (item.changes[i - 1]?.to ?? 0) && change.to >= change.from && typeof change.insert === 'string' && typeof change.was === 'string' && typeof change.goal?.path === 'string');
const without = (changes, right) => changes.filter(({ from }) => !right.some(change => change.from === from));
/** What a draft keeps beside its text: the new addresses in it, and whose text it is. Both belong to exactly this text. */
const stored = links => links.map(({ goal, ...link }) => ({ ...link, goal: { path: goal.path ?? '', created: goal.created } })), recordOf = (marks, text) => ({ ...toRecord(marks, text), text: undefined });
/** Does going from one text to the other lose anything? */
const removes = (from, to) => changesBetween(from, to).some(change => change.to > change.from);
/** The same, but white space alone is no loss. */
const loses = (from, to) => changesBetween(from, to).some(change => !change.insert.replace(/\s/g, '').includes(from.slice(change.from, change.to).replace(/\s/g, '')));
const joined = (left, right) => /^[\p{L}\p{N}]{2}$/u.test((left ?? '') + (right ?? ''));
/** A word written since `earlier` that `to` has only as the end of another word: “3시” in “13시 30분”. No letter is missing, but the word is. */
const swallows = (from, to, earlier) => {
  const typed = changesBetween(from, earlier).filter(change => change.to > change.from); if (!typed.length) return false;
  return changesBetween(from, to).some(({ from: start, to: end, insert }) => {
    const old = from.slice(start, end), word = old.trimStart(); start += old.length - word.length;
    const hidden = (at, before) => joined(before, from[at]) && !joined(from[at - 1], from[at]) && typed.some(change => change.from <= at && at < change.to);
    if (word) { const found = []; for (let at = insert.indexOf(word); at >= 0; at = insert.indexOf(word, at + 1)) found.push(at); return found.length > 0 && found.every(at => hidden(start, at ? insert[at - 1] : from[start - 1])); }
    for (let turn = 0; turn <= insert.length; turn++) { // “33시” from “3시”: the same insertion can stand at more than one place.
      if (hidden(start, insert.at(-1))) return true;
      if (!start || insert.at(-1) !== from[start - 1]) return false; insert = from[--start] + insert.slice(0, -1);
    }
    return false;
  });
};

export class NoteStore {
  /**
   * `on.text(note, text)` – a note changed from outside; `on.list()` – notes came or went;
   * `on.links(note, changes)` – addresses in it follow a note that was renamed or moved;
   * `on.marks(note)` – only the authorship changed; `on.status(kind, error)`; `on.notice(message)`;
   * `on.away(notes)` – their text came, or could not be brought here; `on.lack(note)` – saving it waits for its file, or not any more;
   * `on.settled(note)` – false while the page cannot take a change to the properties.
   */
  constructor(bridge, on = {}, { now = Date.now, journal = null } = {}) {
    this.bridge = bridge; this.now = now; this.journal = journal;
    this.on = { text() {}, links() {}, marks() {}, growth() {}, settled: () => true, list() {}, status() {}, notice() {}, away() {}, lack() {}, ...on };
    this.notes = []; this.folders = []; this.records = new Map(); this.queue = Promise.resolve(); this.count = 0;
    this.listed = false; this.moves = 0; // Is there a list of links that are not in the files yet? How many renames wait in the queue?
    this.items = new WeakMap(); // for each list of new addresses, what stands about it in `.folio/links.json`
    this.kept = []; // journal entries that could not be brought back yet
    this.patience = PATIENCE;
    this.recordRetry = RECORD_RETRY; this.recordTimer = null; // records that could not be written
    this.later = []; this.renames = []; this.unread = []; this.bringing = BRING; // for notes that are not here yet: links to finish, renames to follow; folders that did not answer
    this.missed = []; this.retry = RETRY; // reports from outside that could not be taken in yet
    // Reports of a folder that was open before are not about these notes. Those that come before the list wait for it.
    this.early = []; bridge.onChange(change => this.root === undefined ? this.early.push(change) : this.report(change));
  }
  enqueue(work) { const run = this.queue.then(work); this.queue = run.catch(() => {}); return run; }
  report(change) { if (change.root === undefined || change.root === this.root) this.enqueue(() => this.external(change)).catch(error => this.on.status('error', error)); }
  record(note) { return this.records.get(note.id); }
  /** Notes whose text is not here: it can only be said that they are there. */
  away() { return this.notes.filter(note => note.away && !note.deleted); }

  add(file, { deleted = false } = {}) {
    const note = { id: deleted ? file.id : 'n' + ++this.count, path: file.path, title: file.title, folder: file.folder, content: file.text, tags: [], star: false, created: file.created, updated: deleted ? file.deletedAt : file.updated, deleted, readonly: file.readonly, away: file.away ?? '', reason: '' };
    this.notes.push(note);
    // `base` is the text on disk as we last saw it; `recent` holds what our own saves replaced; `past` the hashes of all earlier versions.
    this.records.set(note.id, { hash: file.hash, base: file.text, format: file.format, seq: file.seq ?? 0, recent: [], past: [], emptied: null, before: null, links: [], typedAt: 0, externalAt: 0, growth: file.growth ?? null, growthDirty: false, old: file.record?.text, stored: file.record, first: file.first, marks: null, savedMarks: null, waiting: Boolean(file.recordAway), lacking: '', lackedAt: 0, lackTries: 0 });
    return note;
  }
  /** A note we just wrote together with its record. */
  addWith(file, marks) { const note = this.add(file); Object.assign(this.record(note), { stored: {}, marks, savedMarks: marks }); this.recordResult(note, file); return note; }
  async load() {
    const vault = await this.bridge.open();
    this.lostGrowth = vault.lostGrowth ?? [];
    this.root = vault.root; this.name = vault.name; this.folders = vault.folders; this.unread = vault.unread ?? [];
    this.notes = []; this.kept = []; this.missed = []; this.later = []; this.renames = []; this.records.clear();
    const starred = new Set(vault.starred.map(pathKey));
    for (const file of vault.notes) this.add(file).star = starred.has(pathKey(file.path));
    for (const item of vault.trash) this.add(item, { deleted: true });
    for (const file of vault.notes) this.takeCopies(file);
    let list = Array.isArray(vault.links) && vault.links.every(isPending) ? vault.links : [];
    this.later = list.filter(({ path }) => this.byPath(path)?.away); list = list.filter(item => !this.later.includes(item));
    this.finishLinks(list); // First: a draft with the same new addresses is no conflict then.
    const count = await this.recover(); if (list.length) await this.enqueue(() => this.saveDirty()).catch(() => {});
    this.tellLinks([...this.drafted, ...list.filter(({ path }) => !this.drafted.some(item => item.path === path))]); await this.bridge.linked?.(this.later); this.listed = this.later.length > 0; // Tried once. What was not possible now is not tried again later, when nobody remembers it.
    const aside = await this.checkGrowth(); const back = this.returnGrowth(), lost = this.kept.filter(entry => entry.growth && !entry.told && !this.isUnread(entry.path)); await this.findGrowth(); this.refreshGrowth();
    this.tellAside(aside.filter(({ name }) => this.lostGrowth.some(lost => lost.name === name)));
    if (back) this.on.notice(`지난번에 저장하지 못한 생각 기록 ${back}개를 복구했습니다.`);
    if (lost.length) { for (const entry of lost) entry.told = true; this.settleJournal(); this.on.notice(`지난번에 저장하지 못한 생각 기록의 노트를 찾지 못했습니다: ${lost.map(({ path }) => `“${split(path)[1]}”`).join(', ')}. 기록은 임시로 보관하며, 노트가 돌아오면 다시 연결합니다.`); }
    if (this.unread.length) this.on.notice(`응답하지 않는 폴더가 있어서 그 안의 노트를 표시하지 못했습니다: ${this.unread.slice(0, 5).map(folder => `“${folder.slice(0, -1)}”`).join(', ')}${this.unread.length > 5 ? ` 외 ${this.unread.length - 5}개` : ''}`);
    for (const change of this.early.splice(0)) this.report(change);
    return count;
  }
  /** Is there perhaps a note at this path whose text we do not have? */
  isUnread(path) { return Boolean(this.byPath(path)?.away) || this.unread.some(folder => path.startsWith(folder)); }
  /** Finds the notes that links led to, among the notes as they are now. Of notes made at the same moment none is certain. */
  places() {
    const notes = this.notes.filter(note => !note.deleted), times = notes.map(note => time(note.created)), at = new Map(notes.map(note => [nfc(note.path), note]));
    const alone = note => times.filter(created => isSame({ created }, note)).length === 1;
    return { count: this.notes.length, index: buildIndex(notes), at: path => at.get(nfc(path)), alone, find: goal => { const note = at.get(nfc(goal.path)); return note && isSame(note, goal) && alone(note) ? note : null; } };
  }
  /**
   * The links that a rename did not get to because the app was stopped. A help and not a must: only in a note whose text is still the
   * same, and only where the old address does not lead to the note any more and the new one does.
   */
  finishLinks(list) {
    const { index, at, find } = this.places();
    for (const item of list) {
      const { path, print, changes } = item, note = at(path); if (!note || note.readonly || quickHash(note.content) !== print) continue;
      const right = stillRight(index, note, note.content, changes, find, isSame); item.changes = without(changes, right); if (right.length) { const { updated } = note; this.relink(note, right); note.updated = updated; }
    }
  }
  /** Says which links of the list still do not lead to their note. */
  tellLinks(list) {
    const { index, at, alone, find } = this.places(), names = new Set(); let count = 0;
    for (const { path, print, changes } of list) {
      const alike = at(path) ? [] : this.notes.filter(note => !note.deleted && quickHash(note.content) === print), note = at(path) ?? (alike.length === 1 ? alike[0] : null); let left = note ? 0 : changes.length;
      if (note) for (const link of linksOf(note)) {
        const raw = note.content.slice(link.start, link.end).replace(/^<|>$/g, '').trim(), change = changes.find(({ was }) => raw === was || raw.startsWith(was) && /^[#\s]/.test(raw.slice(was.length))); if (!change) continue;
        const goal = find(change.goal), there = leadsTo(index, link, note).note; if (goal ? there !== goal : !there || !isSame(there, change.goal) || !alone(there)) left++;
      }
      if (left) { count += left; names.add(note?.title ?? split(path)[1]); }
    }
    const all = [...names].map(name => `“${name}”`); if (count) this.on.notice(`이름이나 위치를 바꾸는 중에 앱이 꺼져 링크 ${count}개를 바꾸지 못했습니다. 다음 노트의 링크를 확인해 주세요: ${all.slice(0, 10).join(', ')}${all.length > 10 ? ` 외 ${all.length - 10}개` : ''}`);
  }
  /** For each note with new addresses that are not in its file: which text it had, and the changes to it. `next` has what is about to change, and `moved` will be at `path`. */
  linkList(next = new Map(), moved = null, path = null) {
    const place = note => note === moved ? path : note.path ?? ''; // A file has no path here: at the next start nobody knows where it is.
    return [...this.later, ...this.notes.filter(note => !note.deleted).map(note => [note, next.get(note) ?? { content: note.content, links: this.record(note).links }]).filter(([, { links }]) => links.length).map(([note, { content, links }]) => {
      let item = this.items.get(links); if (!item) { const { plain, changes } = undone(content, links); this.items.set(links, item = { print: quickHash(plain), changes }); }
      return { path: place(note), print: item.print, changes: item.changes.map(change => ({ ...change, goal: { path: place(change.goal), created: change.goal.created } })) };
    })];
  }
  async keepList() { const list = this.linkList(); await this.bridge.linked?.(list); this.listed = list.length > 0; }
  /** New addresses in a note, all at once. They are as much 내 글 as the old ones were. */
  relink(note, changes) {
    const text = applied(note.content, changes), links = pending(this.record(note).links, note.content, changes); this.edit(note, text, follow(this.marksOf(note), note.content, text, { inherit: true, changes })); this.record(note).links = links; this.on.links(note, changes);
  }
  /** Any other new text. */
  write(note, text) { const record = this.record(note); if (record.links.length) record.links = carried(record.links, changesBetween(note.content, text)); note.content = text; }
  /** Edits that a crash or a failed save kept from the disk. */
  async recover(entries = this.journal?.read(this.root) ?? [], save = () => this.enqueue(() => this.saveDirty())) {
    let count = 0;
    let hashes = null, places = null; this.drafted = [];
    for (const entry of entries) {
      if (!entry.growth && this.isUnread(entry.path)) { this.kept.push(entry); continue; } // Until its text is here, see `arrived`.
      if (entry.growth) { this.kept.push(entry); continue; } // After the texts, see `load`.
      if (entry.hash) {
        // Only the record was missing. The note may have another name now, and another one its old name.
        hashes ??= new Map(this.notes.filter(note => !note.deleted && !note.readonly).map(note => [note, quickHash(note.content)]));
        const same = [...hashes].filter(([, hash]) => hash === entry.hash).map(([note]) => note), found = same.find(note => note.path === entry.path) ?? (same.length === 1 ? same[0] : null), kept = found && fromRecord(entry.record, found.content);
        if (kept) { this.setMarks(found, this.withDisk(kept, found.content, found)); this.schedule(); }
        continue;
      }
      const note = this.byPath(entry.path);
      let kept = entry.record && fromRecord(entry.record, entry.text), links = [], typed = true, draft = null;
      if (entry.links?.length && fits(entry.text, entry.links)) {
        // New addresses in a draft are no text that somebody wrote. They count only where they are still right.
        if (places?.count !== this.notes.length) places = this.places();
        const [folder, title] = split(entry.path), { plain, changes } = undone(entry.text, entry.links), right = stillRight(places.index, note ?? { folder, title }, plain, changes, places.find, isSame), text = applied(plain, right); this.drafted.push(draft = { path: entry.path, print: quickHash(plain), changes: without(changes, right), all: changes });
        if (kept && text !== entry.text) kept = follow(kept, entry.text, text, { inherit: true });
        links = pending([], plain, right); Object.assign(entry, { text, links: stored(links), record: kept && recordOf(kept, text) }); typed = plain !== entry.base; if (!typed && (!note || note.readonly || !right.length)) { draft.changes = changes; continue; }
      }
      if (note && !note.readonly && note.content === entry.text) { if (kept) { this.setMarks(note, this.withDisk(kept, entry.text, note)); this.schedule(); } continue; }
      try {
        if (!note) { const marks = kept ?? declared(entry.text); this.addWith(await this.bridge.create(...split(entry.path), entry.text, { record: toRecord(marks, entry.text) }), marks); }
        else if (note.readonly) await this.keepCopy(note, entry.text, 'journal', kept);
        else {
          const { text, conflict } = merge3(entry.base, entry.text, note.content);
          // The entry can be older than the file: a deletion in it may have been undone and saved since. The
          // times only decide which text becomes the note. What is on disk never goes away without a copy.
          if (!typed && conflict) { draft.changes = draft.all; continue; }
          const unsure = typed && (conflict || removes(note.content, text));
          if (unsure && entry.at < note.updated) { await this.keepCopy(note, entry.text, 'journal', kept); if (draft) draft.changes = draft.all; }
          else {
            if (unsure) await this.keepCopy(note, note.content, conflict ? 'conflict' : 'replaced');
            this.setMarks(note, kept ? this.withDisk(follow(kept, entry.text, text), text, note) : follow(this.marksOf(note), note.content, text));
            this.write(note, text); if (!this.record(note).links.length) this.record(note).links = carried(links, changesBetween(entry.text, text));
          }
        }
        count++;
      } catch (error) { this.kept.push(entry); this.on.status('error', error); }
    }
    // A note that still cannot be written stays unsaved and is tried again; the others must open.
    if (count) await save().catch(() => {});
    else this.settleJournal();
    return count;
  }
  exactly(path) { return this.notes.find(note => !note.deleted && note.path === path); }
  /** Some disks keep `x.md` and `X.md` apart, so the exact name comes first. */
  byPath(path) { const key = pathKey(path); return this.exactly(path) ?? this.notes.find(note => !note.deleted && pathKey(note.path) === key); }

  // ── Authorship ───────────────────────────────────────────────────────────
  /** Who wrote what in a note. Worked out when first needed: most notes are never looked at. */
  marksOf(note) {
    const record = this.record(note);
    if (record.marks) return record.marks;
    const { stored } = record, text = note.content, known = stored && fromRecord(stored, stored.text ?? text);
    // Without a usable record the note's own marks count.
    let marks = known ? follow(known, stored.text ?? text, text) : declared(text, { first: !stored && record.first });
    if (known && marks !== known) marks = overlay(marks, declared(text, { property: false }));
    record.stored = stored && {};
    return record.marks = record.savedMarks = marks;
  }
  /** Marks from the journal together with what the disk says. A note without a record says nothing about its text. */
  withDisk(marks, text, note) { const disk = this.marksOf(note); return this.record(note).stored ? adopt(marks, text, disk, note.content) : overlay(marks, declared(text, { property: false })); }
  setMarks(note, marks) { const record = this.record(note); this.marksOf(note); record.marks = marks; }
  // ── Thoughts, checks and questions (docs/growth.md) ──────────────────────
  growthOf(note) { return this.record(note)?.growth?.entries ?? []; }
  /** What is seen now is newer than what was known, even within one millisecond or when a clock was ahead. Else the old print stays, and the entries go to whatever takes the name. */
  growthValue(note, entries = []) {
    const time = Math.max(this.now(), seenAt(this.record(note).growth) + 1);
    return { version: 1, seen: { time: new Date(time).toISOString(), print: quickHash(note.content), about: aboutOf(note.content) }, entries };
  }
  /** Entries are kept here at once and written soon; other apps' entries are merged by the file layer. */
  addGrowth(note, entries) {
    const record = this.record(note), marks = this.marksOf(note);
    record.growth = mergeGrowth(record.growth, this.growthValue(note, entries)); record.growthDirty = true;
    // The entries point to origins by id. Those read from the text itself get new ids each time unless they are recorded.
    if (!record.stored && marks.runs.some(([, mark]) => kindOf(mark) === 'a')) { record.savedMarks = null; this.schedule(); }
    return this.enqueue(() => this.saveGrowth(note));
  }
  /** The journal comes first, as with text: the desktop app puts it on the disk when the file cannot be written. */
  async saveGrowth(note, { journal = true } = {}) {
    const record = this.record(note); if (!record?.growthDirty || note.deleted) return;
    if (journal) this.writeJournal();
    const sent = record.growth; let result; try { result = await this.bridge.saveGrowth(note.path, sent); } catch (error) { result = { recordFailed: error.message }; }
    if (result.missing) return; // Renamed or deleted elsewhere; a report follows.
    if (result.recordFailed) {
      this.growthError = result.recordFailed;
      const told = this.growthKept ? 'kept' : 'lost'; if (this.growthTold !== told && this.growthTold !== 'lost') { this.growthTold = told; this.on.notice(`생각 기록을 저장하지 못했습니다. 노트 내용은 그대로이며, ${this.growthKept ? '기록은 임시로 보관하고 저장될 때까지 다시 시도합니다.' : '저장될 때까지 다시 시도합니다. 임시 보관도 하지 못했으니 저장될 때까지 창을 닫지 마세요.'} ${this.growthError}`); }
      this.growthTimer ??= setTimeout(() => { this.growthTimer = null; void this.enqueue(() => this.saveAllGrowth()); }, this.recordRetry); this.growthTimer.unref?.(); return;
    }
    this.growthTold = null; record.growth = mergeGrowth(result.growth, record.growth); // With the same time the print in the file counts; `refreshGrowth` sees if it is an old one.
    record.growthDirty = !holds(result.growth, record.growth); // Something may have changed meanwhile.
    if (journal) this.settleJournal();
  }
  /** Notes with entries that are not in their file yet. */
  growthWaiting() { return this.notes.filter(note => !note.deleted && this.record(note).growthDirty && this.record(note).growth); }
  /** The note goes away, but not what could not be saved for it: that stays in the journal until the note is back. */
  keepGrowth(note) { const record = this.record(note); if (record.growthDirty && this.growthOf(note).length) { this.kept.push({ path: note.path, growth: record.growth }); record.growthDirty = false; this.settleJournal(); } }
  /** Entries from the journal go back to their note, under whatever name it is now. The old name counts only if the text fits, too. Returns how many were missing. */
  returnGrowth() {
    const notes = this.notes.filter(note => !note.deleted && !note.readonly), left = []; let count = 0;
    for (const entry of this.kept) {
      const growth = entry.growth && readGrowth(entry.growth); if (!growth) { left.push(entry); continue; }
      const same = notes.find(note => note.path === entry.path), found = notes.filter(note => this.belongs(note, growth)), note = found.includes(same) ? same : found.length === 1 ? found[0] : same && !found.length && (isAbout(growth.seen.about, same.content) || mayBelong(growth, same.content, this.marksOf(same).origins)) ? same : null;
      // A file that waits for its note and has all of them is enough.
      if (!note) { if (!this.lostGrowth.some(lost => holds(lost.growth, { ...growth, seen: lost.growth.seen }))) left.push(entry); continue; }
      const record = this.record(note), before = this.growthOf(note).length; record.growth = mergeGrowth(record.growth, growth); record.growthDirty = true; count += this.growthOf(note).length - before;
    }
    if (left.length !== this.kept.length) { this.kept = left; this.writeJournal(); } return count;
  }
  async saveAllGrowth() { if (!this.growthWaiting().length) return; this.writeJournal(); for (const note of [...this.notes]) await this.saveGrowth(note, { journal: false }); this.settleJournal(); }
  /** The text by which a file finds its note again has to be the present one. */
  refreshGrowth() { for (const note of this.notes) { const record = this.record(note); if (record.growth && !note.deleted && !note.readonly && record.growth.seen?.print !== quickHash(note.content)) { record.growth = mergeGrowth(record.growth, this.growthValue(note)); record.growthDirty = true; } } if (this.notes.some(note => this.record(note).growthDirty)) void this.enqueue(() => this.saveAllGrowth()); }
  belongs(note, growth) { return belongs(growth, note.content, this.marksOf(note).origins); }
  /** Is the note about something else now than the entries? The record of who wrote it may still hold the text they are about, and the entries have some of it. */
  becameOther(note, growth) {
    const { print, about } = growth.seen, { old } = this.record(note); if (print === quickHash(note.content)) return false;
    const text = old && print === quickHash(old) ? old : about; return typeof text === 'string' && isOther(text, note.content);
  }
  /** Files that became another note while no app was open. Before anything is added to what they hold: that would change what was seen last. */
  async checkGrowth(notes = this.notes) {
    const aside = []; if (!this.bridge.asideGrowth) return aside; // In the browser nobody else writes the notes.
    for (const note of notes) {
      const record = this.record(note), { growth } = record; if (note.deleted || note.readonly || !growth || !this.becameOther(note, growth)) continue;
      const name = await this.bridge.asideGrowth(note.path).catch(() => null); if (name) { this.lostGrowth.push({ name, growth }); record.growth = null; aside.push({ title: note.title, name }); }
    }
    for (const note of notes) if (!note.away) this.record(note).old = null; return aside;
  }
  /** Said once: at the next start the file no longer has the name of the note. */
  tellAside(list) { if (list.length) this.on.notice(`노트의 글이 전과 많이 달라서 생각 기록을 연결하지 않았습니다: ${list.map(({ title, name }) => `“${title}”(.folio/growth/${name})`).join(', ')}. 기록은 그 파일에 남아 있고, 전의 글이 돌아오면 다시 연결합니다.`); }
  /** Files whose note was renamed while no app was open. Only when it can be one note alone. */
  async findGrowth(notes = this.notes.filter(note => !note.deleted && !note.readonly && !this.record(note).growth)) {
    const left = [];
    for (const lost of this.lostGrowth) {
      const found = notes.filter(note => this.belongs(note, lost.growth)), exact = found.filter(note => quickHash(note.content) === lost.growth.seen?.print), note = exact.length === 1 ? exact[0] : found.length === 1 ? found[0] : null;
      // `회의 2.json` beside `회의.json`: iCloud keeps both when two Macs wrote. The entries belong together if they are about this note.
      const beside = !note && / \d+\.json$/.test(lost.name) && this.exactly(lost.name.replace(/ \d+\.json$/, '.md')), own = beside && !beside.readonly && this.belongs(beside, lost.growth) ? beside : null;
      if (own) { const done = await this.bridge.adoptGrowth(lost.name, own.path).catch(() => null); if (done?.growth) this.record(own).growth = mergeGrowth(this.record(own).growth, done.growth); else left.push(lost); continue; }
      const result = note && !this.record(note).growth ? await this.bridge.adoptGrowth(lost.name, note.path).catch(() => null) : null;
      if (result?.growth) this.record(note).growth = result.growth; else left.push(lost);
    }
    this.lostGrowth = left;
  }
  absorbGrowth(note, growth) {
    const record = this.record(note), before = this.growthOf(note).length; record.growth = mergeGrowth(record.growth, growth);
    if (!holds(growth, { ...record.growth, seen: growth.seen })) { record.growthDirty = true; void this.enqueue(() => this.saveGrowth(note)); }
    if (this.growthOf(note).length !== before) this.on.growth(note);
  }
  marksDirty(note) {
    const record = this.record(note);
    return !note.deleted && !note.readonly && record.marks !== record.savedMarks && (Boolean(record.stored) || record.marks.runs.some(([, mark]) => kindOf(mark) !== UNKNOWN) || this.isClaimed(note));
  }
  /** Is there text that was marked human when it was first read, and is not confirmed yet? */
  isClaimed(note) { return hasClaim(note.content, this.marksOf(note)); }
  /** Keep which text was marked human, before anything is added to the note. Writes the record, not the note. */
  remember(note) {
    if (note.readonly || note.deleted || !this.isClaimed(note) || this.record(note).stored) return;
    this.record(note).savedMarks = null; this.schedule();
  }
  /** Another writer's record for a note. */
  absorbRecord(note, stored) {
    this.record(note).waiting = false;
    const record = this.record(note), ours = this.marksOf(note), found = absorbed(ours, note.content, stored); if (!found) return;
    const { marks, ahead, write } = found; record.stored = {}; record.ahead = ahead;
    if (marks !== ours) this.setMarks(note, marks);
    if (write) { record.savedMarks = null; this.schedule(); } else record.savedMarks = marks;
    if (marks !== ours) this.on.marks(note);
  }
  /**
   * A record beside the note's own (`회의 2.json`). iCloud makes one when two Macs wrote, but it can also be left from a deleted note
   * “회의 2”. So it counts only if it is about exactly the text that is here now, and only where nothing is known. Not before the note's
   * own record is here, which may know more.
   */
  absorbCopy(note, stored) {
    const record = this.record(note); if (record.waiting || stored.text !== note.content) return;
    const theirs = fromRecord(stored), ours = this.marksOf(note), marks = theirs ? adopt(ours, note.content, theirs, stored.text, { fill: true }) : ours; if (marks === ours) return;
    this.setMarks(note, marks); Object.assign(record, { stored: {}, savedMarks: null }); this.schedule(); this.on.marks(note);
  }
  /** Make text of unknown origin in these notes 내 글, or only what was marked human. Returns the number of notes and a way back. */
  confirm(notes, { claimed = false } = {}) {
    const time = new Date(this.now()).toISOString(), done = [];
    for (const note of notes) {
      if (note.deleted || note.readonly || this.record(note).waiting) continue; // While the record is not here, AI text can look like 출처 모름.
      const marks = this.marksOf(note), { pieces, origins } = confirmation(marks, 0, note.content.length, time, { claimed });
      if (!pieces.length) continue;
      this.setMarks(note, { runs: paint(marks.runs, pieces), origins: { ...marks.origins, ...origins } });
      done.push({ note, text: note.content, pieces }); this.on.marks(note);
    }
    if (done.length) this.schedule();
    const undo = () => {
      for (const { note, text, pieces } of done) {
        const record = this.record(note); if (!record || note.deleted) continue;
        // Where the confirmed text is now, and what each part was before.
        const names = pieces.map(({ mark, expect }) => ({ mark, expect })), before = follow({ runs: paint(fill(text.length, 'n:x'), pieces.map(({ from, to }, i) => ({ from, to, mark: 'n:' + i }))), origins: {} }, text, note.content);
        const back = []; let at = 0;
        for (const [length, mark] of before.runs) { const name = names[mark.slice(2)]; if (name) back.push({ from: at, to: at + length, mark: name.expect, expect: name.mark }); at += length; }
        this.setMarks(note, { ...record.marks, runs: paint(record.marks.runs, back) }); this.on.marks(note);
      }
      this.schedule();
    };
    return { count: done.length, undo };
  }
  /** Other apps see the kind of the whole note in its properties. Only for a note that is being saved anyway. */
  updateProperty(note) {
    if (this.record(note).waiting) return;
    const marks = this.marksOf(note), change = propertyChange(note.content, marks.runs);
    if (!change || !this.on.settled(note)) return;
    const { from, to, insert } = change;
    this.setMarks(note, { ...marks, runs: splice(marks.runs, [{ from, to, runs: fill(insert.length, UNKNOWN) }]) });
    this.write(note, note.content.slice(0, from) + insert + note.content.slice(to));
    this.on.text(note, note.content);
  }

  // ── Editing ──────────────────────────────────────────────────────────────
  edit(note, text, marks = null) {
    if (note.readonly || note.deleted) return;
    const known = this.marksOf(note);
    if (note.content === text) { if (marks && marks !== known) { this.setMarks(note, marks); this.schedule(); } return; }
    this.setMarks(note, marks && lengthOf(marks.runs) === text.length ? marks : follow(known, note.content, text));
    this.write(note, text); note.updated = this.now();
    this.record(note).typedAt = this.now();
    this.schedule();
  }
  /** After a try to write the record: false means it is still only here, and in the journal. */
  recordResult(note, { recordFailed }) {
    const record = this.record(note); record.blocked = Boolean(recordFailed);
    if (!recordFailed) return true;
    if (record.marks === record.savedMarks) record.savedMarks = null;
    this.recordsFailing = true; // `writeJournal` tells it, when it is known whether the records are kept.
    this.recordTimer ??= setTimeout(() => {
      this.recordTimer = null;
      void this.enqueue(async () => { for (const item of this.records.values()) item.blocked = false; await this.saveDirty(); if (!this.recordTimer) { this.recordsFailing = false; this.recordsTold = null; } }).catch(() => {});
    }, this.recordRetry);
    return false;
  }
  isDirty(note) { return !note.deleted && !note.readonly && note.content !== this.record(note).base; }
  isUnsaved(note) { return this.isDirty(note) || (this.marksDirty(note) && !this.record(note).blocked); }
  hasUnsaved() { return this.notes.some(note => this.isUnsaved(note)); }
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
  async flush() {
    this.refreshGrowth();
    for (const end = this.now() + this.patience; ;) {
      this.stopTimers();
      if (!await this.enqueue(() => this.saveDirty())) { this.refreshGrowth(); return this.enqueue(() => {}); } // Saving may have added a property.
      const lacking = this.lacking(); if (lacking.length && (this.now() > end || lacking.every(note => this.record(note).lacking === 'failed'))) throw Object.assign(new Error(`iCloud에서 “${lacking[0].title}”${lacking.length > 1 ? ` 외 ${lacking.length - 1}개` : ''} 파일을 받지 못해 아직 저장하지 못했습니다.`), { lacking: true });
      if (this.now() > end) throw new Error('다른 앱에 저장하지 않은 글이 있어 기다리는 노트가 있습니다. 그 앱에서 입력을 멈춘 뒤 다시 시도해 주세요.');
      await new Promise(resolve => setTimeout(resolve, 100));
    }
  }
  /**
   * Before the page goes away: like `flush`, but it also rejects if entries of 내 생각 키우기 are not in their files. They are in
   * the journal then, as unsaved text is. `kept`: that is good enough.
   */
  async leave({ kept = false } = {}) {
    try { await this.flush(); } catch (error) { if (!error.lacking) throw error; this.writeJournal(); if (this.unprotected) throw new Error(`${error.message} 임시 보관도 하지 못했습니다. 저장될 때까지 창을 닫지 마세요.`); if (!kept) throw error; } // The text is in the journal, and is merged when the folder is opened again.
    const waiting = this.growthWaiting(); if (!waiting.length) return;
    this.writeJournal(); if (kept && this.growthKept) return;
    throw new Error(`“${waiting[0].title}”${waiting.length > 1 ? ` 외 ${waiting.length - 1}개` : ''}의 생각 기록: ${this.growthError ?? '아직 저장하지 못했습니다.'}${this.growthKept ? '' : ' 임시 보관도 하지 못했습니다. 저장될 때까지 창을 닫지 마세요.'}`);
  }
  /** Returns how many notes have to wait because another program has unsaved text for them. `moving` was just renamed: its own links come first, and another rename goes before the rest. */
  async saveDirty({ moving = null } = {}) {
    const failed = new Map(), waiting = new Set(); // One note that cannot be written must not hold back the others.
    for (let dirty; (dirty = this.notes.filter(note => this.isUnsaved(note) && !failed.has(note) && !waiting.has(note))).length;) {
      this.writeJournal(); if (dirty.includes(moving)) dirty.unshift(...dirty.splice(dirty.indexOf(moving), 1));
      for (const note of dirty) if (moving && this.moves) return this.schedule(0); else try { if (await this.saveNote(note) === 'busy') waiting.add(note); } catch (error) { failed.set(note, error); }
    }
    if (!failed.size && waiting.size) { this.writeJournal(); this.stopTimers(); this.timer = setTimeout(() => this.schedule(0), this.lacking().length === waiting.size ? LACKING : 300); if (this.lacking().length) this.on.status('waiting'); return waiting.size; }
    if (!failed.size && this.listed) await this.keepList();
    if (!failed.size) { this.settleJournal(); this.on.status('saved'); return 0; }
    this.writeJournal();
    const [[note, cause]] = failed;
    const error = new Error(`“${note.title}”${failed.size > 1 ? ` 외 ${failed.size - 1}개` : ''}: ${cause.message}${this.unprotected ? ' 임시 보관도 하지 못했습니다. 저장될 때까지 창을 닫지 마세요.' : ''}`, { cause });
    this.on.status('error', error); this.stopTimers(); this.timer = setTimeout(() => this.schedule(0), RETRY); throw error;
  }
  /** Notes with unsaved text whose file has lost its content on this Mac. It has to be here first: another Mac may have changed it. */
  lacking() { return this.notes.filter(note => this.record(note).lacking && this.isDirty(note)); }
  /** Ask for the file, beside the queue, so that the other notes are saved meanwhile. The text stays in the editor and in the journal. */
  lack(note) {
    const record = this.record(note); if (record.lacking === 'fetching') return;
    record.lacking = 'fetching'; record.lackedAt = this.now(); record.lackTries++;
    void this.bridge.fetch(note.path).catch(error => ({ ok: false, reason: String(error?.message ?? error) })).then(({ ok }) => {
      if (this.records.get(note.id) !== record) return;
      if (ok) { record.lacking = ''; this.schedule(0); this.on.lack(note); return; }
      if (record.lacking !== 'failed' && !record.lackTold) { record.lackTold = true; this.on.notice(`iCloud에서 “${note.title}” 파일을 받지 못해 저장을 기다리고 있습니다. 쓴 글은 ${this.unprotected ? '이 창에만 있으니 저장될 때까지 닫지 마세요.' : '임시로 보관했습니다.'}`); }
      record.lacking = 'failed'; record.lackedAt = this.now(); this.on.lack(note);
    });
    this.on.lack(note);
  }
  /** The person asks for a note again. */
  async bring(note) {
    const record = this.record(note); if (note.away) { note.away = 'fetching'; note.reason = ''; this.on.away([note]); }
    if (record.lacking) { record.lacking = ''; record.lackTries = 0; this.schedule(0); return; }
    const { ok, reason } = await this.bridge.fetch(note.path); if (!ok && note.away) { note.away = 'failed'; note.reason = reason; this.on.away([note]); }
  }
  /** Why a note could not be saved right now. */
  held(note) { return new Error(this.record(note).lacking ? 'iCloud에서 이 노트의 파일을 받지 못했습니다. 잠시 후 다시 시도해 주세요.' : '다른 앱에 저장하지 않은 글이 있는 노트입니다. 잠시 후 다시 시도해 주세요.'); }
  /**
   * Remember outside the files what is not in them yet: first the text, then the records, of which the text is
   * already saved. Synchronous, so it also works while the page closes.
   */
  writeJournal() {
    const record = note => recordOf(this.marksOf(note), note.content), texts = [...this.kept, ...this.notes.filter(note => this.isDirty(note)).map(note => ({ path: note.path, base: this.record(note).base, text: note.content, links: stored(this.record(note).links), at: this.now(), record: record(note) }))];
    const records = this.notes.filter(note => !this.isDirty(note) && this.marksDirty(note)).map(note => ({ path: note.path, hash: quickHash(note.content), record: record(note) }));
    let growth = this.growthWaiting().map(note => ({ path: note.path, growth: this.record(note).growth })); const waiting = growth.length;
    let count = records.length; const write = () => { try { this.journal?.write(this.root, [...texts, ...growth, ...records.slice(0, count)]); return true; } catch { return false; } };
    this.unprotected = false; while (!write()) { if (!count && !growth.length) { this.unprotected = true; break; } if (count) count = count >> 1; else growth = []; }
    this.growthKept = !this.unprotected && growth.length === waiting;
    this.recordsKept = !this.unprotected && count === records.length; this.tellRecords();
  }
  /** Said once, and once more if it gets worse. */
  tellRecords() {
    if (!this.recordsFailing) { this.recordsTold = null; return; }
    if (this.recordsTold === 'lost' || (this.recordsTold && this.recordsKept)) return;
    this.recordsTold = this.recordsKept ? 'kept' : 'lost';
    this.on.notice(`출처 기록을 저장하지 못했습니다. 노트 내용은 저장되며, ${this.recordsKept ? '기록은 임시로 보관하고 저장될 때까지 다시 시도합니다.' : '저장될 때까지 다시 시도합니다. 임시 보관소가 모자라 일부 기록은 보관하지 못했습니다. 기록이 저장되기 전에 앱을 닫으면 그 부분은 출처 모름이 됩니다.'}`);
  }
  /** All text is on disk, except entries that could not be brought back at the start. Records may still wait. */
  settleJournal() { if (this.kept.length || this.growthWaiting().length || this.notes.some(note => this.marksDirty(note) || this.isDirty(note))) this.writeJournal(); else this.journal?.clear(this.root); }
  async saveNote(note) {
    const record = this.record(note);
    for (let attempt = 0; attempt < 20; attempt++) {
      if (record.emptied?.settled) Object.assign(record, { base: '', hash: record.emptied.hash, emptied: null });
      if (!this.isDirty(note)) record.links = [];
      if (!this.isUnsaved(note)) return;
      if (!this.isDirty(note)) {
        const { marks } = record, result = await this.bridge.saveRecord(note.path, toRecord(marks, note.content));
        if (!this.recordResult(note, result)) return;
        if (result.record) { this.absorbRecord(note, result.record); continue; }
        record.savedMarks = marks; record.stored = {};
        if (result.missing) return; // Its deletion will be noticed.
        continue;
      }
      this.updateProperty(note);
      const text = note.content, marks = this.marksOf(note);
      if (record.lacking === 'fetching' || (record.lacking && (this.now() - record.lackedAt < LACK_AGAIN || record.lackTries >= LACK_TRIES) && record.lackedText === text)) return 'busy';
      const result = await this.bridge.save(note.path, text, record.hash, toRecord(marks, text));
      if (result.away) { record.lackedText = text; this.lack(note); }
      if (result.busy || result.away) return 'busy';
      if (record.lacking || record.lackTold) { record.lacking = ''; record.lackTries = 0; record.lackTold = false; this.on.lack(note); }
      if (result.conflict) {
        await this.absorb(note, result.file);
        const state = record.emptied; // Give whoever is writing the file time to finish.
        if (state && !state.settled) { if (++state.tries < 9) await new Promise(resolve => setTimeout(resolve, 250)); else state.settled = true; }
        continue;
      }
      if (result.missing) {
        const file = await this.bridge.create(note.folder, note.title, text, { format: record.format, record: toRecord(marks, text) });
        Object.assign(record, { hash: file.hash, seq: file.seq ?? record.seq, base: file.text, recent: [], emptied: null, links: [], savedMarks: marks, stored: {} }); this.recordResult(note, file); this.place(note, file.path);
        if (record.growth) { record.growthDirty = true; await this.saveGrowth(note); }
        this.on.notice(`“${note.title}” 파일이 사라져서 다시 만들었습니다.`); this.on.list();
        return;
      }
      note.created = result.created ?? note.created; record.links = []; record.recent.push({ text: record.base, at: this.now(), saved: result.updated });
      this.replaced(record); record.base = text; record.hash = result.hash; record.seq = result.seq ?? record.seq; record.stored = {};
      if (result.record) { this.absorbRecord(note, result.record); if (record.marks === marks) record.savedMarks = null; } else if (this.recordResult(note, result)) record.savedMarks = marks;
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
    const record = this.record(note), theirs = file.text; if (note.away || file.away) return; // What there is of it comes with `arrived`.
    if (late && file.readonly) return; // `told` says where it is.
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
      const marks = this.marksOf(note), unsaved = this.isDirty(note);
      if (unsaved) await this.keepCopy(note, note.content);
      // Its origins are needed when the text comes back, and what we saved a moment ago may be missing from it.
      if (!note.readonly) record.before = { text: note.content, marks, recent: !unsaved && record.recent.length > 0 };
      Object.assign(note, { readonly: file.readonly, content: '' }); this.setMarks(note, { runs: [], origins: {} }); Object.assign(record, { base: '', hash: file.hash, recent: [], links: [] });
      this.on.text(note, '', file.readonly); return;
    }
    if (note.readonly && !late) {
      // The empty text shown meanwhile was never anybody's edit, so there is nothing to merge.
      const { before } = record;
      if (before?.recent && removes(before.text, theirs)) await this.keepCopy(note, before.text, 'back', before.marks);
      record.before = null; this.accept(note, file); note.content = theirs; record.links = [];
      this.setMarks(note, before ? overlay(follow(before.marks, before.text, theirs), declared(theirs, { property: false })) : declared(theirs));
      this.on.text(note, theirs);
      return;
    }
    let ancestor = null; const back = record.recent.length && (file.earlier || record.past.includes(file.hash));
    if (back) {
      // Exactly an earlier version: somebody went back to it on purpose. It wins, ours is kept next to it.
      if (late) { await this.keepCopy(note, theirs); return; }
      await this.keepCopy(note, note.content, 'back'); ancestor = record.base;
    }
    // Whoever wrote into the replaced file cannot have seen the save that replaced it.
    if (late && !record.recent.length) { await this.keepCopy(note, theirs); return; }
    ancestor ??= [...record.recent.map(item => item.text), ...(late ? [] : [record.base])].reduce((best, text) => { const away = distance(text, theirs); return !best || away < best.away ? { text, away } : best; }, null).text;
    // Older than our last save and closest to it: put back from somewhere, by somebody who cannot have seen what it takes out.
    if (!late && !back && ancestor === record.base && file.updated < record.recent.at(-1)?.saved && (loses(record.base, theirs) || swallows(record.base, theirs, record.recent[0].text))) await this.keepCopy(note, note.content, 'back');
    let merged = merge3(ancestor, note.content, theirs);
    // Repeating our last edit on their text must not take anything out of it silently.
    if ((merged.conflict && !(late && alreadyIn(ancestor, note.content, theirs))) || (ancestor !== record.base && removes(theirs, merged.text))) {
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
    // Whoever follows the notation has already said which part is AI.
    this.setMarks(note, overlay(follow(this.marksOf(note), note.content, merged.text), declared(merged.text, { property: false })));
    this.write(note, merged.text); this.on.text(note, merged.text);
    if (record.ahead?.text === note.content) this.absorbRecord(note, record.ahead);
    if (this.isDirty(note)) this.schedule(); else this.remember(note);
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
  async keepCopy(note, text, reason = 'conflict', marks = null) {
    const time = new Date(this.now()), pad = value => String(value).padStart(2, '0');
    const title = `${note.title} (충돌 ${time.getFullYear()}-${pad(time.getMonth() + 1)}-${pad(time.getDate())} ${pad(time.getHours())}${pad(time.getMinutes())})`;
    marks ??= overlay(follow(this.marksOf(note), note.content, text), declared(text, { property: false }));
    const copy = this.addWith(await this.bridge.create(note.folder, title, text, { record: toRecord(marks, text) }), marks);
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
      else if (!late) this.add(file); else if (!file.readonly) this.add(await this.bridge.create(file.folder, file.title, file.text));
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
  /** Records that iCloud put beside ours, from another Mac. */
  takeCopies(file) { const note = file.copies && this.exactly(file.path); if (note && !note.readonly) for (const record of file.copies) this.absorbCopy(note, record); }
  /** The texts of these notes are here now. They become ordinary notes, with everything that has waited for them. */
  async arrived(files) {
    const came = [];
    for (const file of files) {
      const note = this.byPath(file.path); if (!note?.away) continue; const record = this.record(note), growth = record.growth && file.growth ? mergeGrowth(record.growth, file.growth) : file.growth ?? record.growth;
      Object.assign(note, { content: file.text, readonly: file.readonly, away: '', reason: '', created: file.created, updated: file.updated });
      Object.assign(record, { hash: file.hash, base: file.text, format: file.format, seq: file.seq ?? record.seq, growth, old: file.record?.text, stored: file.record, first: file.first, waiting: Boolean(file.recordAway), marks: null, savedMarks: null });
      this.takeCopies(file); came.push(note);
    }
    if (!came.length) return;
    const has = path => came.includes(this.byPath(path)), links = this.later.filter(({ path }) => has(path)); if (links.length) { this.later = this.later.filter(item => !links.includes(item)); this.finishLinks(links); this.tellLinks(links); }
    // Links in them still have the old name of what was renamed meanwhile.
    if (this.renames.length) { const live = this.notes.filter(note => !note.deleted); for (const { note, old } of this.renames) if (live.includes(note)) for (const { note: item, changes } of followNote(live, note, old).changed) if (came.includes(item)) this.relink(item, changes); if (!this.away().length) this.renames = []; }
    const entries = this.kept.filter(entry => !entry.growth && (has(entry.path) || (entry.hash && !this.isUnread(entry.path))));
    if (entries.length) { this.kept = this.kept.filter(entry => !entries.includes(entry)); const count = await this.recover(entries, () => this.saveDirty()); if (count) this.on.notice(`저장이 끝나지 않았던 노트 ${count}개를 복구했습니다.`); }
    if (this.kept.some(entry => entry.growth) && this.returnGrowth()) await this.saveAllGrowth();
    this.tellAside(await this.checkGrowth(came)); if (this.lostGrowth.length) await this.findGrowth(came.filter(note => !note.readonly && !this.record(note).growth));
    for (const note of came) this.on.text(note, note.content);
    if (links.length || this.listed) await this.keepList();
    this.on.away(came);
  }
  async external({ changed = [], added = [], removed = [], renamed = [], late = [], folders = null, records = [], growth = [], lostGrowth = null, away = [], trash = [], starred = null, first = [], here = [] }) {
    for (const path of here) { const note = this.byPath(path), record = note && this.record(note); if (record?.lacking !== 'failed') continue; record.lacking = ''; record.lackTries = 0; this.schedule(0); this.on.lack(note); } // Not only when the person asks.
    if (away.length) { const notes = []; for (const { path, reason } of away) { const note = this.byPath(path); if (note?.away) { note.away = 'failed'; note.reason = reason; notes.push(note); } } this.on.away(notes); }
    for (const item of trash) { const note = this.notes.find(note => note.deleted && note.id === item.id); if (note) this.forget(note); this.add(item, { deleted: true }); }
    if (starred) { const keys = new Set(starred.map(pathKey)); let more = false; for (const note of this.notes) if (!note.deleted) { if (keys.has(pathKey(note.path))) note.star = true; else more ||= note.star; } if (more) await this.saveStars(); }
    for (const { path, hash } of first) { const note = this.byPath(path), record = note && this.record(note); if (!record || record.hash !== hash || this.isDirty(note) || record.stored || record.marks !== record.savedMarks) continue; Object.assign(record, { first: true, marks: null, savedMarks: null }); this.on.marks(note); }
    for (const { from, to } of renamed) { const note = this.byPath(from); if (note) { this.place(note, to); this.on.text(note, note.content); await this.saveGrowth(note); } }
    if (renamed.length) await this.saveStars().catch(error => this.on.status('error', error));
    for (const file of late) { await this.take(file, { late: true }); if (file.told) this.on.notice(file.told); }
    for (const file of changed) if (!file.arrived) await this.take(file);
    await this.arrived(changed.filter(file => file.arrived));
    const before = new Set(this.notes);
    for (const file of added) await this.take(file, { added: true });
    if (lostGrowth) {
      this.lostGrowth = lostGrowth; const fresh = added.map(file => this.exactly(file.path)).filter(note => note && !before.has(note) && !note.readonly);
      // A new note under the name of an old one: its entries are about other text.
      const aside = []; for (const note of fresh) { const record = this.record(note); if (!record.growth || mayBelong(record.growth, note.content, this.marksOf(note).origins)) continue; record.growth = null; const name = await this.bridge.asideGrowth(note.path).catch(() => null); if (name) aside.push({ title: note.title, name }); }
      this.tellAside(aside);
      await this.findGrowth(fresh.filter(note => !this.record(note).growth));
    }
    if (added.length && this.kept.length) { this.returnGrowth(); await this.saveAllGrowth(); }
    for (const path of removed) {
      const note = this.exactly(path);
      if (!note) continue;
      if (this.isDirty(note)) { this.schedule(); continue; } // Saving creates it again.
      this.keepGrowth(note); this.forget(note); this.on.text(note, null);
    }
    // Text that waited for a note that is gone: at once, as at the next start.
    const alone = this.kept.filter(entry => !entry.growth && !entry.hash && removed.includes(entry.path) && !this.isUnread(entry.path));
    if (alone.length) { this.kept = this.kept.filter(entry => !alone.includes(entry)); const count = await this.recover(alone, () => this.saveDirty()); if (count) this.on.notice(`없어진 노트에 저장하지 못했던 글이 있어 ${alone.map(({ path }) => `“${split(path)[1]}”`).join(', ')} 노트로 되살렸습니다.`); }
    for (const { path, record, copy } of records) { const note = this.byPath(path); if (!note || note.readonly) continue; if (copy) this.absorbCopy(note, record); else this.absorbRecord(note, record); }
    for (const { path, growth: value } of growth) { const note = this.byPath(path); if (note && !note.readonly) this.absorbGrowth(note, value); }
    if (folders) this.folders = folders;
    if (added.length || removed.length || renamed.length || folders || trash.length || starred) this.on.list();
  }
  forget(note) { this.notes = this.notes.filter(item => item !== note); this.records.delete(note.id); }
  place(note, path) {
    const waiting = note.away ? this.kept.filter(entry => entry.path === note.path) : []; for (const entry of waiting) entry.path = path; // Text that waits for this note goes with it.
    note.path = path; [note.folder, note.title] = split(path); if (waiting.length) this.writeJournal();
  }

  // ── Files ────────────────────────────────────────────────────────────────
  create(folder, title, text = '', { created, updated } = {}, marks = declared(text)) {
    return this.enqueue(async () => { const note = this.addWith(await this.bridge.create(folder, title, text, { created, updated, record: text ? toRecord(marks, text) : undefined }), marks); if (this.record(note).blocked) this.settleJournal(); this.on.list(); return note; });
  }
  /**
   * Rename and/or move. Pass null to keep either part. Links to the note, and those in it, lead where they led: `{ changed, left, unread }`
   * says in how many notes they were changed, which notes have one that could not be, and whether links to files were left because the
   * list of files could not be read, all of it or `'some'` folders. Old and new name are compared here, in the queue, so that each link is changed once for each change.
   */
  move(note, place) {
    // The caller goes on as soon as everything is right in memory. Writing the other notes comes before any other work on the files.
    this.moves++;
    return new Promise((resolve, reject) => { const ready = this.away().some(item => item.away === 'fetching') ? this.gather() : null, go = () => { this.enqueue(async () => { this.moves--; const done = await this.moveNow(note, place); resolve(done); if (done.changed) { this.stopTimers(); await this.saveDirty({ moving: note }).catch(() => {}); } }).catch(reject); }; if (ready) void ready.then(go); else go(); });
  }
  /** Give the texts that are on their way a moment, without holding up the queue. One after the other, so that renames keep their order. */
  gather() { return this.gathering = (this.gathering ?? Promise.resolve()).then(async () => { for (const end = Date.now() + this.bringing; Date.now() < end && this.away().some(note => note.away === 'fetching');) await wait(20); }); }
  async moveNow(note, { title = null, folder = null }) {
    if (title !== null && invalidTitle(title)) throw new Error('제목은 비울 수 없고 \\ / : * ? " < > | 문자를 쓸 수 없습니다.');
    const next = { title: title?.trim().normalize('NFC') ?? note.title, folder: folder ?? note.folder };
    if (next.title === note.title && next.folder === note.folder) return { changed: 0, left: [], unread: false };
    if (note.away) throw new Error(NOT_HERE); this.requireFree(note); const old = { title: note.title, folder: note.folder };
    if (await this.saveNote(note) === 'busy') throw this.held(note);
    await this.saveGrowth(note);
    const live = () => this.notes.filter(item => !item.deleted); let files = null, unread = false;
    if (next.folder !== note.folder && this.bridge.others && pointsToFiles(buildIndex(live()), note)) try { const found = await this.bridge.others(); files = fileIndex(found.files); unread = found.skipped && 'some'; } catch { unread = true; }
    const plan = () => { const notes = live(); return { texts: notes.map(item => item.content), notes, ...retarget(notes, new Map([[note, next]]), { files }) }; };
    let links = plan(); const path = (next.folder && next.folder + '/') + next.title + '.md', list = this.linkList(new Map(links.changed.map(({ note: item, content, changes }) => [item, { content, links: pending(this.record(item).links, item.content, changes) }])), note, path), kept = list.length || this.listed;
    // The list is there before the file has its new name, so that an app that is stopped in between can still go on.
    if (kept) this.listed = true;
    let result; try { result = await this.bridge.move(note.path, next.folder, title === null ? undefined : next.title, kept ? list : undefined); } catch (error) { if (kept) await this.keepList(); throw error; }
    if (links.notes.some((item, i) => item.content !== links.texts[i])) links = plan(); // Somebody went on typing.
    if (result.recordFailed) { this.marksOf(note); this.recordResult(note, result); }
    this.place(note, result.path);
    if (links.changed.length) { for (const { note: item, changes } of links.changed) this.relink(item, changes); } else this.settleJournal();
    if (note.star) await this.saveStars();
    const away = this.away(); if (away.length) this.renames.push({ note, old });
    this.on.list();
    return { changed: links.changed.length, left: links.left, unread, ...(away.length && { away }) };
  }
  mkdir(folder) { return this.enqueue(async () => { await this.bridge.mkdir(folder); if (!this.folders.includes(folder)) this.folders.push(folder); this.on.list(); }); }
  star(note) { note.star = !note.star; return this.enqueue(() => this.saveStars()); }
  async saveStars() {
    const done = await this.bridge.setStarred(this.notes.filter(note => note.star && !note.deleted).map(note => note.path));
    if (done?.aside) this.on.notice(`즐겨찾기 목록을 읽을 수 없어 새로 만들었습니다. 이전 목록은 ${done.aside} 파일에 보관했습니다.`);
  }
  async trash(note) {
    if (note.away) throw new Error(NOT_HERE);
    for (let i = 0; await this.enqueue(() => this.trashNow(note)) === 'away'; i++) {
      const found = i < 2 && await Promise.race([this.bridge.fetch(note.path), wait(BRING_ONE)]); if (!found?.ok) throw new Error('iCloud에서 이 노트의 파일을 받지 못해 옮기지 않았습니다. 잠시 후 다시 시도해 주세요.');
    }
  }
  async trashNow(note) {
      this.requireFree(note);
      if (await this.saveNote(note) === 'busy') throw this.held(note);
      await this.saveGrowth(note);
      const result = await this.bridge.trash(note.path, this.record(note).hash, this.record(note).marks && !this.record(note).waiting ? toRecord(this.record(note).marks, note.content) : undefined);
      if (result.away) return 'away';
      if (result.conflict) { await this.take(result.file); throw new Error('방금 다른 앱에서 바뀐 노트라 옮기지 않았습니다. 내용을 확인해 주세요.'); }
      this.keepGrowth(note); this.forget(note);
      if (result.item) this.add(result.item, { deleted: true });
      this.on.list(); return undefined;
  }
  restore(note) { return this.enqueue(async () => { const file = await this.bridge.restore(note.id); this.forget(note); const back = this.add(file); if (file.recordFailed) { this.marksOf(back); this.recordResult(back, file); this.settleJournal(); } if (this.kept.length) this.returnGrowth(); if (file.growth) this.record(back).growthDirty = true; await this.saveGrowth(back); this.on.list(); return back; }); }
  purge(note) { return this.enqueue(async () => { await this.bridge.purge(note.id); const left = this.kept.filter(({ path, growth }) => !growth || path !== note.path || growth.seen?.print !== quickHash(note.content)); if (left.length !== this.kept.length) { this.kept = left; this.settleJournal(); } this.forget(note); this.on.list(); }); }
}
const split = path => { const at = path.lastIndexOf('/'); return [at < 0 ? '' : path.slice(0, at), path.slice(at + 1).replace(/\.md$/i, '').normalize('NFC')]; };
