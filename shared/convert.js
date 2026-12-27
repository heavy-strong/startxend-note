import { leadsTo, retarget } from '../links.js';
import { frontmatter, norm } from '../notes.js';
import { pathKey, safeFolder, safeName } from './names.js';

const quote = tag => /^[\p{L}\p{N}_/-]+$/u.test(tag) && /\D/.test(tag) ? tag : JSON.stringify(tag);
/**
 * Tags were a separate field in the JSON vault; in a file they belong to its properties.
 * Only the plain forms of a `tags` property are extended. Any other form stays as it is,
 * and the tags go into a property of their own.
 */
export function addTags(content, tags) {
  if (!tags.length) return content;
  const front = frontmatter(content), list = items => items.map(tag => `  - ${quote(tag)}`);
  const wanted = [...new Set(tags.map(tag => tag.normalize('NFC')))];
  if (!front.length) return `---\n${['tags:', ...list(wanted)].join('\n')}\n---\n${content}`;
  const lines = content.slice(0, front.length).replace(/\n$/, '').split('\n');
  const done = () => lines.join('\n') + '\n' + content.slice(front.length);
  const at = lines.findIndex((line, i) => i > 0 && /^(["']?)tags\1\s*:/i.test(line));
  if (at < 0) { lines.splice(lines.length - 1, 0, 'tags:', ...list(wanted)); return done(); }
  let end = at + 1; while (/^\s*- /.test(lines[end])) end++;
  const value = lines[at].match(/^tags:(?:[ \t]+(.*))?$/i)?.[1]?.trim() ?? (/^tags:$/i.test(lines[at]) ? '' : null);
  const items = lines.slice(at + 1, end), plain = /^\s*- (?:"[^"\\]*"|'[^']*'|[\p{L}\p{N}_/-][\p{L}\p{N}_/ -]*)\s*$/u;
  const simple = value !== null && !/^\s+\S/.test(lines[end] ?? '') && (value === '' ? items.every(item => plain.test(item)) : !items.length && /^(?:\[[\p{L}\p{N}_/\-\s,]*\]|[\p{L}\p{N}_/\-\s,]+)$/u.test(value));
  if (!simple) { lines.splice(lines.length - 1, 0, 'folio-tags:', ...list(wanted)); return done(); }
  const known = value === '' ? items.map(item => item.replace(/^\s*- /, '').trim().replace(/^(["'])(.*)\1$/, '$2')) : value.split(/[[\],\s]+/).filter(Boolean);
  const added = wanted.filter(tag => !known.includes(tag));
  if (!added.length) return content;
  if (value === '') lines.splice(end, 0, ...list(added).map(line => (items[0]?.match(/^\s*/)[0] ?? '  ') + line.trimStart()));
  else lines.splice(at, 1, 'tags:', ...list([...known, ...added]));
  return done();
}

/** Half an emoji cannot be stored in a file, and a byte order mark at the start would vanish. */
const clean = text => text.toWellFormed();
/** Where `[[target]]` led in the app that wrote these notes: a title in any folder, first in the folder of the note, then the one with the fewest folders above. */
function ledTo(index, link, from) {
  if (link.how !== 'wiki') return leadsTo(index, link, from); // These were no links to notes then.
  const target = link.address.trim(), at = index.titles.has(norm(target)) ? -1 : target.indexOf('#'), path = (at < 0 ? target : target.slice(0, at)).trim(), heading = at < 0 ? '' : target.slice(at + 1).split('#').at(-1).trim(), clean = norm(path).replace(/\.md$/, '');
  let found = index.titles.get(clean); const cut = clean.lastIndexOf('/');
  if (!found && cut >= 0) found = index.titles.get(clean.slice(cut + 1).trim())?.filter(note => ('/' + norm(note.folder)).endsWith('/' + clean.slice(0, cut).replace(/^\/+/, '')));
  const byAlias = !found?.length, rank = note => note.folder === from.folder ? 0 : 1 + note.folder.split('/').length;
  return { note: (byAlias ? index.aliases.get(clean) ?? [] : found).reduce((best, note) => !best || rank(note) < rank(best) ? note : best, null), path, heading, byAlias };
}
/** The files a JSON vault becomes. Nothing is dropped: trashed notes are listed separately. */
export function planConversion(vault) {
  let cleaned = 0, renamed = 0;
  const notes = vault.notes.map(source => {
    const note = { ...source, title: clean(source.title), folder: clean(source.folder), content: clean(source.content).replace(/^\ufeff+/, ''), tags: source.tags.map(clean) };
    if (['title', 'folder', 'content'].some(key => note[key] !== source[key]) || note.tags.some((tag, i) => tag !== source.tags[i])) cleaned++;
    note.content = note.content.replace(/\r\n?/g, '\n');
    return note;
  });
  const used = new Set(), counters = new Map(), moved = new Map();
  for (const note of notes) {
    const folder = safeFolder(note.folder), place = `${note.deleted ? '\0trash/' : ''}${folder}/`, base = safeName(note.title), key = pathKey(place + base);
    let title = base, count = counters.get(key) ?? 0;
    while (used.has(pathKey(place + title))) title = `${base} ${++count}`;
    counters.set(key, count); used.add(pathKey(place + title));
    if (title !== note.title.normalize('NFC').trim()) renamed++;
    if (title !== note.title || folder !== note.folder) moved.set(note, { title, folder });
  }
  // All links are read by the rule of the old app, with the old names, and written for the one of now.
  const live = notes.filter(note => !note.deleted);
  const { changed } = retarget(live, new Map([...moved].filter(([note]) => !note.deleted)), { read: ledTo });
  for (const { note, content } of changed) note.content = content;
  for (const [note, place] of moved) Object.assign(note, place);
  const file = note => ({ path: (note.folder ? note.folder + '/' : '') + note.title + '.md', text: addTags(note.content, note.tags), created: note.created, updated: note.updated, star: Boolean(note.star) });
  return { files: live.map(file), trash: notes.filter(note => note.deleted).map(file), folders: [...new Set(vault.folders.map(folder => safeFolder(clean(folder))).filter(Boolean))], renamed, cleaned };
}
