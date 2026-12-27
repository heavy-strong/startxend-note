import MarkdownIt from 'markdown-it';
import { UNKNOWN } from './authorship/core.js';
import { isFile, noteAddress, WIKI_LINK } from './links.js';
import { frontmatter } from './notes.js';
import { readingMarks, withMarks } from './reading-marks.js';

const md = new MarkdownIt({ html: false, linkify: true, breaks: true });
export const escapeHTML = md.utils.escapeHtml;
const esc = value => escapeHTML(String(value)).replaceAll("'", '&#39;');
// Only these schemes may become links; everything else stays plain text.
md.validateLink = url => /^(https?:|mailto:)/i.test(url.trim());
md.linkify.set({ fuzzyLink: false, fuzzyEmail: false });

const WIKI = new RegExp('(!?)' + WIKI_LINK, 'y');
md.inline.ruler.before('link', 'wiki', (state, silent) => {
  WIKI.lastIndex = state.pos;
  const match = WIKI.exec(state.src);
  if (!match || match.index + match[0].length > state.posMax) return false;
  if (!silent) state.push('wiki', '', 0).meta = { embed: Boolean(match[1]), target: match[2].replace(/\\$/, '').trim(), label: match[3]?.trim() };
  state.pos += match[0].length;
  return true;
});
// `[text](folder/note.md)` opens the note. Other addresses go on to the usual rule and its list of schemes.
md.inline.ruler.before('link', 'note_link', (state, silent) => {
  const { src, pos, posMax } = state, embed = src[pos] === '!', open = pos + Number(embed); if (src[open] !== '[') return false;
  const labelEnd = md.helpers.parseLinkLabel(state, open, !embed); if (labelEnd < 0 || src[labelEnd + 1] !== '(') return false;
  const skip = at => { while (at < posMax && /[ \n]/.test(src[at])) at++; return at; };
  const link = md.helpers.parseLinkDestination(src, skip(labelEnd + 2), posMax), place = link.ok && noteAddress(link.str); if (!place || isFile(place.path)) return false;
  let end = skip(link.pos); if (end > link.pos) { const title = md.helpers.parseLinkTitle(src, end, posMax); if (title.ok) end = skip(title.pos); }
  if (end >= posMax || src[end] !== ')') return false;
  if (!silent) {
    state.pos = open + 1; state.posMax = labelEnd; state.push('link_open', 'button', 1).meta = { address: link.str }; state.linkLevel++;
    if (state.pos < labelEnd) state.md.inline.tokenize(state); else state.push('text', '', 0).content = place.path || '#' + place.heading;
    state.linkLevel--; state.push('link_close', 'button', -1).meta = { length: end + 1 - labelEnd }; state.posMax = posMax;
  }
  state.pos = end + 1; return true;
});
const TAG = /#([\p{L}\p{N}_/-]*[\p{L}_/-][\p{L}\p{N}_/-]*)/uy;
md.inline.ruler.before('link', 'tag', (state, silent) => {
  if (state.src[state.pos] !== '#' || state.linkLevel || (state.pos && !/[\s(]/.test(state.src[state.pos - 1]))) return false;
  TAG.lastIndex = state.pos;
  const match = TAG.exec(state.src);
  if (!match) return false;
  if (!silent) state.push('tag', '', 0).content = match[1];
  state.pos += match[0].length;
  return true;
});
md.inline.ruler.before('link', 'mark', (state, silent) => {
  if (!state.src.startsWith('==', state.pos)) return false;
  const end = state.src.indexOf('==', state.pos + 2);
  if (end <= state.pos + 2 || end + 2 > state.posMax) return false;
  if (!silent) {
    const { posMax } = state;
    state.push('mark_open', 'mark', 1);
    state.pos += 2; state.posMax = end;
    state.md.inline.tokenize(state);
    state.push('mark_close', 'mark', -1);
    state.posMax = posMax;
  }
  state.pos = end + 2;
  return true;
});
md.core.ruler.after('block', 'callout', state => {
  const { tokens } = state;
  for (let i = tokens.length - 3; i >= 0; i--) {
    if (tokens[i].type !== 'blockquote_open' || tokens[i + 1].type !== 'paragraph_open') continue;
    const inline = tokens[i + 2];
    const match = inline.content.match(/^\[!([\w-]+)\][+-]?[ \t]*(.*)(?:\n|$)/);
    if (!match) continue;
    tokens[i].attrSet('class', 'callout');
    tokens[i].attrSet('data-callout', match[1].toLowerCase());
    const open = new state.Token('callout_open', 'div', 1); open.attrSet('class', 'callout-title'); open.block = true;
    const title = new state.Token('inline', '', 0); title.content = match[2] || match[1][0].toUpperCase() + match[1].slice(1); title.children = [];
    const close = new state.Token('callout_close', 'div', -1); close.block = true;
    inline.content = inline.content.slice(match[0].length);
    tokens.splice(i + 1, inline.content ? 0 : 3, open, title, close);
  }
});
md.core.ruler.after('inline', 'task', state => {
  const { tokens, env } = state;
  for (let i = 2; i < tokens.length; i++) {
    const item = tokens[i - 2], text = tokens[i].children?.[0];
    if (tokens[i].type !== 'inline' || item.type !== 'list_item_open' || text?.type !== 'text') continue;
    const match = text.content.match(/^\[([ xX])\](?:\s+|$)/);
    if (!match) continue;
    text.content = text.content.slice(match[0].length);
    const done = match[1] !== ' ';
    item.attrSet('class', done ? 'task done' : 'task');
    const box = new state.Token('html_inline', '', 0);
    box.content = `<input type="checkbox" ${env.embedded ? 'disabled' : `data-task="${item.map[0] + env.offset}"`} ${done ? 'checked' : ''}> `;
    tokens[i].children.unshift(box);
  }
});
md.core.ruler.push('reading_marks', readingMarks);
const { rules } = md.renderer;
rules.text = (tokens, i, _options, env) => withMarks(esc(tokens[i].content), tokens[i], env, esc);
rules.code_inline = (tokens, i, _options, env, self) => withMarks(`<code${self.renderAttrs(tokens[i])}>${esc(tokens[i].content)}</code>`, tokens[i], env, esc);
rules.fence = rules.code_block = (tokens, i, _options, env, self) => `<pre${self.renderAttrs(tokens[i])}><code>${withMarks(esc(tokens[i].content), tokens[i], env, esc)}</code></pre>\n`;
rules.heading_open = (tokens, i, options, env, self) => { if (!env.embedded) tokens[i].attrSet('id', `heading-${tokens[i].map[0] + env.offset}`); return self.renderToken(tokens, i, options); };
/** What a click on a link to a note needs: the address, and the note it stands in when that is an embedded one. */
const toNote = (address, how, env) => `data-link="${esc(address)}"${how ? ` data-how="${how}"` : ''}${env.from ? ` data-from="${esc(env.from.id)}"` : ''}`;
rules.link_open = (tokens, i, options, env, self) => { const address = tokens[i].meta?.address; if (address !== undefined) return `<button class="wiki-link${env.lookup && !env.lookup(address, { how: 'markdown', from: env.from }) ? ' unresolved' : ''}" ${toNote(address, 'markdown', env)}>`; tokens[i].attrSet('target', '_blank'); tokens[i].attrSet('rel', 'noopener noreferrer'); return self.renderToken(tokens, i, options); };
// Loading remote images would tell a server when a note is read, so show a link instead.
rules.image = (tokens, i) => `<a href="${esc(tokens[i].attrGet('src'))}" target="_blank" rel="noopener noreferrer">▧ ${esc(tokens[i].content || '이미지')}</a>`;
rules.table_open = (tokens, i, _options, _env, self) => `<div class="table-wrap"${self.renderAttrs(tokens[i])}><table>`;
rules.table_close = () => '</table></div>';
rules.tag = (tokens, i, _options, env) => withMarks(`<button class="tag-link" data-tag="${esc(tokens[i].content)}">#${esc(tokens[i].content)}</button>`, tokens[i], env, esc);
rules.wiki = (tokens, i, _options, env) => {
  const { embed, target, label } = tokens[i].meta;
  if (embed && /\.(png|jpe?g|gif|svg|webp|bmp|avif|pdf|mp[34]|m4a|wav|webm|mov|canvas|excalidraw)$/i.test(target)) return `<span class="missing-file">▧ ${esc(target)} · 첨부파일은 아직 표시하지 않습니다</span>`;
  const known = env.lookup?.(target, { from: env.from });
  // Each note once per branch and a limit in total: notes can include themselves or each other hundreds of times.
  if (embed && known && env.depth < 2 && !env.chain.includes(known.content) && env.embeds.count++ < 200) return `<div class="embed"><button class="wiki-link" ${toNote(target, '', env)}>${esc(label || target)}</button>${render(known.content, { ...env, marks: env.marks && (known.marks ?? { runs: [[known.content.length || 1, UNKNOWN]], origins: {} }), depth: env.depth + 1, embedded: true, from: known.note, chain: [...env.chain, known.content] })}</div>`;
  return withMarks(`<button class="wiki-link${env.lookup && !known ? ' unresolved' : ''}" ${toNote(target, '', env)}>${esc(label || target.replace(/^#/, '').replaceAll('#', ' › '))}</button>`, tokens[i], env, esc);
};

function render(source, env) {
  const front = frontmatter(source);
  const body = source.slice(front.length);
  const value = item => md.renderInline(String(item), { ...env, offset: 0, marks: null });
  const props = front.props.length && !env.embedded ? `<table class="properties"><tbody>${front.props.map(([key, item]) => `<tr><th>${esc(key)}</th><td>${[].concat(item).map(part => /^(tags?)$/i.test(key) && part ? `<button class="tag-link" data-tag="${esc(part.replace(/^#/, ''))}">#${esc(part.replace(/^#/, ''))}</button>` : value(part)).join(Array.isArray(item) ? ' ' : '')}</td></tr>`).join('')}</tbody></table>` : '';
  return props + md.render(body, { ...env, offset: front.lines, source, start: front.length });
}
/** `lookup(target, { how, from })` returns `{ note, content, marks }` for an existing note, otherwise null. With `marks` the origin of the text is shown. Without `embeds` other notes are only links. */
export const markdown = (source, { lookup, marks = null, embeds = true } = {}) => render(source, { lookup, marks, depth: embeds ? 0 : 2, embedded: false, chain: [source], embeds: { count: 0 } });
