// Which links a note holds, where each leads, and how they follow when notes get another name or folder
// (docs/graph.md). Reads what Obsidian reads: `[[note]]`, `[text](folder/note.md)` and links in properties,
// but nothing in code, formulas, HTML or comments. Pure functions.
import { buildIndex, frontmatter, info, norm } from './notes.js';

/** `[[address|name]]` as a pattern with two groups. A single bracket may stand inside: `[[[a]]` leads to `[a`. */
export const WIKI_LINK = /\[\[((?:(?!\[\[|\]\])[^|\n\u2028\u2029])+)(?:\|((?:(?!\[\[|\]\])[^\n\u2028\u2029])*))?\]\]/.source;
const WIKI = new RegExp(WIKI_LINK, 'y');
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
      if (whole) { const by = at + value.index + 1; found.push({ ...link, address: value[1] === "'" ? link.address.replaceAll("''", "'") : link.address, quote: value[1], start: by + link.start, end: by + link.end, from: by + link.from, to: by + link.to }); }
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

/** Files that are not notes, by their paths, as an index like that of the notes. A file has its ending in the title. */
export function fileIndex(paths) {
  const titles = new Map();
  for (const path of paths) { const whole = path.normalize('NFC'), at = whole.lastIndexOf('/'), file = { file: true, title: whole.slice(at + 1), folder: at < 0 ? '' : whole.slice(0, at) }, key = norm(file.title), list = titles.get(key); if (list) list.push(file); else titles.set(key, [file]); }
  return { titles, aliases: new Map() };
}
const whole = note => (note.folder ? norm(note.folder) + '/' : '') + (note.file ? norm(note.title) : info(note).lowerTitle);
/**
 * The note at `path`, by Obsidian's rule: `/` and `./`, `../` below a folder say exactly where. Otherwise the path from the
 * top comes first, then paths that end like this in the folder of `from` and below, then anywhere; the shortest wins.
 * Of two that are equally long Obsidian takes the one it happened to read first; here it is the first by name, or none if `sure`.
 */
export function noteAt(index, path, from, sure = false) {
  let want = norm(path), exact = want.startsWith('/'), folder = from?.folder ? norm(from.folder) : ''; const lead = want.match(/^(?:\.\/)?(?:\.\.\/)*/)[0];
  if (exact) want = want.slice(1);
  else if (lead) { folder = folder.split('/').slice(0, Math.max(0, folder.split('/').length - lead.split('../').length + 1)).join('/'); want = (folder && folder + '/') + want.slice(lead.length); exact = Boolean(folder); }
  const here = folder && folder + '/', better = (a, b) => a[0].length - b[0].length || (a[0] < b[0] ? -1 : 1);
  for (const name of want.endsWith('.md') ? [want.slice(0, -3), want] : [want]) {
    const all = [...index.titles.get(name.slice(name.lastIndexOf('/') + 1)) ?? none, ...name.includes('/') && index.titles.get(name) || none].map(note => [whole(note), note]), top = all.filter(([at]) => at === name); if (top.length) return sure && top.length > 1 ? null : top[0][1]; if (exact) continue;
    const ends = all.filter(([at]) => at.endsWith(name)), near = ends.filter(([at]) => at.startsWith(here)), [first, second] = (near.length ? near : ends).sort(better); if (first) return sure && second?.[0].length === first[0].length ? null : first[1];
  }
  return null;
}

