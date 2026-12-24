/** Rules for turning titles and folders into file paths. */
const FORBIDDEN = /[\\/:*?"<>|\u0000-\u001f]/g;
export const invalidTitle = title => !title.trim() || title.trim().startsWith('.') || new RegExp(FORBIDDEN.source).test(title) || new TextEncoder().encode(title.trim() + '.md').length > 250;
export function safeName(title) {
  let name = title.normalize('NFC').replace(FORBIDDEN, '-').replace(/\s+/g, ' ').trim().replace(/^\.+/, '').trim();
  while (new TextEncoder().encode(name).length > 200) name = [...name].slice(0, -1).join('');
  return name || '제목 없는 노트';
}
export const safeFolder = folder => folder.split('/').filter(part => part.trim()).map(safeName).join('/');
export const titleOf = path => path.slice(path.lastIndexOf('/') + 1).replace(/\.md$/i, '').normalize('NFC');
/** The folder as stored on disk; shown and compared in NFC. */
export const folderOf = path => path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : '';
export const isHidden = path => path.split('/').some(part => part.startsWith('.'));
/** macOS treats these as the same file. */
export const pathKey = path => path.normalize('NFC').toLowerCase();
/** `name`, `name 1`, `name 2`… until `taken` says no. */
export function uniqueName(name, taken) { let next = name; for (let i = 1; taken(next); i++) next = `${name} ${i}`; return next; }
