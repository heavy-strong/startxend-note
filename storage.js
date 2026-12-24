import { validateVault } from './core.js';
import { advance, changes, isEmpty, merge, snapshot } from './sync.js';

const KEY = 'folio-vault-v1';
const JOURNAL = 'folio-journal-v2';
const LEGACY_RECOVERY = 'folio-desktop-recovery-v1';
const SAVE_DELAY = 400;
const MAX_DELAY = 3000;
const bridge = window.folioDesktop;
export const desktop = Boolean(bridge);
export let vaultPath = '';

// Desktop writes go to the main process; the web build uses localStorage.
// Both report a conflict instead of overwriting data they have not seen.
const backend = desktop ? {
  read: () => bridge.loadVault(),
  write: (_vault, patch, revision) => bridge.savePatch(patch, revision),
} : {
  read: () => { const raw = localStorage.getItem(KEY); return { vault: raw ? JSON.parse(raw) : null, revision: raw, path: '' }; },
  write: (vault, _patch, revision) => {
    if (localStorage.getItem(KEY) !== revision) return { conflict: true };
    const raw = JSON.stringify(vault);
    localStorage.setItem(KEY, raw);
    return { revision: raw };
  },
};

let base = snapshot(null);
let revision = null;
let live = null;
let dirty = false;
let running = null;
let timer;
let deadline;
let status = () => {};
let merged = () => {};
export function onStorage(handlers) { status = handlers.status; merged = handlers.merged; }

function readDisk(result) {
  if (result.vault !== null) validateVault(result.vault);
  revision = result.revision;
  vaultPath = result.path;
  base = snapshot(result.vault);
  return result.vault;
}

/** Changes that never reached the disk, left by a crash or a failed save. */
function takeJournal(disk) {
  const text = localStorage.getItem(JOURNAL);
  if (text) {
    const journal = JSON.parse(text);
    return { base: { notes: new Map(journal.base.map(note => [note.id, note])), folders: [] }, patch: journal.patch };
  }
  const legacy = desktop && localStorage.getItem(LEGACY_RECOVERY);
  if (!legacy) return null;
  // The old format stored the complete vault without saying what it was based on.
  const vault = validateVault(JSON.parse(JSON.parse(legacy).serialized));
  return { base: snapshot(null), patch: { ...changes(snapshot(disk), vault), removed: [] } };
}

export async function loadVault() {
  const disk = readDisk(await backend.read());
  let journal = null;
  try { journal = takeJournal(disk); }
  catch {
    // Unreadable journals are set aside, never deleted and never fatal.
    for (const key of [JOURNAL, LEGACY_RECOVERY]) {
      const text = localStorage.getItem(key);
      if (text) { localStorage.setItem(key + '-unreadable', text); localStorage.removeItem(key); }
    }
  }
  if (!journal || isEmpty(journal.patch)) { localStorage.removeItem(LEGACY_RECOVERY); return { vault: disk, recovered: 0 }; }
  const result = merge(disk, journal.base, journal.patch, { keepNewer: true });
  const recovered = changes(base, result.vault).notes.length;
  // The journal stays until the recovered notes are safely on disk.
  if (recovered) saveVault(result.vault);
  else { localStorage.removeItem(JOURNAL); localStorage.removeItem(LEGACY_RECOVERY); }
  return { vault: result.vault, recovered };
}

export function saveVault(vault) {
  live = vault; dirty = true;
  status('saving');
  clearTimeout(timer);
  timer = setTimeout(run, SAVE_DELAY);
  deadline ??= setTimeout(run, MAX_DELAY);
}

function run() {
  clearTimeout(timer); clearTimeout(deadline); deadline = undefined;
  running ??= write().finally(() => { running = null; });
  running.catch(() => {}); // Reported through status(); flushVault() also rethrows.
  return running;
}

async function write() {
  try {
    while (dirty) { dirty = false; await commit(); }
    status('saved');
  } catch (error) { dirty = true; status('error', error); throw error; }
}

async function commit() {
  for (let attempt = 0; attempt < 5; attempt++) {
    const patch = changes(base, live);
    if (isEmpty(patch)) return;
    try {
      const before = patch.notes.map(note => base.notes.get(note.id)).filter(Boolean);
      localStorage.setItem(JOURNAL, JSON.stringify({ base: before, patch }));
    } catch { /* A large import can exceed the quota. The disk write below is what counts. */ }
    const result = backend.write(live, patch, revision);
    const saved = result instanceof Promise ? await result : result;
    if (!saved.conflict) {
      revision = saved.revision;
      advance(base, patch);
      localStorage.removeItem(JOURNAL); localStorage.removeItem(LEGACY_RECOVERY);
      return;
    }
    const previous = base;
    const reply = await backend.read();
    // Recompute after the await so that typing during the read is included.
    const mine = changes(previous, live);
    const lost = previous.notes.size > 0 && reply.vault === null;
    const disk = readDisk(reply);
    // A missing file is not a decision to delete every note. The base is empty now, so the next
    // round writes the whole vault from memory.
    if (lost) continue;
    const { vault, conflicts } = merge(disk, previous, mine);
    live.notes = vault.notes; live.folders = vault.folders;
    merged(conflicts);
  }
  throw new Error('보관함이 계속 변경되어 저장하지 못했습니다. 잠시 후 다시 시도합니다.');
}

/** Resolves only when every change so far is on disk. */
export async function flushVault() { while (dirty || running) await run(); }
/** Compares contents, so on the web it is accurate right after a synchronous flush. */
export const hasUnsaved = () => live !== null && !isEmpty(changes(base, live));
export function showVault() { return bridge?.showVault(); }

const removeCloseListener = bridge?.onCloseRequested(async () => {
  try { await flushVault(); bridge.readyToClose(); }
  catch (error) { bridge.cancelClose(error.message); }
});
if (import.meta.hot) import.meta.hot.dispose(() => removeCloseListener?.());
