import { frontmatter, renameLinks } from '../notes.js';
import { pathKey, safeFolder, safeName, uniqueName } from './names.js';

const quote = tag => /^[\p{L}\p{N}_/-]+$/u.test(tag) && /\D/.test(tag) ? tag : JSON.stringify(tag);
/** Tags were a separate field in the JSON vault; in a file they belong to its properties. */
export function addTags(content, tags) {
  if (!tags.length) return content;
  const front = frontmatter(content);
  const existing = front.props.find(([key]) => key.toLowerCase() === 'tags');
  const known = existing ? [].concat(existing[1]).flatMap(value => value.split(/[,\s]+/)).filter(Boolean) : [];
  const all = [...new Set([...known, ...tags.map(tag => tag.normalize('NFC'))])];
  if (all.length === known.length) return content;
  const block = ['tags:', ...all.map(tag => `  - ${quote(tag)}`)];
  if (!front.length) return `---\n${block.join('\n')}\n---\n${content}`;
  const lines = content.slice(0, front.length).replace(/\n$/, '').split('\n');
  const at = lines.findIndex((line, i) => i > 0 && /^tags:/i.test(line));
  if (at < 0) lines.splice(lines.length - 1, 0, ...block);
  else { let end = at + 1; while (/^\s*- /.test(lines[end])) end++; lines.splice(at, end - at, ...block); }
  return lines.join('\n') + '\n' + content.slice(front.length);
}

/** The files a JSON vault becomes. Nothing is dropped: trashed notes are listed separately. */
export function planConversion(vault) {
  const notes = vault.notes.map(note => ({ ...note, content: note.content.replace(/\r\n?/g, '\n') }));
  const live = notes.filter(note => !note.deleted);
  const used = new Set();
  let renamed = 0;
  for (const note of notes) {
    const folder = safeFolder(note.folder), place = note.deleted ? '\0trash/' : '';
    const title = uniqueName(safeName(note.title), name => used.has(pathKey(`${place}${folder}/${name}`)));
    used.add(pathKey(`${place}${folder}/${title}`));
    note.folder = folder;
    if (title === note.title.normalize('NFC').trim()) { note.title = title; continue; }
    renamed++;
    const old = note.title; note.title = title;
    if (!note.deleted && old.trim()) for (const change of renameLinks(live, note, old)) change.note.content = change.content;
  }
  const file = note => ({ path: (note.folder ? note.folder + '/' : '') + note.title + '.md', text: addTags(note.content, note.tags), created: note.created, updated: note.updated, star: Boolean(note.star) });
  return { files: live.map(file), trash: notes.filter(note => note.deleted).map(file), folders: [...new Set(vault.folders.map(safeFolder).filter(Boolean))], renamed };
}