/** What to make for a path that leads nowhere yet, as in `[[target]]`. A name alone goes into the folder of `from`; `./`, `../` and `/` say where. */
function wanted(path, from) {
  const steps = path.startsWith('.') && from?.folder ? from.folder.split('/') : [];
  for (const step of path.replace(/\.md$/i, '').split('/')) if (step === '..') steps.pop(); else if (step && step !== '.') steps.push(step);
  return { title: steps.at(-1) ?? '', target: (steps.length === 1 && /^\.*\//.test(path) ? '/' : '') + steps.join('/') };
}
/**
 * Where a link leads: `{ note, path, heading, title, target, byAlias }`. `note` is null when there is none yet; `target` is
 * then what to make. `path` is the part before the heading. A wiki link may also use an alias, or a name with `#` in it.
 */
export function leadsTo(index, { how, address }, from, sure = false) {
  if (how === 'markdown') {
    const place = noteAddress(address); if (!place) return { note: null, path: '', heading: '', title: '', target: '', byAlias: false };
    const { path, heading } = place; return path ? { note: noteAt(index, path, from, sure), path, heading, byAlias: false, ...wanted(path, from) } : { note: from ?? null, path, heading, title: '', target: '#' + heading, byAlias: false };
  }
  const target = address.trim(), at = target.indexOf('#'), named = at >= 0 && noteAt(index, target, from, sure); if (named) return { note: named, path: target, heading: '', title: named.title, target, byAlias: false };
  const path = at < 0 ? target : target.slice(0, at).trim(), heading = at < 0 ? '' : target.slice(at + 1).split('#').at(-1).trim(); if (!path) return { note: from ?? null, path, heading, title: '', target, byAlias: false };
  const note = noteAt(index, path, from, sure), other = note ? null : index.aliases.get(norm(path).replace(/\.md$/, '')) ?? none, made = wanted(path, from);
  return { note: note ?? (other.length > 1 ? other.reduce((a, b) => whole(a).length < whole(b).length || whole(a).length === whole(b).length && whole(a) < whole(b) ? a : b) : other[0] ?? null), path, heading, title: made.title, target: /^\.\.?\//.test(path) ? made.target : target, byAlias: !note && other.length > 0 };
}
/** The same for the text between `[[` and `]]`. */
export const resolve = (index, target, from) => leadsTo(index, { how: 'wiki', address: target }, from);

/** The name a link uses, for a quick look whether it can concern a note at all. */
const told = link => link.text ??= norm(link.how === 'markdown' ? noteAddress(link.address).path : link.address);
/** Notes that link to `note`. Most links hold neither its name nor an alias, so they are not followed. */
export function backlinks(index, notes, note) {
  const names = [info(note).lowerTitle, ...info(note).aliases.map(norm)];
  return notes.filter(other => other !== note && linksOf(other).some(link => names.some(name => told(link).includes(name)) && leadsTo(index, link, other).note === note));
}

/** `folder/title` as seen from another folder, with `../` where needed. */
function relative(to, from) {
  const a = from ? from.split('/') : [], b = to.split('/'); let same = 0; while (same < a.length && same < b.length - 1 && norm(a[same]) === norm(b[same])) same++;
  return '../'.repeat(a.length - same) + b.slice(same).join('/');
}
/** Is this the path from the folder of the note, as other programs read it, too? */
const isBeside = (path, note, from) => norm(path).replace(/\.md$/, '').replace(/^\.\//, '') === norm(relative((note.folder ? note.folder + '/' : '') + note.title, from.folder));
/** Ways to write the path to `note` in a link of `from`: first in the style of the old path, then more exact ones. */
function ways(path, note, from, beside) {
  const full = (note.folder ? note.folder + '/' : '') + note.title.trim(), near = relative(full, from.folder), dotted = near.startsWith('../') ? near : './' + near, top = '/' + full, found = beside ? path.startsWith('./') ? [dotted] : [near, dotted] : [];
  if (/^\.\.?\//.test(path)) found.push(path.startsWith('./') ? dotted : near, dotted);
  else if (path.startsWith('/')) found.push(top);
  else if (!path.includes('/')) found.push(note.title.trim());
  else found.push(path.slice(0, path.lastIndexOf('/') + 1) + note.title.trim());
  return [...found, full, dotted, top];
}
const code = sign => '%' + sign.charCodeAt(0).toString(16).toUpperCase();
/**
 * The path as it stands in the address of a Markdown link. Letters are escaped only where the old address did so.
 * Obsidian does not read `& = + , ; @ $` as `%XX`, so they stay. `&copy;` would be another sign without the `\`.
 */
function escaped(path, raw, angle) {
  const letters = /%[89a-f][\da-f]/i.test(raw), signs = angle ? /[%<>\\]/g : letters ? /[^\w./~!*'&=+,;@$-]/gu : /[\s%<>()[\]\\|]/g;
  return path.replace(signs, sign => '()'.includes(sign) ? code(sign) : encodeURIComponent(sign)).replace(/&(?=\w+;)/g, '\\&');
}
/** Signs that also mean emphasis, code or a formula. `_` between two Latin letters does not. */
const PAIRS = [[/\*+/g, true], [/(?<![a-z\d])_+|_+(?![a-z\d])/gi, true], [/~~+/g, true], [/`+/g, true], [/==+/g, false], [/\$+/g, false], [/%%+/g, false]];
/**
 * `text` for the place of a link where such a pair may be open: `*글 [[a*b]]` is no link for Obsidian. In a Markdown
 * address the sign can be escaped. Null if not. What the old address had already is not our doing.
 */
function unpaired(text, raw, content, links, link, begin) {
  const risky = PAIRS.filter(([sign]) => text.search(sign) >= 0 && raw.search(sign) < 0); if (!risky.length || link.quote) return text;
  let before = '', at = begin; for (const gap of content.slice(begin, link.from).matchAll(/\n[ \t]*(?=\n)/g)) at = begin + gap.index + gap[0].length;
  for (const other of links) if (other.from >= at && other.to <= link.from) { before += content.slice(at, other.from) + ' '; at = other.to; }
  before = (before + content.slice(at, link.from)).replace(/^[ \t>]*\*[ \t]/gm, '');
  for (const [sign, can] of risky) if ((before.match(sign)?.length ?? 0) % 2) { if (!can || link.how !== 'markdown') return null; text = text.replace(sign, all => [...all].map(code).join('')); }
  return text;
}
/** Is this place in a table? Then `|` in a link needs a `\`. */
function inTable(content, at) {
  if (content.slice(content.lastIndexOf('\n', at - 1) + 1, at).includes('|')) return true;
  const start = content.lastIndexOf('\n\n', at) + 1, end = content.indexOf('\n\n', at);
  return content.slice(start, end < 0 ? undefined : end).split('\n').some(line => /[|:]/.test(line) && /^[ \t>]*\|?[ \t]*:?-+:?[ \t]*(?:\|[ \t]*:?-+:?[ \t]*)*\|?[ \t]*$/.test(line));
}
/** The end of the path to `note` that says enough: `노트`, `속/노트`. For a folder above that cannot stand in a link. */
const tails = note => { const parts = [...(note.folder ? note.folder.split('/') : []), note.title.trim()]; return parts.map((_part, i) => parts.slice(-1 - i).join('/')); };
/**
 * The text for the path of one link so that it leads to `goal`, or null when there is no way to write it: for Obsidian
 * the path ends at a `#`, however it is written. `clear`: no other note may be as good for the address, as before.
 */
function rewritten(link, raw, hit, goal, from, after, beside, clear, fits) {
  const markdown = link.how === 'markdown', angle = raw.startsWith('<'), ending = goal.file ? '' : /\.md$/i.test(hit.path) ? '.md' : '', list = hit.byAlias ? ways(goal.title, goal, from) : ways(hit.path, goal, from, beside);
  for (const sure of clear ? [true] : [true, false]) for (const end of ending || goal.file ? [ending] : ['', '.md']) for (const way of sure ? [...list, ...tails(goal)] : list) {
    const path = way + end; if (path.includes('#') || !markdown && /\[\[|\]\]|\]$|[|\n]/.test(path)) continue;
    const plain = markdown ? escaped(path, raw, angle) : path, text = link.quote === '"' && /["\\]/.test(plain) || link.quote && markdown && /\\/.test(plain) ? null : fits(plain); if (text === null) continue;
    const next = leadsTo(after, { how: link.how, address: markdown ? text.replaceAll('\\&', '&') : text + (hit.heading ? '#' + hit.heading : '') }, from, sure); if (next.note === goal && !next.byAlias && (markdown || next.heading === hit.heading)) return link.quote === "'" ? text.replaceAll("'", "''") : text;
  }
  return null;
}
/** Has this note a link that leads to no note, so that it may lead to another file? */
export const pointsToFiles = (index, note) => linksOf(note).some(link => { const hit = leadsTo(index, link, note); return hit.path && (!hit.note || isFile(hit.path)); });
/**
 * New contents for notes, so that each link still leads where it led: `{ changed: [{ note, content, changes }], left }`. `left` has the
 * note of each link that no longer does because there is no way to write it. `goal` in a change is the note or file it leads to. `notes` have their old names and folders; `moved` maps a
 * note to `{ title, folder }`. Only the path in a link changes: style, heading and shown name stay.
 * `files` is an index of other files, for the links in a note that moves. `read(index, link, note)` finds the notes by another rule than `leadsTo`.
 */
export function retarget(notes, moved, { files = null, read = null } = {}) {
  const before = buildIndex(notes), now = new Map([...moved].map(([note, place]) => [note, { ...note, title: place.title ?? note.title, folder: place.folder ?? note.folder }])), after = buildIndex(notes.map(note => now.get(note) ?? note)), changed = [], left = [];
  const names = read || moved.size > 20 ? null : [...new Set([...now].flatMap(pair => pair.map(note => norm(note.title))))];
  for (const item of notes) {
    const from = now.get(item) ?? item, away = from.folder !== item.folder, { content } = item, links = linksOf(item), changes = [];
    for (const link of links) {
      if (names && !away && !names.some(name => told(link).includes(name))) continue;
      let hit = (read ?? leadsTo)(before, link, item), then = after; const file = away && files && leadsTo(files, link, item); if (file?.note && file.path && (!hit.note || isFile(file.path))) { hit = file; then = files; }
      if (!hit.note || !hit.path) continue;
      const goal = now.get(hit.note) ?? hit.note, clear = Boolean(read) || leadsTo(then === files ? files : before, link, item, true).note === hit.note, next = leadsTo(then, link, from, clear), beside = link.how === 'markdown' && isBeside(hit.path, hit.note, item), leads = next.note === goal && next.heading === hit.heading;
      if (leads && (!beside || isBeside(hit.path, goal, from)) && (hit.byAlias || goal.title === hit.note.title)) continue;
      const raw = content.slice(link.start, link.end), markdown = link.how === 'markdown', angle = raw.startsWith('<'), start = link.start + (markdown ? Number(angle) : raw.length - raw.trimStart().length), cross = markdown ? raw.indexOf('#') : -1, quoted = text => link.quote === "'" ? text.replaceAll("'", "''") : text;
      const end = !markdown ? start + quoted(hit.path).length : cross >= 0 ? link.start + cross : link.end - Number(angle);
      const text = rewritten(link, raw, hit, goal, from, then, beside, clear, text => unpaired(text, raw, content, links, link, info(item).front.length)); if (text === null) { if (!leads) left.push(item); continue; }
      const shown = hit.byAlias && content[link.end] === ']' ? (!link.quote && inTable(content, link.from) ? '\\|' : '|') + quoted(hit.path) : '';
      changes.push({ from: start, to: end, insert: text, goal: hit.note }); if (shown) changes.push({ from: link.end, to: link.end, insert: shown, like: { from: start, to: end } });
    }
    if (changes.length) changed.push({ note: item, changes, content: applied(content, changes) });
  }
  return { changed, left };
}
export const applied = (content, changes) => changes.reduceRight((all, { from, to, insert }) => all.slice(0, from) + insert + all.slice(to), content);

// Changes to addresses that are not in the file yet: `{ from, to, was, goal, insert }`, by their place in the text of the note, where `insert` stands now.
/** `links` after more `changes` to addresses in `content`. A shown name that was added belongs to its address. */
export function pending(links, content, changes) {
  const all = links.map(link => ({ a: link.from, b: link.to, was: link.was, goal: link.goal }));
  for (const { from, to, like, goal } of changes) {
    const known = all.find(({ a, b }) => like ? a <= like.from && b >= like.to : a === from && b === to || a < to && from < b);
    if (!known) all.push({ a: from, b: to, was: content.slice(from, to), goal });
    else { const a = Math.min(known.a, from), b = Math.max(known.b, to); Object.assign(known, { was: content.slice(a, known.a) + known.was + content.slice(known.b, b), a, b, goal: goal ?? known.goal }); }
  }
  const next = applied(content, changes), grown = part => changes.filter(part).reduce((sum, { from, to, insert }) => sum + insert.length - (to - from), 0);
  return all.map(({ a, b, was, goal }) => { const inside = ({ from, to }) => from >= a && to <= b, before = grown(change => change.from < a), from = a + before, to = b + before + grown(inside); return { from, to, was, goal, insert: next.slice(from, to) }; }).sort((x, y) => x.from - y.from);
}
/** `links` after somebody wrote elsewhere in the text. An address that was written over is no longer ours. */
export const carried = (links, changes) => links.flatMap(link => {
  let by = 0; for (const { from, to, insert } of changes) if (to < link.from) by += insert.length - (to - from); else if (from <= link.to) return [];
  return [{ ...link, from: link.from + by, to: link.to + by }];
});
/** Is each of the `links` still an address in the `text`, and the one that was written there? With any other places `undone` would cut out what somebody wrote. */
export function fits(text, links) {
  const found = linksOf({ content: text, folder: '', title: '' }); let at = 0;
  return links.every(({ from, to, was, goal, insert } = {}) => { const ok = Number.isInteger(from) && from >= at && to > from && text.slice(from, to) === insert && typeof was === 'string' && typeof goal?.path === 'string' && found.some(({ start, end }) => start <= from && from <= end); at = to; return ok; });
}
/** The text with the old addresses, and the changes that lead from there to `text`. */
export function undone(text, links) {
  let plain = '', at = 0; const changes = links.map(({ from, to, was, goal }) => { plain += text.slice(at, from); at = to; const start = plain.length; plain += was; return { from: start, to: plain.length, insert: text.slice(from, to), was, goal }; });
  return { plain: plain + text.slice(at), changes };
}
/**
 * Those of the `changes` to `text` that make a wrong link right as the notes are now. `find(goal)` is the note a link led to, or null
 * when that is not certain. `same(note, goal)`: could this be that note under another name?
 */
export function stillRight(index, from, text, changes, find, same) {
  const next = applied(text, changes), on = (content, place) => { const item = { ...from, content }, link = linksOf(item).find(({ start, end }) => start <= place && place <= end); return link && [link, item]; }; let by = 0;
  return changes.flatMap(change => {
    const place = change.from + by; by += change.insert.length - (change.to - change.from); const goal = find(change.goal), old = goal && on(text, change.from), now = goal && on(next, place); if (!old || !now) return [];
    const there = leadsTo(index, old[0], from).note; return !(there && same(there, change.goal)) && leadsTo(index, now[0], from, true).note === goal ? [{ ...change, goal }] : [];
  });
}
/** The same for one note that has already been renamed or moved. `old` is `{ title, folder }` from before. */
export function followNote(notes, note, old, options) {
  const before = { ...note, ...old }, back = item => item === before ? note : item, { changed, left } = retarget(notes.map(item => item === note ? before : item), new Map([[before, { title: note.title, folder: note.folder }]]), options);
  return { changed: changed.map(change => ({ ...change, note: back(change.note) })), left: left.map(back) };
}
