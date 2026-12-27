import { autocompletion, closeBrackets, closeBracketsKeymap, closeCompletion, completionKeymap } from '@codemirror/autocomplete';
import { defaultKeymap, history, historyKeymap, indentWithTab, redo, undo } from '@codemirror/commands';
import { HighlightStyle, indentUnit, syntaxHighlighting } from '@codemirror/language';
import { markdown, markdownLanguage } from '@codemirror/lang-markdown';
import { highlightSelectionMatches, search, searchKeymap } from '@codemirror/search';
import { Compartment, EditorSelection, EditorState, Prec, StateEffect, StateField, Transaction } from '@codemirror/state';
import { Decoration, drawSelection, EditorView, keymap, placeholder, WidgetType } from '@codemirror/view';
import { tags } from '@lezer/highlight';
import { authorship, marks, origin, setMarks, shownMarks } from './authorship/extension.js';
import { edits } from './authorship/core.js';
import { dressed } from './growth.js';
import { linksOf, WIKI_LINK } from './links.js';
import { frontmatter } from './notes.js';

/** The only way the app itself changes text. Typing and pasting go through CodeMirror directly. */
export function applyEdit(view, changes, source, { selection, undo = true } = {}) {
  view.dispatch({ changes, selection, annotations: [origin.of(source), Transaction.addToHistory.of(undo)], scrollIntoView: Boolean(selection) });
}

/** A change that is not a step to undo: undo takes back what was typed and leaves this as it is. */
export const fromOutside = (changes, value) => ({ changes, effects: setMarks.of(value), annotations: [origin.of({ kind: 'external' }), Transaction.addToHistory.of(false)] });

/** Where writing starts: below the properties. Text in front of them would turn them into plain text. */
export const bodyStart = text => frontmatter(text).length;
/** At the very end of a note that is only properties, text needs a line of its own first. */
export const needsLine = state => {
  const { main } = state.selection, end = state.doc.length;
  return main.empty && main.head === end && state.doc.lines > 1 && /^---[ \t]*$/.test(state.doc.lineAt(end).text) && frontmatter(state.doc.toString()).length === end;
};

const LINK = new RegExp('!?' + WIKI_LINK, 'g'), ONE = new RegExp('^' + WIKI_LINK);
// Reading a link as one piece also keeps very long paragraphs fast: the parser otherwise
// compares every closing bracket with all earlier opening ones.
export const wikiSyntax = {
  defineNodes: [{ name: 'WikiLink', style: tags.link }],
  parseInline: [{ name: 'WikiLink', before: 'Link', parse(cx, next, pos) {
    if (next !== 91 || cx.char(pos + 1) !== 91) return -1;
    const match = ONE.exec(cx.slice(pos, Math.min(cx.end, pos + 500)));
    return match ? cx.addElement(cx.elt('WikiLink', pos, pos + match[0].length)) : -1;
  } }],
};
const colors = HighlightStyle.define([
  { tag: tags.heading1, fontWeight: '700', fontSize: '1.35em' }, { tag: tags.heading2, fontWeight: '700', fontSize: '1.2em' }, { tag: tags.heading, fontWeight: '700' },
  { tag: tags.strong, fontWeight: '700' }, { tag: tags.emphasis, fontStyle: 'italic' }, { tag: tags.strikethrough, textDecoration: 'line-through' },
  { tag: tags.monospace, color: 'var(--accent)' }, { tag: tags.quote, color: 'var(--muted)' }, { tag: [tags.processingInstruction, tags.contentSeparator, tags.url], color: 'var(--muted)' }, { tag: tags.link, color: 'var(--accent)' },
]);
const korean = EditorState.phrases.of({ Find: '찾기', Replace: '바꿀 내용', next: '다음', previous: '이전', all: '모두 선택', 'match case': '대소문자', regexp: '정규식', 'by word': '단어 단위', replace: '바꾸기', 'replace all': '모두 바꾸기', close: '닫기', 'current match': '현재 결과', 'on line': '줄', 'replaced match on line $': '$번째 줄을 바꿨습니다', 'replaced $ matches': '$개를 바꿨습니다' });

/** Length of the properties. Looked up once per document: the start of a long note is read on every key otherwise. */
const fronts = new WeakMap();
const frontLength = ({ doc }) => {
  let length = fronts.get(doc);
  if (length === undefined) fronts.set(doc, length = doc.line(1).text.startsWith('---') ? bodyStart(doc.sliceString(0, 100_000)) : 0);
  return length;
};

