import { decodeText } from './text.js';

/**
 * Copy a folder of Markdown files, such as an Obsidian vault, into new notes.
 * Files are only read. Notes that are already here unchanged are skipped, so a
 * repeated import adds just what is new.
 */
export async function importFolder(files, existing, { newId = () => crypto.randomUUID(), progress = () => {} } = {}) {
  const key = note => JSON.stringify([note.folder.normalize('NFC'), note.title.normalize('NFC'), note.content]);
  const known = new Set(existing.map(key));
  const result = { notes: [], folders: new Set(), duplicates: 0, attachments: 0, failed: [] };
  let done = 0;
  for (const file of files) {
    if (++done % 200 === 0) progress(done, files.length);
    const parts = (file.webkitRelativePath || file.name).normalize('NFC').split('/');
    if (parts.length > 1) parts.shift(); // The chosen folder itself.
    if (parts.some(part => part.startsWith('.'))) continue; // .obsidian, .trash, .DS_Store
    const name = parts.pop();
    if (!/\.(md|markdown)$/i.test(name)) { result.attachments++; continue; }
    try {
      if (file.size > 10 * 1024 * 1024) throw new Error('10MB 초과');
      const content = decodeText(await file.arrayBuffer()).replace(/\r\n?/g, '\n');
      const folder = parts.join('/');
      const note = { id: newId(), title: name.replace(/\.[^.]+$/, ''), content, folder, tags: [], star: false, created: file.lastModified, updated: file.lastModified, deleted: false };
      if (known.has(key(note))) { result.duplicates++; continue; }
      known.add(key(note));
      result.notes.push(note);
      if (folder) result.folders.add(folder);
    } catch (error) { result.failed.push(`${parts.concat(name).join('/')}: ${error.message}`); }
  }
  return result;
}
