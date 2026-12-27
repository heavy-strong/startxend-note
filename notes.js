// What Folio derives from note text: tags, properties, headings and search. Links are in links.js.
// Pure functions, so they are tested without a browser.
export const norm = text => text.normalize('NFC').trim().replace(/\s+/g, ' ').toLowerCase();
const unquote = text => text.trim().replace(/^(["'])(.*)\1$/, '$2');
const TAG = /(^|[\s(])#([\p{L}\p{N}_/-]*[\p{L}_/-][\p{L}\p{N}_/-]*)/gu;

/** Does the note say `authorship: human`? Only a hint: the word stays when others add text. */
export const claimsHuman = text => /^---/.test(text) && /authorship/i.test(text) && String(frontmatter(text).props.find(([key]) => key.toLowerCase() === 'authorship')?.[1] ?? '').toLowerCase() === 'human';
/** Properties at the top of a note. Reads the plain subset Obsidian writes: scalars and lists. */
export function frontmatter(content) {
  const match = content.match(/^---[ \t]*\n(?:([\s\S]*?)\n)?---[ \t]*(?:\n|$)/);
  if (!match) return { props: [], length: 0, lines: 0 };
  const props = [];
  for (const line of (match[1] ?? '').split('\n')) {
    const item = line.match(/^\s*- (.*)$/);
    if (item && props.length) {
      const last = props.at(-1);
      if (!Array.isArray(last[1])) last[1] = last[1] ? [last[1]] : [];
      last[1].push(unquote(item[1]));
      continue;
    }
    const pair = line.match(/^([^\s:#][^:]*):(?:\s+(.*))?$/);
    if (!pair) continue;
    const value = (pair[2] ?? '').trim();
    const list = value.match(/^\[(?!\[)(.*)\]$/);
    props.push([pair[1].trim(), list ? list[1].split(',').map(unquote).filter(Boolean) : unquote(value)]);
  }
  return { props, length: match[0].length, lines: match[0].split('\n').length - 1 };
}

/** Can a line be added to these properties? `{a: 1}`, a list, or indented lines are read, but not written. */
export const canAdd = head => { const first = head.split('\n').slice(1).find(line => line.trim() && !line.trim().startsWith('#')); return !first || /^(?:---|(?![{[]|- )\S)/.test(first); };

const blank = text => text.replace(/[^\n]/g, ' ');
/** Same length as the input, with code replaced by spaces: links and tags in code are not real. */
export function maskCode(content) {
  let fence = null;
  const lines = content.split('\n').map(line => {
    const mark = line.match(/^ {0,3}(?:> ?)*(`{3,}|~{3,})(.*)$/s);
    if (fence) {
      if (mark && mark[1][0] === fence[0] && mark[1].length >= fence.length && !mark[2].trim()) fence = null;
      return blank(line);
    }
    if (mark && !mark[2].includes('`')) { fence = mark[1]; return blank(line); }
    return line;
  });
  return lines.join('\n').replace(/(?<!`)(`+)(?!`)([^\n]*?[^`\n])\1(?!`)/g, blank);
}

/** For each line: which block that hides Markdown (code, comment, formula) is still open after it. */
export function openAfter(lines, skip = 0) {
  let fence = '', other = '';
  return lines.map((line, i) => {
    if (i < skip) return '';
    const mark = !other && line.match(/^ {0,3}(?:> ?)*(`{3,}|~{3,})(.*)$/s);
    if (fence) { if (mark && mark[1][0] === fence[0] && mark[1].length >= fence.length && !mark[2].trim()) fence = ''; return fence; }
    if (mark && !mark[2].includes('`')) return fence = mark[1];
    const text = line.trim();
    if (other) { if (text.includes(other)) other = ''; return other; }
    for (const [start, end] of [['%%', '%%'], ['$$', '$$'], ['<!--', '-->']]) if (text.startsWith(start) && !text.slice(start.length).includes(end)) other = end;
    return other;
  });
}
/** Also a comment that starts in the middle of a line. */
export const unclosed = text => { const seen = maskCode(text.slice(frontmatter(text).length)); return openAfter(text.split('\n'), frontmatter(text).lines).at(-1) || (seen.split('%%').length % 2 ? '' : '%%') || (seen.lastIndexOf('<!--') > seen.lastIndexOf('-->') ? '-->' : ''); };

/** Without closing `#` marks. A loop, because a regular expression takes minutes on a long run of spaces. */
function headingText(text) {
  const back = (end, chars) => { while (end > 1 && chars.includes(text[end - 1])) end--; return end; };
  return text.slice(0, back(back(back(text.length, ' \t'), '#'), ' \t'));
}

const cache = new WeakMap();
/** Parsed view of a note, recomputed only when its text changes. */
export function info(note) {
  const known = cache.get(note);
  if (known && known.content === note.content && known.title === note.title && known.own === note.tags) return known;
  let result; try { result = parse(note); } catch (error) { // One odd note must not take the search, the links or the graph of all others away. Its text stays out of the log.
    console.error('읽지 못한 노트', note.path, error.name); result = { content: note.content, title: note.title, own: note.tags, front: { props: [], length: 0, lines: 0 }, headings: [], tags: [], tagKeys: [], aliases: [], text: note.content, lowerText: note.content.toLowerCase(), lowerTitle: norm(note.title) };
  }
  cache.set(note, result);
  return result;
}
function parse(note) {
  const { content } = note;
  const front = frontmatter(content);
  const masked = blank(content.slice(0, front.length)) + maskCode(content.slice(front.length));
  const headings = [];
  masked.split('\n').forEach((line, index) => { const m = line.match(/^ {0,3}(#{1,6})[ \t]+([^ \t].*)$/s); if (m) headings.push({ line: index, level: m[1].length, text: headingText(m[2]) }); });
  const property = names => front.props.filter(([key]) => names.includes(key.toLowerCase())).flatMap(([, value]) => Array.isArray(value) ? value : value.split(/[,\s]+/)).filter(Boolean);
  const tags = new Map();
  for (const tag of [...note.tags, ...property(['tags', 'tag', 'folio-tags']), ...[...masked.matchAll(TAG)].map(m => m[2])]) {
    const clean = tag.replace(/^#/, '').replace(/\/+$/, '').normalize('NFC').trim();
    if (clean && !tags.has(norm(clean))) tags.set(norm(clean), clean);
  }
  const aliases = front.props.filter(([key]) => ['aliases', 'alias'].includes(key.toLowerCase())).flatMap(([, value]) => value).filter(Boolean);
  const text = content.slice(front.length).normalize('NFC');
  return { content, title: note.title, own: note.tags, front, headings, tags: [...tags.values()], tagKeys: [...tags.keys()], aliases, text, lowerText: text.toLowerCase(), lowerTitle: norm(note.title) };
}
export const hasTag = (note, tag) => { const key = norm(tag); return info(note).tagKeys.some(t => t === key || t.startsWith(key + '/')); };
export const inFolder = (note, folder) => note.folder === folder || note.folder.startsWith(folder + '/');

/** Link lookup by title, folder path and alias, ignoring case and Unicode form. */
export function buildIndex(notes) {
  const titles = new Map(), aliases = new Map();
  const add = (map, key, note) => { if (!key) return; const list = map.get(key); if (list) list.push(note); else map.set(key, [note]); };
  for (const note of notes) { const i = info(note); add(titles, i.lowerTitle, note); for (const alias of i.aliases) add(aliases, norm(alias), note); }
  return { titles, aliases };
}
export const linkable = title => Boolean(title.trim()) && !/[\[\]|#^]/.test(title);

const subsequence = (query, text) => { let at = 0; for (const char of query) { at = text.indexOf(char, at) + 1; if (!at) return false; } return true; };
/** Every word must match. Titles rank above body text, then the most recently edited note wins. */
export function search(notes, query, limit = 50) {
  const q = norm(query);
  const recent = (a, b) => b.note.updated - a.note.updated;
  if (!q) return notes.map(note => ({ note, score: 0, at: -1 })).sort(recent).slice(0, limit);
  const words = q.split(' ');
  const tags = words.filter(word => /^#./.test(word)).map(word => word.slice(1));
  const terms = words.filter(word => !/^#./.test(word));
  const plain = terms.join(' ');
  const results = [];
  for (const note of notes) {
    const i = info(note);
    if (!tags.every(tag => i.tagKeys.some(key => key.includes(tag)))) continue;
    if (!terms.length) { results.push({ note, score: 1, at: -1 }); continue; }
    const names = [i.lowerTitle, ...i.aliases.map(norm)];
    let score = 0, at = -1;
    if (names.includes(plain)) score = 1000;
    else if (names.some(name => name.startsWith(plain))) score = 800;
    else if (names.some(name => name.includes(plain))) score = 600;
    else if (names.some(name => terms.every(term => name.includes(term)))) score = 500;
    else {
      const path = norm(note.folder) + '/' + i.lowerTitle;
      if (terms.every(term => path.includes(term) || i.tagKeys.some(key => key.includes(term)) || i.lowerText.includes(term))) {
        score = 100 + 50 * terms.filter(term => i.lowerTitle.includes(term)).length + (i.lowerText.includes(plain) ? 20 : 0);
      } else if (!tags.length && plain.length > 1 && subsequence(plain.replaceAll(' ', ''), i.lowerTitle)) score = 50;
      else continue;
    }
    at = i.lowerText.indexOf(plain);
    if (at < 0) at = Math.max(-1, ...terms.map(term => i.lowerText.indexOf(term)));
    results.push({ note, score, at });
  }
  return results.sort((a, b) => b.score - a.score || recent(a, b)).slice(0, limit);
}
export function snippet(note, at, length = 110) {
  const { text } = info(note);
  const start = at > 30 ? at - 30 : 0;
  return (start ? '…' : '') + text.slice(start, start + length).replace(/\s+/g, ' ').trim();
}

/** Folder names with their missing parents, in tree order. */
export function folderTree(vault, notes) {
  const all = new Set();
  for (const path of [...vault.folders, ...notes.map(note => note.folder)]) {
    const parts = path.split('/').filter(Boolean);
    for (let depth = 1; depth <= parts.length; depth++) all.add(parts.slice(0, depth).join('/'));
  }
  const counts = new Map();
  for (const note of notes) { const parts = note.folder.split('/').filter(Boolean); for (let d = 1; d <= parts.length; d++) { const key = parts.slice(0, d).join('/'); counts.set(key, (counts.get(key) ?? 0) + 1); } }
  const compare = (a, b) => { const x = a.split('/'), y = b.split('/'); for (let i = 0; i < Math.min(x.length, y.length); i++) if (x[i] !== y[i]) return x[i].localeCompare(y[i], 'ko'); return x.length - y.length; };
  return [...all].sort(compare).map(path => ({ path, name: path.split('/').at(-1), depth: path.split('/').length - 1, count: counts.get(path) ?? 0 }));
}

const isTemplateFolder = folder => /(^|\/)(templates?|템플릿)(\/|$)/i.test(folder.normalize('NFC'));
export const templates = notes => notes.filter(note => isTemplateFolder(note.folder));
export const dailyTemplate = notes => templates(notes).find(note => ['일일 노트', '데일리 노트', 'daily', 'daily note', 'daily notes'].includes(norm(note.title)));
/** The places in a template that get a value, as changes to its text. */
export function templateChanges(text, title, date = new Date()) {
  const pad = value => String(value).padStart(2, '0');
  const format = pattern => pattern.replace(/YYYY|YY|MM|DD|HH|mm|ss|dddd|ddd/g, token => ({
    YYYY: date.getFullYear(), YY: pad(date.getFullYear() % 100), MM: pad(date.getMonth() + 1), DD: pad(date.getDate()), HH: pad(date.getHours()), mm: pad(date.getMinutes()), ss: pad(date.getSeconds()),
    dddd: date.toLocaleDateString('ko-KR', { weekday: 'long' }), ddd: date.toLocaleDateString('ko-KR', { weekday: 'short' }),
  }[token]));
  return [...text.matchAll(/\{\{\s*(title|date|time)\s*(?::([^}]+))?\}\}/gi)].map(({ index, 0: all, 1: name, 2: pattern }) => ({ from: index, to: index + all.length, insert: name.toLowerCase() === 'title' ? title : format(pattern?.trim() ?? (name.toLowerCase() === 'date' ? 'YYYY-MM-DD' : 'HH:mm')) }));
}
export const expandTemplate = (text, title, date) => templateChanges(text, title, date).reduceRight((result, { from, to, insert }) => result.slice(0, from) + insert + result.slice(to), text);
