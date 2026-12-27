// Which links a note holds and where each leads (docs/graph.md). Reads what Obsidian reads: `[[note]]`,
// `[text](folder/note.md)` and links in properties, but nothing in code, formulas, HTML or comments.
// Pure functions. Renaming does not use this list; it has its own in notes.js.
import { frontmatter, info, norm, resolve } from './notes.js';

const WIKI = /\[\[([^\[\]|\n\u2028\u2029]+)(\|[^\[\]\n\u2028\u2029]*)?\]\]/y;
/** Same length, with one kind of line end. Nothing else ends a line: U+2028, a form feed or NUL is a sign like any other, so below `.` needs the flag `s` and `\s` is not used for the shape of a line. */
const flat = text => text.replace(/\r\n/g, ' \n').replaceAll('\r', '\n');
const FILE = /\.(?:png|jpe?g|jfif|gif|svg|webp|bmp|avif|hei[cf]|tiff?|ico|psd|pdf|mp[34]|m4[av]|wav|webm|og[agv]|3gp|flac|mov|mkv|avi|opus|aac|docx?|xlsx?|pptx?|hwpx?|od[tsp]|rtf|txt|[ct]sv|json|xml|ya?ml|html?|css|zip|7z|rar|tar|gz|dmg|epub|canvas|excalidraw|base)$/i;
/** Does the name say that this is a picture or another file, not a note? `Node.js` and `v1.2` are names of notes. */
export const isFile = name => FILE.test(name.trim());

/**
 * The address of a Markdown link as a place among the notes, `folder/note#heading` without escapes.
 * Null when it leads elsewhere: another scheme, another computer, or escapes that mean nothing.
 */
