// Shows in the rendered note who wrote what. The renderer knows line numbers, not characters, so the
// text of each block is looked up in its source lines. Where that fails, the text is 출처 모름.
import { describe, describeText, editedSentences, kindOf, MINE, originOf, textOf, UNKNOWN } from './authorship/core.js';

export const NAMES = { m: 'me', a: 'ai', q: 'quote', u: 'unknown' };
export const MARKUP = /^(?:[\s>*_~`=[\]()#+\-.:|\\!<]|\d+[.)]|\[[ xX]\]|\[![\w-]+\][+-]?)*$/; // What may lie between two pieces of visible text
const URL_PART = /^\]\([^)\n]*\)/;

/** Quick access to parts of the runs; a long note has thousands of blocks. */
export function reader({ runs }) {
  const starts = []; let end = 0;
  for (const [length] of runs) { starts.push(end); end += length; }
  return (from, to) => {
    const found = []; let low = 0, high = starts.length - 1;
    while (low < high) { const middle = (low + high + 1) >> 1; if (starts[middle] <= from) low = middle; else high = middle - 1; }
    for (let i = low; i < starts.length && starts[i] < to; i++) { const a = Math.max(from, starts[i]), b = Math.min(to, starts[i] + runs[i][0]); if (b > a) found.push([a, b, runs[i][1]]); }
    return found;
  };
}

/** Core rule: gives tokens `from` (pieces of their text) and blocks their classes. `env.marks` describes `env.source`. */
export function readingMarks(state) {
  const { env, tokens } = state; if (!env.marks) return;
  const { source, marks } = env, { origins } = marks, start = env.start, read = reader(marks), lines = [start];
  for (let at = source.indexOf('\n', start); at >= 0; at = source.indexOf('\n', at + 1)) lines.push(at + 1);
  const range = map => [lines[map[0]] ?? source.length, Math.min(source.length, lines[map[1]] ?? source.length)];
  const visible = parts => parts.filter(([a, b]) => /\S/.test(source.slice(a, b)));
  const kindsOf = parts => [...new Set(visible(parts).map(([, , mark]) => kindOf(mark)))].join('');
  let before = null;
  /** The line at the left, and a label where a new origin starts. */
  const line = (token, parts, from, to) => {
    const shown = visible(parts), kinds = kindsOf(parts); if (!kinds) return;
    const main = ['a', 'q', 'u', 'm'].find(kind => kinds.includes(kind));
    if (main !== MINE) token.attrJoin('class', `line-from-${NAMES[main]}${kinds.length > 1 ? ' line-mixed' : ''}`);
    const told = shown.map(([, , mark]) => mark).filter(mark => 'aq'.includes(kindOf(mark))), first = told.find(mark => textOf(mark, origins) !== before);
    const edited = kinds.includes('a') && editedSentences(source.slice(from, to), 0, { runs: parts.map(([a, b, mark]) => [b - a, mark]), origins }).length;
    const label = [first ? describeText(first, origins) : '', edited ? 'AI 글을 고침' : ''].filter(Boolean).join(' · ');
    if (label) token.attrSet('data-from', label);
    before = textOf(told.at(-1) ?? shown.at(-1)?.[2], origins) ?? before;
  };
  const locate = (text, cursor, end) => {
    const at = text ? source.indexOf(text, cursor) : -1;
    return at >= 0 && at + text.length <= end && MARKUP.test(source.slice(cursor, at)) ? at : -1;
  };
  let cursor = start, scope = [start, source.length];
  tokens.forEach((token, i) => {
    if (token.map && token.nesting >= 0 && token.type !== 'inline') {
      const [from, to] = range(token.map), parts = read(from, to);
      scope = [from, to]; cursor = Math.max(cursor, from);
      token.attrSet('data-kinds', kindsOf(parts));
      if (token.type === 'fence' || token.type === 'code_block') {
        line(token, parts, from, to);
        const at = source.indexOf(token.content, from), end = at + token.content.length;
        token.from = at >= 0 && end <= to + 1 ? read(at, end).map(([a, b, mark]) => [b - a, mark]) : null;
      }
    }
    if (token.type !== 'inline') return;
    // Table cells and callout titles have no line numbers of their own, only the block around them.
    const [from, to] = token.map ? range(token.map) : scope, parts = read(from, to), kinds = kindsOf(parts);
    const holder = tokens[i - 1];
    if (holder?.nesting === 1 && token.map) {
      line(holder, parts, from, to);
      // The paragraph of a list item is usually not drawn. The item itself cannot show the line: it also holds the items below it.
      if (holder.hidden && holder.attrGet('class')) for (const token of [holder, tokens[i + 1]]) Object.assign(token, { hidden: false, tag: 'span', block: false });
    }
    const fallback = kinds.length === 1 ? visible(parts)[0][2] : UNKNOWN;
    let lost = false; if (cursor < from || cursor > to) cursor = from;
    for (const child of token.children) {
      const text = child.type === 'text' || child.type === 'code_inline' ? child.content : child.type === 'tag' ? '#' + child.content : child.type === 'wiki' ? child.meta.target : null;
      if (child.type === 'link_close' && !lost) { const url = source.slice(cursor, to).match(URL_PART); if (url) cursor += child.meta?.length ?? url[0].length; }
      if (!text) continue;
      let at = lost ? -1 : locate(text, cursor, to);
      if (at >= 0 && child.type === 'wiki' && child.meta.label) {
        // What is shown is the alias, which somebody else may have written.
        const shownText = child.meta.label, bar = source.indexOf('|', at + text.length), alias = bar < 0 ? -1 : source.indexOf(shownText, bar), close = source.indexOf(']]', at);
        if (alias < 0 || alias + shownText.length > close) at = -1;
        else { child.from = read(alias, alias + shownText.length).map(([a, b, mark]) => [b - a, mark]); cursor = close + 2; continue; }
      }
      if (at < 0) { lost = true; child.from = [[text.length, fallback]]; continue; } // From here on the position is a guess.
      child.from = read(at, at + text.length).map(([a, b, mark]) => [b - a, mark]); cursor = at + text.length;
      if (child.type === 'wiki') cursor = Math.max(cursor, source.indexOf(']]', cursor) + 2);
    }
  });
}

/** One origin for something that is drawn as a whole. */
const whole = from => from.length && from.every(([, mark]) => mark === from[0][1]) ? from[0][1] : UNKNOWN;
export function withMarks(html, token, env, escape) {
  if (!token.from || !env.marks) return html;
  const span = (mark, inner) => `<span class="from-${NAMES[kindOf(mark)]}${env.marks.origins[originOf(mark)]?.state === 'wrong' ? ' ai-wrong' : ''}"${kindOf(mark) === MINE ? '' : ` title="${escape(describe(mark, env.marks.origins))}"`}>${inner}</span>`;
  if (token.type !== 'text' && token.type !== 'fence' && token.type !== 'code_block') return span(whole(token.from), html);
  let at = 0; return token.from.map(([length, mark]) => span(mark, escape(token.content.slice(at, at += length)))).join('');
}
