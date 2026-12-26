// Marks in the reading view. Obsidian has already drawn the text, so each piece is looked up in the source lines
// of its section. Where that fails, the text is 출처 모름 unless everything around it has one origin.
import { describe, editedSentences, kindOf, MINE, UNKNOWN } from '../../authorship/core.js';
import { MARKUP, NAMES, reader } from '../../reading-marks.js';

const BLOCKS = 'p, li, h1, h2, h3, h4, h5, h6, td, th, pre, .callout-title-inner, dt, dd';
/** What the reading view does not show: link targets, addresses, comments, the language of a code block. */
const hidden = text => MARKUP.test(text.replace(/\[\[[^\]|\n]*\|/g, '').replace(/\]\([^)\n]*\)/g, '').replace(/%%[^%]*%%/g, '').replace(/\^[\w-]+\s*$/gm, '').replace(/^[\s>]*(?:`{3,}|~{3,})[^\n]*$/gm, ''));

/** `note` is `{ text, marks }`; lines `from`…`to` of the text are drawn in `el`. */
export function showOrigins(el, { text, marks }, lineFrom, lineTo) {
  const { origins } = marks, read = reader(marks), document = el.ownerDocument;
  let start = 0; for (let i = 0; i < lineFrom; i++) start = text.indexOf('\n', start) + 1;
  let end = start; for (let i = lineFrom; i <= lineTo && end >= 0; i++) end = text.indexOf('\n', end) + 1 || text.length + 1;
  end = Math.min(text.length, Math.max(start, end - 1));
  const visible = parts => parts.filter(([a, b]) => /\S/.test(text.slice(a, b))), kindsOf = parts => [...new Set(visible(parts).map(([, , mark]) => kindOf(mark)))].join('');
  const section = read(start, end), kinds = kindsOf(section); el.dataset.folioKinds = kinds;
  if (!kinds || kinds === MINE) return;
  const fallback = kinds.length === 1 ? visible(section)[0][2] : UNKNOWN;
  let cursor = start, lost = false;
  const locate = part => { const at = text.indexOf(part, cursor); return at >= 0 && at + part.length <= end && hidden(text.slice(cursor, at)) ? at : -1; };
  /** The alias of a link is what is shown, and somebody else may have written it. */
  const alias = part => { const open = text.indexOf('[[', cursor), close = text.indexOf(']]', open), bar = text.indexOf('|', open); if (open < 0 || close < 0 || close > end || !hidden(text.slice(cursor, open))) return -1; if (bar < 0 || bar > close) { const at = text.indexOf(part, open); return at >= 0 && at < close ? at : -1; } const at = text.indexOf(part, bar); return at >= 0 && at + part.length <= close ? at : -1; };
  const walker = document.createTreeWalker(el, 4 /* text */), nodes = []; while (walker.nextNode()) nodes.push(walker.currentNode);
  const found = new Map(); // block → parts
  for (const node of nodes) {
    if (!/\S/.test(node.data) || node.parentElement.closest('svg, .math, .callout-icon, .metadata-container, button')) continue;
    const link = node.parentElement.closest('a.internal-link'), code = node.parentElement.closest('pre'), pieces = []; let offset = 0;
    for (const line of node.data.split(/(\n)/)) {
      if (!line.trim()) { if (line) pieces.push([line, UNKNOWN]); offset += line.length; continue; }
      const part = line.trim(), lead = line.length - line.trimStart().length, tail = line.length - lead - part.length, at = lost ? -1 : link ? alias(part) : locate(part);
      if (lead) pieces.push([line.slice(0, lead), UNKNOWN]);
      if (at < 0) { lost = true; pieces.push([part, fallback]); } // From here on the position is a guess.
      else { for (const [a, b, mark] of read(at, at + part.length)) pieces.push([text.slice(a, b), mark]); cursor = at + part.length; if (link) cursor = Math.max(cursor, text.indexOf(']]', cursor) + 2); }
      if (tail) pieces.push([line.slice(-tail), UNKNOWN]);
    }
    const block = node.parentElement.closest(BLOCKS) ?? el, list = found.get(block) ?? []; if (!list.length) found.set(block, list);
    for (const [part, mark] of pieces) if (/\S/.test(part)) list.push([part, mark]);
    if (code) continue; // Coloured by Obsidian afterwards; the line at the left says enough.
    const holder = document.createDocumentFragment();
    for (const [part, mark] of pieces) {
      if (!/\S/.test(part)) { holder.append(part); continue; }
      const span = document.createElement('span'); span.className = 'folio-from-' + NAMES[kindOf(mark)]; if (kindOf(mark) !== MINE) span.title = describe(mark, origins); span.textContent = part; holder.append(span);
    }
    node.replaceWith(holder);
  }
  let before = null;
  for (const [block, parts] of found) {
    const all = new Set(parts.map(([, mark]) => kindOf(mark))), main = ['a', 'q', 'u', 'm'].find(kind => all.has(kind)), told = parts.map(([, mark]) => mark).filter(mark => 'aq'.includes(kindOf(mark))), first = told.find(mark => mark !== before);
    if (block !== el && !block.matches('td, th') && !block.querySelector('ul, ol')) block.dataset.folioKinds = [...all].join(''); // Can be left out as a whole.
    if (main !== MINE) block.classList.add('folio-line', 'folio-line-' + NAMES[main]); if (all.size > 1) block.classList.add('folio-mixed');
    // Code comes in many small pieces without the spaces between them, so it cannot be compared.
    const edited = all.has('a') && !block.matches('pre') && editedSentences(parts.map(([part]) => part).join(''), 0, { runs: parts.map(([part, mark]) => [part.length, mark]), origins }).length;
    const label = [first ? describe(first, origins) : '', edited ? 'AI 글을 고침' : ''].filter(Boolean).join(' · '); if (label) block.dataset.folioFrom = label;
    before = told.at(-1) ?? parts.at(-1)?.[1];
  }
}
const clear = el => { el.classList.remove('folio-line', ...Object.values(NAMES).map(name => 'folio-line-' + name)); el.removeAttribute('title'); delete el.dataset.folioFrom; };
/** A callout in live preview, as a whole: `from`…`to` of the text are drawn in `el`. */
export function showBlock(el, { text, marks }, from, to) {
  clear(el);
  const found = reader(marks)(from, to).filter(([a, b]) => /\S/.test(text.slice(a, b))).map(([, , mark]) => mark), kinds = [...new Set(found.map(kindOf))], main = ['a', 'q', 'u', 'm'].find(kind => kinds.includes(kind));
  el.dataset.folioKinds = kinds.join(''); if (!main || main === MINE) return;
  const labels = new Set(found.filter(mark => kindOf(mark) === main).map(mark => describe(mark, marks.origins)));
  el.classList.add('folio-line', 'folio-line-' + NAMES[main]); if (main !== UNKNOWN) el.dataset.folioFrom = labels.size === 1 ? [...labels][0] : describe(main, {});
}
/**
 * A cell of a table in live preview. Only its words are known, so it has a kind only if they have the same one
 * wherever they are in the note.
 */
export function showCell(el, { text, marks }) {
  clear(el);
  const words = el.textContent.trim(); if (!words) return;
  const kinds = new Set(), titles = new Set(), read = reader(marks);
  for (let at = text.indexOf(words), i = 0; at >= 0; at = text.indexOf(words, at + 1)) { if (++i > 50) { kinds.add('u').add('m'); break; } for (const [a, b, mark] of read(at, at + words.length)) if (/\S/.test(text.slice(a, b))) { kinds.add(kindOf(mark)); titles.add(describe(mark, marks.origins)); } }
  const kind = kinds.size === 1 ? [...kinds][0] : kinds.has('a') ? 'a' : UNKNOWN; if (kind === MINE) return;
  el.classList.add('folio-line', 'folio-line-' + NAMES[kind]); el.title = titles.size === 1 ? [...titles][0] : describe(kind, {});
}
/** Nothing is known about where this was drawn from, so it must not look like 내 글. */
export function showUnknown(el) { el.dataset.folioKinds = 'u'; el.classList.add('folio-line', 'folio-line-unknown'); }
