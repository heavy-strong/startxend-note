// The browser build has no folder, so files live in localStorage behind the same interface as the desktop app.
import { claimsHuman } from './notes.js';
import { validateVault } from './core.js';
import { mergeGrowth, readGrowth } from './shared/growth.js';
import { planConversion } from './shared/convert.js';
import { folderOf, pathKey, safeName, titleOf, uniqueName } from './shared/names.js';

const KEY = 'folio-files-v1', LEGACY = 'folio-vault-v1';
const empty = () => ({ files: {}, folders: [], trash: {}, starred: [] });
export function webBridge(storage = localStorage, target = window, welcome = null) {
  let seen = empty(), seq = 0; // `seq` tells the order in which versions were read or written
  const load = () => { const raw = storage.getItem(KEY); return raw ? { ...empty(), ...JSON.parse(raw) } : empty(); };
  const store = state => { storage.setItem(KEY, JSON.stringify(state)); seen = state; };
  // When the storage is full, the text is worth more than its record. `drop` takes the record out again.
  const storeWith = (state, record, drop) => { try { store(state); return {}; } catch (error) { if (!record) throw error; drop(); store(state); return { recordFailed: error.message }; } };
  const update = work => { const state = load(), result = work(state); store(state); return result; };
  // The text itself identifies a version; localStorage is small enough for that.
  const view = (path, file) => ({ path, title: titleOf(path), folder: folderOf(path), text: file.text, hash: 'h' + file.text, created: file.created, updated: file.updated, readonly: '', seq: ++seq, record: file.record, first: file.first, growth: readGrowth(file.growth) ?? undefined });
  const slim = record => { if (!record) return undefined; const { text, ...rest } = record; return rest; }; // The text is stored right next to it.
  const free = (state, folder, title) => { const used = new Set(Object.keys(state.files).map(pathKey)), at = name => (folder ? folder + '/' : '') + name + '.md'; return at(uniqueName(safeName(title), name => used.has(pathKey(at(name))))); };
  const convert = vault => { const plan = planConversion(validateVault(vault)), state = empty(); for (const file of plan.files) { state.files[file.path] = file; if (file.star) state.starred.push(file.path); } plan.trash.forEach(file => { state.trash[crypto.randomUUID()] = { ...file, deletedAt: file.updated }; }); state.folders = plan.folders; return state; };
  return {
    web: true,
    async info() { return { vault: 'browser', recent: [], legacy: 0 }; },
    async open() {
      // The earlier format is converted once; its key stays as a backup.
      if (storage.getItem(KEY) === null) { const legacy = storage.getItem(LEGACY); if (legacy) store(convert(JSON.parse(legacy))); else if (welcome) store(convert(welcome())); }
      const state = seen = load();
      if (!state.opened) { state.opened = true; if (!Object.values(state.files).some(file => file.record)) for (const file of Object.values(state.files)) if (claimsHuman(file.text)) file.first = true; try { store(state); } catch { for (const file of Object.values(state.files)) delete file.first; } }
      return { root: 'browser', name: '브라우저 보관함', notes: Object.entries(state.files).map(([path, file]) => view(path, file)), folders: state.folders, starred: state.starred, trash: Object.entries(state.trash).map(([id, file]) => ({ ...view(file.path, file), id, deletedAt: file.deletedAt })) };
    },
    async save(path, text, baseHash, record) { const state = load(), file = state.files[path]; if (!file) return { missing: true }; if ('h' + file.text !== baseHash) return { conflict: true, file: view(path, file) }; file.text = text; delete file.first; file.record = slim(record) ?? file.record; file.updated = Date.now(); const kept = storeWith(state, file.record, () => { delete file.record; }); return { hash: 'h' + text, updated: file.updated, seq: ++seq, ...kept }; },
    async saveRecord(path, record) { try { return update(state => { if (!state.files[path]) return { missing: true }; if (state.files[path].text === record.text) state.files[path].record = slim(record); return {}; }); } catch (error) { return { recordFailed: error.message }; } },
    async saveGrowth(path, growth) { try { return update(state => { const file = state.files[path]; if (!file) return { missing: true }; file.growth = mergeGrowth(readGrowth(file.growth), growth); return { growth: file.growth }; }); } catch (error) { return { recordFailed: error.message }; } },
    async create(folder, title, text, dates = {}) { const state = load(), path = free(state, folder, title), now = Date.now(); state.files[path] = { text, created: dates.created ?? now, updated: dates.updated ?? now, record: slim(dates.record) }; const kept = storeWith(state, dates.record, () => { delete state.files[path].record; }); return { ...view(path, state.files[path]), ...kept }; },
    async move(path, folder, title) { return update(state => { const next = (folder ? folder + '/' : '') + (title ?? titleOf(path)) + '.md'; if (next === path) return { path }; if (Object.keys(state.files).some(other => other !== path && pathKey(other) === pathKey(next))) throw new Error('같은 이름의 노트가 이미 있습니다.'); state.files[next] = state.files[path]; delete state.files[path]; return { path: next }; }); },
    async mkdir(folder) { update(state => { if (!state.folders.includes(folder)) state.folders.push(folder); }); },
    async trash(path, baseHash, record) { const state = load(), file = state.files[path]; if (!file) return { missing: true }; if ('h' + file.text !== baseHash) return { conflict: true, file: view(path, file) }; const id = crypto.randomUUID(); state.trash[id] = { ...file, record: slim(record) ?? file.record, path, deletedAt: Date.now() }; delete state.files[path]; storeWith(state, record, () => { state.trash[id].record = file.record; }); return { item: { ...view(path, state.trash[id]), id, deletedAt: state.trash[id].deletedAt } }; },
    async restore(id) { return update(state => { const file = state.trash[id], path = free(state, folderOf(file.path), titleOf(file.path)); state.files[path] = file; delete state.trash[id]; return view(path, file); }); },
    async purge(id) { update(state => { delete state.trash[id]; }); },
    async setStarred(paths) { update(state => { state.starred = paths; }); },
    async refresh() {},
    onChange(callback) {
      target.addEventListener('storage', event => {
        if (event.key !== KEY) return;
        const before = seen, after = seen = load(), change = { changed: [], added: [], removed: [], renamed: [], records: [], growth: [], folders: after.folders };
        for (const [path, file] of Object.entries(after.files)) { if (!before.files[path]) change.added.push(view(path, file)); else if (before.files[path].text !== file.text) change.changed.push(view(path, file)); }
        for (const [path, file] of Object.entries(after.files)) if (file.record && JSON.stringify(file.record) !== JSON.stringify(before.files[path]?.record)) change.records.push({ path, record: { ...file.record, text: file.text } });
        for (const [path, file] of Object.entries(after.files)) if (file.growth && JSON.stringify(file.growth) !== JSON.stringify(before.files[path]?.growth)) change.growth.push({ path, growth: readGrowth(file.growth) });
        change.removed = Object.keys(before.files).filter(path => !after.files[path]);
        callback(change);
      });
    },
  };
}