export function noteAddress(address) {
  if (!address || /^(?:[a-z][a-z\d+.-]*:|\/\/|www\.|\[\[)/i.test(address) || /[\n<>]/.test(address)) return null;
  const at = address.indexOf('#');
  try { const [path, heading] = (at < 0 ? [address, ''] : [address.slice(0, at), address.slice(at + 1)]).map(decodeURIComponent); return /[\0-\x1f]/.test(path + heading) ? null : { path: path.trim(), heading: heading.split('#').at(-1).trim() }; } catch { return null; }
}

/** The address behind `](`: `{ address, start, end, close }`, or null. `start` and `end` are the place of what stands in the text. */
function addressAt(text, from, to) {
  to = Math.min(to, from + 4000); const space = i => { let lines = 0; while (i < to && /\s/.test(text[i])) if (text[i++] === '\n' && ++lines > 1) return -1; return i; };
  let i = space(from); if (i < 0) return null; const start = i; let end;
  if (text[i] === '<') { while (++i < to && text[i] !== '>') { if (text[i] === '\n' || text[i] === '<') return null; if (text[i] === '\\') i++; } if (i >= to) return null; end = ++i; }
  else { for (let depth = 0; i < to && !/\s/.test(text[i]); i++) { if (text[i] === '\\') i++; else if (text[i] === '(') { if (++depth > 32) return null; } else if (text[i] === ')' && !depth--) break; } end = i; }
  const next = space(i); if (next < 0) return null; i = next;
  if (i > end && '"\'('.includes(text[i])) { const last = text[i] === '(' ? ')' : text[i]; while (++i < to && text[i] !== last) if (text[i] === '\\') i++; i = space(i + 1); if (i < 0) return null; }
  if (text[i] !== ')' || i >= to || end === start) return null;
  const raw = text[start] === '<' ? text.slice(start + 1, end - 1) : text.slice(start, end);
  return { address: raw.replace(/\\([!-/:-@[-`{-~])/g, '$1'), start, end, close: i + 1 };
}

/** The parts of a note in which links count, as `[start, end]`: paragraphs, headings, list items. No code blocks, no HTML blocks. */
function parts(text, begin) {
  const found = []; let open = -1, fence = null, html = '', item = 0, before = true; // `before`: is a block over, so that four spaces mean code?
  const close = at => { if (open >= 0) found.push([open, at]); open = -1; };
  for (let at = begin, next; at < text.length; at = next) {
    next = text.indexOf('\n', at) + 1 || text.length; const line = text.slice(at, next).replace(/\n$/, ''), quote = line.match(/^(?: {0,3}> ?)*/)[0], rest = line.slice(quote.length), spaces = rest.match(/^[ \t]*/)[0].replaceAll('\t', '    ').length, empty = !/[^ \t]/.test(rest);
    if (fence) {
      if (fence.quote && !quote || !empty && spaces < fence.item) fence = null;
      else { const mark = rest.match(/^[ \t]*(`{3,}|~{3,})[ \t]*$/); if (mark && mark[1][0] === fence.mark[0] && mark[1].length >= fence.mark.length) fence = null; before = true; continue; }
    }
    if (html) { if (html === '\n' ? empty : line.includes(html)) html = ''; before = true; continue; }
    if (empty) { close(at); before = true; continue; }
    if (before && spaces < item) item = 0;
    if (before && spaces >= item + 4) continue;
    const mark = rest.match(/^[ \t]*((?:(?:[-*+]|\d{1,9}[.)])[ \t]+)*)(.*)$/s), body = mark[2], start = body.match(/^(`{3,}(?=[^`]*$)|~{3,})/);
    if (mark[1]) { close(at); item = spaces + mark[1].length; }
    else if (spaces < item && /^(?:[`~<]|#{1,6}(?:[ \t]|$))/.test(body)) item = 0; // These end a list, other lines may go on with it.
    if (start) { close(at); fence = { mark: start[1], quote, item: mark[1] ? item : Math.min(item, spaces) }; continue; }
    if (body.startsWith('<!--')) { close(at); if (!body.includes('-->')) html = '-->'; before = true; continue; }
    if (/^<\/?(?:address|article|aside|blockquote|body|center|details|dialog|div|dl|dt|dd|fieldset|figure|figcaption|footer|form|h[1-6]|header|hr|html|iframe|li|main|nav|ol|p|section|summary|table|tbody|td|tfoot|th|thead|tr|ul|script|style|pre|textarea)(?=[ \t/>]|$)/i.test(body) || open < 0 && /^<\/?[a-z][^<>]*>[ \t]*$/i.test(body)) { close(at); html = '\n'; continue; }
    if (/^#{1,6}(?:[ \t]|$)/.test(body)) { close(at); found.push([at, next]); before = true; continue; }
    if (open < 0) open = at; before = false;
  }
  close(text.length); return found;
}

/** `{ how: 'wiki' | 'markdown', address, start, end, from, to, embed }` for each link in `text` after `begin`. The address stands between `start` and `end`, the whole link between `from` and `to`. */
function linksIn(text, begin) {
  const found = [], SIGN = /\\|`+|<!--|\$\$?|\[|\]/g; let past = begin;
  for (const [start, end] of parts(text, begin)) {
    if (end <= past) continue; const opened = []; let at = Math.max(start, past), sign;
    const jump = (mark, from, limit = end) => { const to = text.indexOf(mark, from); return to >= 0 && to + mark.length <= limit ? to + mark.length : -1; };
    for (SIGN.lastIndex = at; (sign = SIGN.exec(text)) && sign.index < end; SIGN.lastIndex = at) {
      const mark = sign[0], here = sign.index; at = here + mark.length;
      if (mark === '\\') at++;
      else if (mark[0] === '`') { let to = at; while ((to = text.indexOf(mark, to)) >= 0 && to < end) { let last = to; while (text[last] === '`') last++; if (last - to === mark.length) { at = last; break; } to = last; } }
      else if (mark === '<!--') { const to = jump('-->', at); if (to > 0) at = to; }
      else if (mark === '$$') { const to = jump('$$', at, text.length); at = past = to < 0 ? text.length : to; if (past >= end) break; }
      else if (mark === '$') { if (/[^\s$]/.test(text[at] ?? ' ')) for (let to = at; (to = text.indexOf('$', to)) >= 0 && to < Math.min(end, at + 2000); to++) if (/\S/.test(text[to - 1]) && text[to - 1] !== '\\' && !/\d/.test(text[to + 1] ?? '')) { at = to + 1; break; } }
      else if (mark === '[') {
        WIKI.lastIndex = here; const wiki = WIKI.exec(text);
        if (wiki && here + wiki[0].length <= end) { const address = wiki[1].replace(/\\$/, ''); at = here + wiki[0].length; if (address.trim()) found.push({ how: 'wiki', address, start: here + 2, end: here + 2 + address.length, from: here, to: at, embed: text[here - 1] === '!' }); }
        else opened.push(here);
      } else if (opened.length) {
        const from = opened.pop(), embed = text[from - 1] === '!', link = text[at] === '(' ? addressAt(text, at + 1, end) : null; if (!link || !embed && from < 0) continue;
        if (noteAddress(link.address)) found.push({ how: 'markdown', address: link.address, start: link.start, end: link.end, from, to: link.close, embed });
        if (/^\[\[/.test(link.address)) continue;
        at = link.close; if (!embed) opened.fill(-1); // A link cannot lie in a link.
      }
    }
    past = Math.max(past, at > end ? at : 0);
  }
  return found;
}

/** Links in properties: a value in quotes that is nothing but a link. */
function linksInProperties(head) {
  const found = []; let at = 0;
  for (const line of head.split('\n')) {
    if (!/^[ \t]*#/.test(line)) for (const value of line.matchAll(/(?<=(?:^[ \t]*|:[ \t]+|-[ \t]+|\[[ \t]*|,[ \t]*))(["'])(\[.*?[\])])\1(?=[ \t]*(?:[,\]]|$|#))/gs)) {
      const links = linksIn(value[2], 0), link = links.length === 1 && links[0], whole = link && (link.how === 'wiki' ? link.start === 2 && value[2].indexOf(']]') === value[2].length - 2 : value[2].endsWith(')'));
      if (whole) { const by = at + value.index + 1; found.push({ ...link, start: by + link.start, end: by + link.end, from: by + link.from, to: by + link.to }); }
    }
    at += line.length + 1;
  }
  return found;
}

const cache = new WeakMap(), none = [];
/** All links of a note, those in its properties first. Read again only when the text changed. */
export function linksOf(note) {
  const { content } = note, known = cache.get(note); if (known?.content === content) return known.links;
  let links = none;
  if (content.includes('[[') || content.includes('](')) try { const text = flat(content), { length } = frontmatter(text); links = [...linksInProperties(text.slice(0, length)), ...linksIn(text, length)]; } catch (error) {
    links = none; console.error('링크를 읽지 못한 노트', note.path, error.name); // One odd note must not take the graph or the backlinks of all others away. Its text stays out of the log.
  }
  cache.set(note, { content, links }); return links;
}

const whole = note => (note.folder ? norm(note.folder) + '/' : '') + info(note).lowerTitle;
/**
 * The note at `path`, by Obsidian's rule: `/` and `./`, `../` below a folder say exactly where. Otherwise the path from the
 * top comes first, then paths that end like this in the folder of `from` and below, then anywhere; the shortest wins.
 */
export function noteAt(index, path, from) {
  let want = norm(path), exact = want.startsWith('/'), folder = from?.folder ? norm(from.folder) : ''; const lead = want.match(/^(?:\.\/)?(?:\.\.\/)*/)[0];
  if (exact) want = want.slice(1);
  else if (lead) { folder = folder.split('/').slice(0, Math.max(0, folder.split('/').length - lead.split('../').length + 1)).join('/'); want = (folder && folder + '/') + want.slice(lead.length); exact = Boolean(folder); }
  const here = folder && folder + '/', better = (a, b) => a[0].length - b[0].length || (a[0] < b[0] ? -1 : 1);
  for (const name of want.endsWith('.md') ? [want.slice(0, -3), want] : [want]) {
    const all = (index.titles.get(name.slice(name.lastIndexOf('/') + 1)) ?? none).map(note => [whole(note), note]), top = all.find(([at]) => at === name); if (top) return top[1]; if (exact) continue;
    const ends = all.filter(([at]) => at.endsWith(name)), near = ends.filter(([at]) => at.startsWith(here)), [first] = (near.length ? near : ends).sort(better); if (first) return first[1];
  }
  return null;
}

/** What to make for a path that leads nowhere yet, as in `[[target]]`. A name alone goes into the folder of `from`; `./`, `../` and `/` say where. */
function wanted(path, from) {
  const steps = path.startsWith('.') && from?.folder ? from.folder.split('/') : [];
  for (const step of path.replace(/\.md$/i, '').split('/')) if (step === '..') steps.pop(); else if (step && step !== '.') steps.push(step);
  return { title: steps.at(-1) ?? '', target: (steps.length === 1 && /^\.*\//.test(path) ? '/' : '') + steps.join('/') };
}
/** Where a link leads: `{ note, heading, title, target }`. `note` is null when there is none yet; `target` is then what to make. */
export function leadsTo(index, { how, address }, from) {
  if (how === 'markdown') {
    const place = noteAddress(address); if (!place) return { note: null, heading: '', title: '', target: '' };
    const { path, heading } = place; return path ? { note: noteAt(index, path, from), heading, ...wanted(path, from) } : { note: from ?? null, heading, title: '', target: '#' + heading };
  }
  const target = address.trim(), hit = resolve(index, target, from), path = target.split('#')[0].trim(); if (hit.note || !/\/|\.md$/i.test(path)) return { ...hit, target };
  return { ...hit, note: noteAt(index, path, from), target, ...(/^\.\.?\//.test(path) && wanted(path, from)) };
}
/** Notes that link to `note`. Most links hold neither its name nor an alias, so they are not followed. */
export function backlinks(index, notes, note) {
  const names = [info(note).lowerTitle, ...info(note).aliases.map(norm)];
  const told = link => link.text ??= norm(link.how === 'markdown' ? noteAddress(link.address).path : link.address);
  return notes.filter(other => other !== note && linksOf(other).some(link => names.some(name => told(link).includes(name)) && leadsTo(index, link, other).note === note));
}