// ── Folded AI text (docs/growth.md) ────────────────────────────────────────
// Folding only changes the display. `parts` are the folded ranges, `pieces` the states of AI text.
/** `released`: the composition that was stopped is over. */
export const setLayer = StateEffect.define(), unfold = StateEffect.define(), released = StateEffect.define();
class Fold extends WidgetType {
  constructor(size) { super(); this.size = size; }
  eq(other) { return other.size === this.size; }
  toDOM(view) {
    const button = document.createElement('button'); button.type = 'button'; button.className = 'ai-fold'; button.textContent = `접어 둔 AI 글 ${this.size}자`; button.title = '눌러서 펼치기'; button.setAttribute('aria-label', `접어 둔 AI 글 ${this.size}자, 펼치기`);
    button.addEventListener('mousedown', event => event.preventDefault()); button.addEventListener('click', () => view.dispatch({ effects: unfold.of(null) })); return button;
  }
  ignoreEvent() { return true; }
}
const moved = (list, changes) => list.map(item => ({ ...item, from: changes.mapPos(item.from, 1), to: changes.mapPos(item.to, -1) })).filter(item => item.to > item.from);
/** After a key unfolded text, the rest of that key press, word or repeat must not delete it either. */
const PAUSE = 1000, OPEN = { parts: [], time: -Infinity, held: false };
const layerOf = (parts, pieces, doc, shut = OPEN) => ({ parts, pieces, shut, folds: Decoration.set(parts.map(({ from, to }) => Decoration.replace({ widget: new Fold(doc.sliceString(from, to).replace(/\s/g, '').length) }).range(from, to))) });
export const layer = StateField.define({
  create: state => layerOf([], [], state.doc),
  update(value, tr) {
    if (tr.docChanged && (value.parts.length || value.pieces.length || value.shut.parts.length)) value = layerOf(moved(value.parts, tr.changes), moved(value.pieces, tr.changes), tr.newDoc, { ...value.shut, parts: moved(value.shut.parts, tr.changes) });
    for (const effect of tr.effects) { if (effect.is(setLayer)) value = layerOf(effect.value.parts, effect.value.pieces, tr.newDoc, value.shut); if (effect.is(unfold)) value = layerOf([], value.pieces, tr.newDoc, effect.value ? { parts: value.parts.length ? value.parts : value.shut.parts, time: tr.annotation(Transaction.time), held: Boolean(effect.value.held) } : OPEN); if (effect.is(released) && value.shut.held) value = { ...value, shut: { ...value.shut, held: false, time: tr.annotation(Transaction.time) } }; }
    return value;
  },
  provide: field => [EditorView.decorations.from(field, value => value.folds), EditorView.atomicRanges.of(view => view.state.field(field).folds)],
});
/** What a change must not delete: text that is folded, or was until this very key press or composition. */
function hides(tr) {
  const { parts, shut } = tr.startState.field(layer), kept = parts.length ? parts : (shut.held && tr.isUserEvent('input.type.compose')) || tr.annotation(Transaction.time) - shut.time < PAUSE ? shut.parts : [];
  let touched = false; if (kept.length) tr.changes.iterChangedRanges((from, to) => { if (kept.some(part => from < part.to && to > part.from)) touched = true; }); return touched;
}
/** Text that cannot be seen must not be deleted by a key: it is unfolded instead. A jump into it unfolds it too. */
export const guard = EditorState.transactionFilter.of(tr => {
  const { parts } = tr.startState.field(layer);
  if (tr.docChanged && !tr.annotation(origin) && hides(tr)) return { effects: unfold.of({ held: tr.isUserEvent('input.type.compose') }) }; // With a value: a key was stopped.
  const at = parts.length && tr.selection?.main; if (!at) return tr;
  const now = tr.docChanged ? moved(parts, tr.changes) : parts;
  return now.some(part => [at.from, at.to].some(end => end > part.from && end < part.to)) ? [tr, { effects: unfold.of(null) }] : tr;
});

/** Undo and redo pass by every filter, so they ask here first. */
export const careful = command => view => {
  let next = null; command({ state: view.state, dispatch: tr => { next = tr; } }); if (!next) return false;
  if (hides(next)) view.dispatch({ effects: unfold.of({ held: false }) }); else view.dispatch(next); return true;
};
const carefulUndo = careful(undo), carefulRedo = careful(redo);
const openFirst = [
  Prec.highest(keymap.of([{ key: 'Mod-z', run: carefulUndo, preventDefault: true }, { key: 'Mod-y', mac: 'Mod-Shift-z', run: carefulRedo, preventDefault: true }, { linux: 'Ctrl-Shift-z', run: carefulRedo, preventDefault: true }])),
  // From the menu, and what is left of a composition that was stopped.
  Prec.highest(EditorView.domEventHandlers({
    beforeinput(event, view) { const command = { historyUndo: carefulUndo, historyRedo: carefulRedo }[event.inputType]; if (!command) return false; event.preventDefault(); command(view); return true; },
    compositionstart(_event, view) { if (view.state.field(layer).shut.held) view.dispatch({ effects: released.of(null) }); },
    compositionend(_event, view) { if (view.state.field(layer).shut.held) view.dispatch({ effects: released.of(null) }); },
  })),
];

