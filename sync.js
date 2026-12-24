// Pure helpers for incremental saves and merges. A "base" is what we last knew
// to be on disk; a "patch" is what this window changed since then.
const sameValue = (a, b) => a === b || (typeof a === 'object' && typeof b === 'object' && JSON.stringify(a) === JSON.stringify(b));
export function sameNote(a, b) {
  if (!a || !b) return false;
  for (const key of new Set([...Object.keys(a), ...Object.keys(b)])) if (!sameValue(a[key], b[key])) return false;
  return true;
}
const copyNote = note => ({ ...note, tags: [...note.tags] });
export const snapshot = vault => ({ notes: new Map((vault?.notes ?? []).map(note => [note.id, copyNote(note)])), folders: [...(vault?.folders ?? [])] });

export function changes(base, vault) {
  const ids = new Set();
  const notes = [];
  for (const note of vault.notes) {
    ids.add(note.id);
    if (!sameNote(note, base.notes.get(note.id))) notes.push(copyNote(note));
  }
  const removed = [...base.notes.keys()].filter(id => !ids.has(id));
  const folders = sameValue(base.folders, vault.folders) ? null : [...vault.folders];
  return { notes, removed, folders };
}
export const isEmpty = patch => !patch.notes.length && !patch.removed.length && !patch.folders;

export function advance(base, patch) {
  for (const note of patch.notes) base.notes.set(note.id, note);
  for (const id of patch.removed) base.notes.delete(id);
  if (patch.folders) base.folders = [...patch.folders];
}

/**
 * Apply our patch on top of a disk version that somebody else changed.
 * When both sides edited one note, ours keeps the ID (it may be open in the
 * editor) and the disk version is kept next to it as a separate note.
 * With `keepNewer`, for a journal that may be old, the later of the two keeps the ID.
 */
export function merge(disk, base, patch, { newId = () => crypto.randomUUID(), keepNewer = false } = {}) {
  const notes = new Map((disk?.notes ?? []).map(note => [note.id, note]));
  const added = [];
  let conflicts = 0;
  for (const mine of patch.notes) {
    const theirs = notes.get(mine.id);
    const before = base.notes.get(mine.id);
    if (!theirs) { added.push(mine); continue; }
    if (!sameNote(theirs, mine) && !sameNote(theirs, before)) {
      conflicts++;
      if (keepNewer && theirs.updated > mine.updated) { added.push({ ...mine, id: newId(), title: `${mine.title} (충돌 사본)` }); continue; }
      added.push({ ...theirs, id: newId(), title: `${theirs.title} (충돌 사본)` });
    }
    notes.set(mine.id, mine);
  }
  for (const id of patch.removed) if (sameNote(notes.get(id), base.notes.get(id))) notes.delete(id);
  const folders = [...new Set([...(disk?.folders ?? []), ...(patch.folders ?? [])])];
  return { vault: { ...disk, notes: [...added, ...notes.values()], folders }, conflicts };
}
