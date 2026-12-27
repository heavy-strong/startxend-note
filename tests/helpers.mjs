import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { FolderVault } from '../desktop/folder-vault.mjs';
import { NoteStore } from '../store.js';

export const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
export async function until(check, ms = 8000) { const end = Date.now() + ms; while (Date.now() < end) { if (await check()) return true; await sleep(10); } return false; }
export function tempFolder(t) { const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'folio-test-'))); t.after(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 40 })); return dir; } // Somebody may still write there.
/** The real store on the real file layer; only the Electron window is missing. */
export async function openStore(t, root, { journal, refuse = null, on = {}, ...options } = {}) {
  let send = () => {};
  const errors = [], notices = [], texts = [];
  const vault = new FolderVault(root, { ...options, onChange: change => send(change), onError: error => errors.push(error) });
  const bridge = { onChange: fn => { send = fn; } };
  for (const name of ['open', 'save', 'saveRecord', 'saveGrowth', 'adoptGrowth', 'asideGrowth', 'create', 'move', 'linked', 'others', 'mkdir', 'trash', 'restore', 'purge', 'setStarred', 'fetch', 'refresh']) bridge[name] = async (...args) => { if (refuse?.(name, args)) throw new Error('EACCES'); return structuredClone(await vault[name](...args)); };
  const store = new NoteStore(bridge, { notice: text => notices.push(text), text: (note, text) => texts.push([note.path, text]), ...on }, { journal });
  t.after(() => { store.stopTimers(); clearTimeout(store.missedTimer); clearTimeout(store.recordTimer); clearTimeout(store.growthTimer); store.schedule = () => {}; return vault.close(); }); // Otherwise it keeps trying to save into the deleted folder.
  const recovered = await store.load();
  return { store, vault, bridge, errors, notices, texts, recovered, note: title => store.notes.find(note => note.title === title && !note.deleted) };
}
export const files = root => fs.readdirSync(root, { recursive: true }).filter(name => name.endsWith('.md') && !name.split('/').some(part => part.startsWith('.')));
export const allText = root => files(root).map(name => fs.readFileSync(path.join(root, name), 'utf8')).join('\n');