/**
 * `suggest(query)` returns titles for `[[`; `onChange(text, marks)` runs for every change of text or origin
 * except external ones; `onPaste(id, text)` when text of unknown origin arrives.
 */
export function createEditor(parent, { onChange, onOpenLink, suggest, onPaste, onUnfold, onSelect, tabs = true, label = '마크다운 내용', hint = '여기에 쓰세요. [[ 를 입력하면 노트를 연결합니다.' }) {
  const editable = new Compartment();
  const ownLine = view => { if (!view.state.readOnly && needsLine(view.state)) { const at = view.state.doc.length; applyEdit(view, { from: at, insert: '\n' }, { kind: 'format' }, { selection: { anchor: at + 1 } }); } };
  const linkSource = context => {
    const typed = context.matchBefore(/\[\[[^\[\]|#\n]*$/);
    if (!typed) return null;
    const from = typed.from + 2;
    return {
      from, filter: false,
      options: suggest(typed.text.slice(2)).map(label => ({
        label, apply(view, completion, start, end) {
          const closed = view.state.sliceDoc(end, end + 2) === ']]';
          applyEdit(view, { from: start, to: end, insert: label + (closed ? '' : ']]') }, { kind: 'link' }, { selection: { anchor: start + label.length + 2 } });
        },
      })),
    };
  };
  const extensions = [
    history(), openFirst, drawSelection(), EditorView.lineWrapping, indentUnit.of('\t'), EditorState.tabSize.of(4), EditorState.allowMultipleSelections.of(true), korean,
    markdown({ base: markdownLanguage, addKeymap: true, extensions: wikiSyntax }), syntaxHighlighting(colors), closeBrackets(), highlightSelectionMatches(), search({ top: true }),
    autocompletion({ override: [linkSource], defaultKeymap: false, icons: false, interactionDelay: 0 }), placeholder(hint),
    // Suggestions that are not on the screen must not swallow the Escape that closes the note.
    Prec.highest(keymap.of([{ key: 'Escape', run: view => { if (!view.dom.querySelector('.cm-tooltip-autocomplete')) closeCompletion(view); return false; } }, ...completionKeymap])),
    keymap.of([...closeBracketsKeymap, ...searchKeymap.filter(item => item.key !== 'Mod-Alt-g'), ...historyKeymap, ...defaultKeymap.filter(item => item.key !== 'Mod-Enter' && item.key !== 'Mod-i'), ...(tabs ? [indentWithTab] : [])]),
    EditorView.contentAttributes.of({ 'aria-label': label, spellcheck: 'false', autocorrect: 'off', autocapitalize: 'off' }),
    EditorView.updateListener.of(update => { const value = update.state.field(marks); if ((update.docChanged || value !== update.startState.field(marks)) && !update.transactions.every(tr => tr.annotation(origin)?.kind === 'external')) onChange(update.state.doc.toString(), value); }),
    authorship({ onPaste, skip: frontLength }), layer, guard, shownMarks.compute([marks, layer], state => dressed(state.field(marks), state.field(layer).pieces)),
    EditorView.updateListener.of(update => { if (update.startState.field(layer).parts.length && update.transactions.some(tr => tr.effects.some(effect => effect.is(unfold)))) onUnfold?.(); if (update.selectionSet) onSelect?.(); }),
    // Before the key arrives, so that composing Korean text is not disturbed.
    EditorView.domEventHandlers({ keydown(event, view) { if (!event.metaKey && !event.ctrlKey && (event.key.length === 1 || event.key === 'Process')) ownLine(view); }, paste(_event, view) { ownLine(view); } }),
    EditorView.domEventHandlers({ mousedown(event, view) {
      if (!(event.metaKey || event.ctrlKey)) return false;
      const at = view.posAtCoords({ x: event.clientX, y: event.clientY });
      if (at === null) return false;
      const line = view.state.doc.lineAt(at), hit = [...line.text.matchAll(LINK)].find(match => at >= line.from + match.index && at <= line.from + match.index + match[0].length);
      const link = !hit && linksOf({ content: view.state.doc.toString() }).find(link => link.how === 'markdown' && at >= link.from && at <= link.to);
      if (!hit && !link) return false;
      event.preventDefault(); if (hit) onOpenLink(hit[1].trim()); else onOpenLink(link.address, 'markdown'); return true;
    } }),
    editable.of([]),
  ];
  const view = new EditorView({ parent, state: EditorState.create({ extensions }) });
  const locked = [EditorState.readOnly.of(true), EditorView.editable.of(false)];
  let readOnly = false;
  const api = {
    view,
    get text() { return view.state.doc.toString(); },
    get selection() { const { from, to } = view.state.selection.main; return { from, to }; },
    get readOnly() { return readOnly; },
    /** Show another note with its own undo history. */
    show(text, value, { from = bodyStart(text), to = from } = {}) {
      const size = text.length;
      view.setState(EditorState.create({ doc: text, extensions: [marks.init(() => value), extensions], selection: { anchor: Math.min(from, size), head: Math.min(to, size) } }));
      readOnly = false; view.scrollDOM.scrollTop = 0;
    },
    /** What to fold and which AI text was checked. Nothing happens if it is already shown like this. */
    layer(parts, pieces) {
      const now = view.state.field(layer), same = (a, b, keys) => a.length === b.length && a.every((item, i) => keys.every(key => item[key] === b[i][key]));
      if (!same(now.parts, parts, ['from', 'to']) || !same(now.pieces, pieces, ['from', 'to', 'mark', 'state', 'about'])) view.dispatch({ effects: setLayer.of({ parts, pieces }) });
    },
    setReadOnly(value) { if (value !== readOnly) { readOnly = value; view.dispatch({ effects: editable.reconfigure(value ? locked : []) }); } },
    /** Bring in text from another program, or new addresses of links after a rename. The caret, selection and own undo steps stay where they are. */
    external(text, value, changes = edits(api.text, text)) {
      if (changes.length || value !== view.state.field(marks)) view.dispatch(fromOutside(changes, value));
    },
    get marks() { return view.state.field(marks); },
    /** `source` is `{ kind, runs, origins }` or only the kind. */
    replace(from, to, insert, source, selection) { api.change({ from, to, insert }, source, selection); },
    change(changes, source, selection) { if (readOnly) return; view.focus(); applyEdit(view, changes, typeof source === 'string' ? { kind: source } : source, { selection: selection && EditorSelection.range(...selection) }); },
    showLine(number) { const line = view.state.doc.line(Math.min(number + 1, view.state.doc.lines)); view.dispatch({ selection: { anchor: line.from }, effects: EditorView.scrollIntoView(line.from, { y: 'start', yMargin: 20 }) }); view.focus(); },
  };
  return api;
}

const ITEM = /^(\s*(?:> ?)*)([-*+]|\d+[.)])(\s+)(\[[ xX]\]\s+)?/;
/** Make a line a task, or switch it between open and done. */
export const toggledTask = line => /^(\s*(?:> ?)*(?:[-*+]|\d+[.)])\s+)\[[ xX]\]/.test(line)
  ? line.replace(/\[([ xX])\]/, (_all, mark) => mark === ' ' ? '[x]' : '[ ]')
  : ITEM.test(line) ? line.replace(ITEM, '$1$2$3[ ] ') : line.replace(/^(\s*)/, '$1- [ ] ');
/** Toolbar and shortcut formatting. */
export function format(editor, kind) {
  const { from, to } = editor.selection, { doc } = editor.view.state, selected = doc.sliceString(from, to), line = doc.lineAt(from);
  if (kind === 'task') { const next = toggledTask(line.text), delta = next.length - line.length; return editor.replace(line.from, line.to, next, 'format', [Math.max(line.from, from + delta), Math.max(line.from, from + delta)]); }
  if (kind === 'heading' || kind === 'quote') { const mark = kind === 'heading' ? '## ' : '> '; return editor.replace(line.from, line.from, mark, 'format', [from + mark.length, to + mark.length]); }
  const block = selected.includes('\n') || !selected;
  const [open, close] = { bold: ['**', '**'], italic: ['*', '*'], link: ['[[', ']]'], code: block ? ['```\n', '\n```'] : ['`', '`'] }[kind];
  if (selected && doc.sliceString(from - open.length, from) === open && doc.sliceString(to, to + close.length) === close && kind !== 'italic') return editor.change([{ from: from - open.length, to: from }, { from: to, to: to + close.length }], 'format', [from - open.length, to - open.length]);
  // The selected text itself stays, so it keeps its origin.
  editor.change([{ from, insert: open }, { from: to, insert: close }], 'format', [from + open.length, to + open.length]);
}
