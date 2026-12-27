import path from 'node:path';
import { Notice, MarkdownView, Plugin, TFile, editorInfoField, normalizePath } from 'obsidian';
import { Annotation, Transaction } from '@codemirror/state';
import { EditorView, ViewPlugin } from '@codemirror/view';
import { edits, follow, kindOf, LABELS, newId, percentages, shares, toRecord } from '../../authorship/core.js';
import { answerPaste, authorship, confirmMine, correctOrigin, marks, origin, setMarks, updateOrigin } from '../../authorship/extension.js';
import { frontmatter } from '../../notes.js';
import { decodeFile, encodeText } from '../../shared/filetext.js';
import { Notes } from './notes.js';
import { showBlock, showCell, showOrigins, showUnknown } from './reading.js';

const SHOW = { all: '모두', m: '내 글만', a: 'AI만', off: '끄기' }, UNSAVED = 'folio-authorship-records', SEEN = 'folio-first-seen';
/** Marks that this plugin puts into an editor are no edit of the person. */
const shown = Annotation.define();
const added = tr => { let text = ''; tr.changes.iterChanges((_a, _b, _c, _d, insert) => { text += insert.toString(); }); return text; };
/** Where text came from, for the ways in which Obsidian itself inserts it. */
const classify = tr => {
  const event = tr.annotation(Transaction.userEvent);
  if (event === 'set') return { kind: 'changed' }; // From the file, or from another pane.
  if (event === 'input.autocomplete' && /^\[\[[^\[\]\n]*\]\]$/.test(added(tr))) return { kind: 'link' };
  return null;
};
const fronts = new WeakMap();
const frontLength = doc => { let length = fronts.get(doc); if (length === undefined) fronts.set(doc, length = doc.line(1).text.startsWith('---') ? frontmatter(doc.sliceString(0, 100_000)).length : 0); return length; };

export default class FolioAuthorship extends Plugin {
  async onload() {
    this.views = new Map(); // editor → path of its note
    this.show = (await this.loadData())?.show; if (!Object.hasOwn(SHOW, this.show ?? '')) this.show = 'all';
    this.status = this.addStatusBarItem(); this.status.addClass('mod-clickable', 'folio-status'); this.status.setAttribute('aria-label', '글의 출처 표시 바꾸기'); this.status.setAttribute('data-tooltip-position', 'top');
    this.registerDomEvent(this.status, 'click', () => this.nextShow());
    const plugin = this;
    this.registerEditorExtension([
      authorship({ classify, skip: (state, view) => plugin.isCell(view) ? Infinity : frontLength(state.doc), onPaste: (id, text, view) => plugin.ask(view, id, text) }),
      EditorView.updateListener.of(update => this.updated(update)),
      ViewPlugin.define(view => { queueMicrotask(() => plugin.attach(view)); return { destroy() { plugin.views.delete(view); } }; }),
    ]);
    this.registerMarkdownPostProcessor((el, context) => this.draw(el, context), 1000);
    this.applyShow(document.body); this.registerEvent(this.app.workspace.on('window-open', (_leaf, win) => this.applyShow(win.document.body)));
    this.addCommand({ id: 'next-display', name: '출처 표시 전환', callback: () => this.nextShow() });
    this.addCommand({ id: 'confirm', name: '고른 글이나 이 노트를 내 글로 확정', editorCallback: editor => this.confirm(editor) });
    this.addCommand({ id: 'confirm-marked', name: 'human으로 표시됐던 글을 내 글로 확정', checkCallback: checking => { const note = this.currentNote(); if (!note || !this.notes.isClaimed(note)) return false; if (!checking) { this.notes.confirm(note, { claimed: true }); new Notice('이 노트에서 human으로 표시됐던 글을 내 글로 확정했습니다.'); } return true; } });
    this.addCommand({ id: 'correct', name: '출처 바로잡기: 고른 글을 출처 모름으로', editorCallback: editor => this.correct(editor) });
    // For other plugins that insert text of AI or quotes: app.plugins.plugins['folio-authorship'].api
    this.api = { insert: (editor, text, details) => this.insert(editor, text, details) };
    this.app.workspace.onLayoutReady(() => void this.start());
  }
  async start() {
    const { adapter } = this.app.vault, storage = { load: () => this.app.loadLocalStorage(UNSAVED), save: value => this.app.saveLocalStorage(UNSAVED, Object.keys(value).length ? value : null), seen: value => value ? this.app.saveLocalStorage(SEEN, true) : this.app.loadLocalStorage(SEEN) };
    const notes = new Notes(adapter.getBasePath(), {
      shows: note => Boolean(this.editorOf(note)), marks: note => this.marksChanged(note), replace: (note, text) => this.replace(note, text), copy: (note, text, marks) => this.copy(note, text, marks),
      rewrite: (path, change) => this.rewrite(path, change), orphan: (note, kept) => this.orphan(note, kept), notice: text => new Notice(text, 10_000), error: error => console.error('Folio Authorship:', error),
    }, { storage });
    await notes.start(); if (this.stopped) { notes.close(); return; }
    this.notes = notes;
    const { vault } = this.app;
    this.registerEvent(vault.on('modify', file => { if (file instanceof TFile) void notes.guard(() => notes.modified(file.path)); }));
    this.registerEvent(vault.on('create', file => { if (file instanceof TFile) notes.added(file.path); }));
    this.registerEvent(vault.on('delete', file => { if (file instanceof TFile) void notes.guard(() => notes.removed(file.path)); }));
    this.registerEvent(vault.on('rename', (file, from) => { if (!(file instanceof TFile) || file.extension !== 'md') return; notes.renamed(from, file.path); for (const [view, path] of this.views) if (path === from) this.views.set(view, file.path); }));
    // Obsidian does not look at the file again before it writes. `write` is put back when the plugin is turned off.
    const { write } = adapter, own = Object.hasOwn(adapter, 'write'), watched = function (path, data, ...rest) { const go = () => { notes.quiet(() => notes.beforeWrite(path, data)); return write.call(this, path, data, ...rest); }; return notes.isAway(path) ? notes.ready(path).then(go) : go(); };
    adapter.write = watched; this.register(() => { if (adapter.write !== watched) return; if (own) adapter.write = write; else delete adapter.write; });
    // The write waits in a queue. Look once more at the very last moment.
    const files = adapter.fsPromises, root = adapter.getBasePath();
    if (typeof files?.writeFile === 'function') {
      const last = Object.create(files, { writeFile: { value: (file, data, ...rest) => { if (typeof file === 'string' && file.endsWith('.md')) notes.quiet(() => notes.beforeWrite(path.relative(root, file).split(path.sep).join('/').normalize('NFC'), data)); return files.writeFile(file, data, ...rest); } } });
      adapter.fsPromises = last; this.register(() => { if (adapter.fsPromises === last) adapter.fsPromises = files; });
    }
    this.registerEvent(this.app.workspace.on('active-leaf-change', () => this.showShares())); this.registerEvent(this.app.workspace.on('file-open', () => this.showShares()));
    this.app.workspace.iterateAllLeaves(leaf => { if (leaf.view instanceof MarkdownView) { const cm = leaf.view.editor?.cm; if (cm) this.attach(cm); this.redraw(leaf.view); } });
    this.registerEvent(this.app.workspace.on('resize', () => { for (const bar of document.querySelectorAll('.folio-ask')) this.lift(bar); }));
    this.showShares();
  }
  onunload() {
    this.stopped = true; this.notes?.close(); clearTimeout(this.shareTimer); clearTimeout(this.drawTimer);
    this.app.workspace.iterateAllLeaves(leaf => { delete leaf.view.containerEl.ownerDocument.body.dataset.folioShow; if (leaf.view instanceof MarkdownView) { leaf.view.contentEl.querySelector('.folio-ask')?.remove(); this.redraw(leaf.view); } }); delete document.body.dataset.folioShow;
  }

  // ── Editors ──────────────────────────────────────────────────────────────
  info(view) { return view.state.field(editorInfoField, false); }
  /** A table cell in live preview is an editor of its own inside the editor of the note. */
  isCell(view) { const editor = this.info(view)?.editor; return Boolean(editor?.cm && editor.cm !== view); }
  attach(view) {
    const file = this.info(view)?.file; if (!this.notes || !view.dom.isConnected && !view.state.doc.length || !file || file.extension !== 'md' || this.isCell(view)) return null;
    const note = this.notes.get(file.path); this.views.set(view, file.path); this.notes.opened(note, view.state.doc.toString(), view.state.field(marks)); this.put(view, note); this.showShares(); return note;
  }
  updated(update) {
    const { view, state, transactions } = update; if (!this.notes || this.isCell(view)) return;
    if (!update.docChanged && state.field(marks) === update.startState.field(marks)) return;
    if (transactions.every(tr => tr.annotation(shown))) return;
    const path = this.info(view)?.file?.path; if (!path) return;
    if (this.views.get(view) !== path) { queueMicrotask(() => this.attach(view)); return; }
    const note = this.notes.get(path), text = state.doc.toString(), value = state.field(marks);
    if (transactions.some(tr => tr.docChanged && classify(tr)?.kind === 'changed') && !transactions.some(tr => tr.docChanged && classify(tr)?.kind !== 'changed')) {
      if (text || !note.text) this.notes.changed(note, text);
      queueMicrotask(() => { for (const [other, at] of this.views) if (at === path) this.put(other, note); });
    } else { this.notes.edited(note, text, value, state.doc); if (this.others(view, path)) queueMicrotask(() => { for (const [other, at] of this.views) if (at === path) this.put(other, note); }); }
    if (view.dom.querySelector('.cm-table-widget, .cm-callout')) this.drawSoon(path);
    this.showShares();
  }
  others(view, path) { for (const [other, at] of this.views) if (other !== view && at === path) return true; return false; }
  /** Give an editor the marks of its note. */
  put(view, note) {
    const now = view.state.field(marks); if (now.runs === note.marks.runs && now.origins === note.marks.origins) return;
    if (view.state.doc.length !== note.text.length || view.state.doc.toString() !== note.text) return;
    view.dispatch({ effects: setMarks.of(note.marks), annotations: [shown.of(true), Transaction.addToHistory.of(false)] });
  }
  marksChanged(note) { for (const [view, path] of this.views) if (path === note.path) this.put(view, note); this.showShares(); this.drawSoon(note.path); }
  drawSoon(path) { clearTimeout(this.drawTimer); this.drawTimer = setTimeout(() => this.app.workspace.iterateAllLeaves(leaf => { if (leaf.view instanceof MarkdownView && leaf.view.file?.path === path) this.redraw(leaf.view); }), 300); }
  /** An editor stays when the person goes on to another note, and is there but not in use in the reading view. */
  editorOf(note) { for (const [view, path] of this.views) if (path === note.path && view.dom.isConnected && this.info(view)?.file?.path === path && this.viewOf(view)?.getMode() !== 'preview') return view; return null; }
  replace(note, text) {
    const view = this.editorOf(note); if (!view || view.state.doc.toString() !== note.text) return false;
    view.dispatch({ changes: edits(note.text, text), annotations: origin.of({ kind: 'changed' }) }); return true;
  }
  async create(folder, title, text, marks) {
    const { vault } = this.app; let path, file; for (let i = 0; !file; i++) { path = normalizePath(`${folder ? folder + '/' : ''}${title}${i ? ' ' + (i + 1) : ''}.md`); if (await vault.adapter.exists(path)) continue; try { file = await vault.create(path, text); } catch (error) { if (!await vault.adapter.exists(path)) throw error; } } // Two at the same time want the same name.
    if (marks) this.notes.absorb(this.notes.get(path), toRecord(marks, text)); return file;
  }
  async copy(note, text, marks) {
    const at = note.path.lastIndexOf('/'), file = await this.create(at < 0 ? '' : note.path.slice(0, at), `${note.path.slice(at + 1, -3)} (충돌 ${window.moment().format('YYYY-MM-DD HHmm')})`, text, marks);
    new Notice(`같은 줄이 다른 앱에서도 바뀌었습니다. 그 내용을 “${file.basename}”에 따로 보관했습니다.`, 10_000);
  }
  async rewrite(path, change) {
    const file = this.app.vault.getAbstractFileByPath(path); if (!(file instanceof TFile)) return false; let done = false;
    await this.app.vault.process(file, raw => { const { text } = decodeFile(new TextEncoder().encode(raw)), next = change(text); done = next !== null; return done ? encodeText(raw, next) : raw; }); return done;
  }
  /** The file is gone, perhaps on purpose, but it had text that was not saved yet. */
  orphan(note, kept) {
    const title = note.path.slice(note.path.lastIndexOf('/') + 1, -3), notice = new Notice('', 0), folder = note.path.includes('/') ? note.path.slice(0, note.path.lastIndexOf('/')) : '';
    notice.messageEl.createDiv({ text: `“${title}” 파일이 없어졌습니다. 저장하지 않은 글이 있었습니다.${kept ? ` ${kept}에 보관했습니다.` : ''}` });
    notice.messageEl.createEl('button', { text: '노트로 되살리기' }).addEventListener('click', () => void this.notes.guard(async () => { if (folder && !this.app.vault.getAbstractFileByPath(folder)) await this.app.vault.createFolder(folder); await this.create(folder, title, note.text, note.marks); }));
  }

  // ── Questions and decisions ──────────────────────────────────────────────
  viewOf(cm) { let found = null; this.app.workspace.iterateAllLeaves(leaf => { if (leaf.view instanceof MarkdownView && leaf.view.editor?.cm === cm) found = leaf.view; }); return found; }
  /** One light question about pasted text. It never takes the focus; without an answer the text stays 출처 모름. */
  ask(cm, id, text) {
    if (this.isCell(cm)) return; const view = this.viewOf(cm); if (!view) return;
    view.contentEl.querySelector('.folio-ask')?.remove();
    const bar = view.contentEl.createDiv({ cls: 'folio-ask' }), close = () => { clearTimeout(timer); bar.remove(); }; let timer = setTimeout(close, 20_000); const later = time => { clearTimeout(timer); timer = setTimeout(close, time); };
    bar.createSpan({ text: '붙여넣은 글은 누가 썼나요?' });
    const button = (label, work, title) => { const item = bar.createEl('button', { text: label, attr: title ? { title, 'aria-label': '답하지 않기' } : {} }); item.addEventListener('mousedown', event => event.preventDefault()); item.addEventListener('click', work); };
    const answer = kind => {
      const mark = answerPaste(cm, id, kind, kind === 'a' ? { text } : {}); if (!mark || kind === 'm') return close();
      bar.empty(); bar.createSpan({ text: `${LABELS[kindOf(mark)]}(으)로 표시했습니다.` });
      const input = bar.createEl('input', { type: 'text', attr: { 'aria-label': kind === 'a' ? 'AI 도구' : '출처', placeholder: kind === 'a' ? '도구 이름 (선택)' : '책, 주소 등 (선택)', maxlength: '200' } }), keep = () => { if (input.value.trim()) updateOrigin(cm, mark, { [kind === 'a' ? 'tool' : 'source']: input.value.trim() }); };
      input.addEventListener('input', () => later(60_000)); input.addEventListener('change', keep); input.addEventListener('keydown', event => { if (event.key === 'Enter' && !event.isComposing) { event.preventDefault(); keep(); close(); cm.focus(); } }); later(20_000); this.lift(bar);
      button('완료', () => { keep(); close(); });
    };
    this.lift(bar); button('AI', () => answer('a')); button('인용', () => answer('q')); button('내 글', () => answer('m')); button('✕', close, '답하지 않으면 출처 모름으로 둡니다');
  }
  /** The status bar lies over the lowest lines of the window, more or less far to the left. */
  lift(bar) {
    bar.style.removeProperty('--folio-ask-up'); const status = bar.ownerDocument.querySelector('.status-bar'); if (!status) return;
    const low = status.getBoundingClientRect(), own = bar.getBoundingClientRect(); if (low.height && own.right > low.left && own.bottom > low.top) bar.style.setProperty('--folio-ask-up', `${Math.ceil(own.bottom - low.top)}px`);
  }
  currentNote() { const path = this.app.workspace.getActiveFile(); return this.notes && path?.extension === 'md' ? this.notes.get(path.path) : null; }
  confirm(editor) {
    const { cm } = editor, { from, to } = cm.state.selection.main, { count, kept } = confirmMine(cm, from === to ? 0 : from, from === to ? cm.state.doc.length : to);
    new Notice([count ? '출처를 모르던 글을 내 글로 확정했습니다. 실행 취소로 되돌릴 수 있습니다.' : '출처를 모르는 글이 없습니다.', kept ? 'AI 글과 인용은 그대로 두었습니다.' : ''].filter(Boolean).join('\n'));
  }
  correct(editor) {
    const { cm } = editor, { from, to } = cm.state.selection.main; if (from === to) { new Notice('출처가 잘못 표시된 글을 먼저 고르세요.'); return; }
    new Notice(correctOrigin(cm, from, to) ? '고른 글을 출처 모름으로 바꿨습니다. 내가 쓴 글이면 내 글로 확정하세요.' : '고른 글은 이미 출처 모름입니다.');
  }
  /** Text of another plugin can be AI or a quote. It never becomes 내 글 this way. */
  insert(editor, text, { kind = 'unknown', tool = '', model = '', source = '' } = {}) {
    text = String(text).replace(/\r\n?/g, '\n'); const { cm } = editor, letter = { ai: 'a', quote: 'q' }[kind] ?? 'u', id = newId(), { from, to } = cm.state.selection.main;
    cm.dispatch({ changes: { from, to, insert: text }, selection: { anchor: from + text.length }, annotations: origin.of({ kind: 'external', runs: text ? [[text.length, `${letter}:${id}`]] : [], origins: { [id]: { kind: { a: 'ai', q: 'quote', u: 'unknown' }[letter], how: 'declared', tool, model, source, time: new Date().toISOString(), ...(letter === 'a' ? { text } : {}) } } }) });
  }

  // ── Display ──────────────────────────────────────────────────────────────
  applyShow(body) { body.dataset.folioShow = this.show; }
  nextShow() {
    const order = Object.keys(SHOW); this.show = order[(order.indexOf(this.show) + 1) % order.length]; void this.saveData({ show: this.show });
    const bodies = new Set([document.body]); this.app.workspace.iterateAllLeaves(leaf => bodies.add(leaf.view.containerEl.ownerDocument.body)); for (const body of bodies) this.applyShow(body); this.showShares(0);
  }
  showShares(delay = 250) {
    clearTimeout(this.shareTimer); this.shareTimer = setTimeout(() => {
      const note = this.currentNote(), parts = note && !note.away && !note.waiting ? percentages(shares(note.text, note.marks.runs)) : {}, list = ['m', 'a', 'q', 'u'].filter(kind => parts[kind]).map(kind => `${LABELS[kind]} ${parts[kind]}%`);
      this.status.setText([list.join(' · ') || (note?.away || note?.waiting ? '출처 기록을 받는 중' : note ? '아직 글이 없습니다' : ''), this.show === 'all' ? '' : `표시: ${SHOW[this.show]}`].filter(Boolean).join(' · ')); this.status.toggle(Boolean(note));
    }, delay);
  }
  redraw(view) {
    if (view.getMode() === 'preview') view.previewMode.rerender(true);
    else if (this.notes && !this.stopped && view.file?.extension === 'md') {
      const note = this.notes.get(view.file.path), cm = view.editor?.cm;
      for (const cell of view.contentEl.querySelectorAll('.cm-table-widget .table-cell-wrapper')) if (!cell.querySelector('.cm-editor')) showCell(cell, note);
      if (cm?.state.doc.toString() === note.text) for (const callout of view.contentEl.querySelectorAll('.cm-callout')) {
        const el = callout.querySelector('.markdown-rendered'), { doc } = cm.state; if (!el || callout.parentElement?.closest('.cm-callout')) continue;
        const first = doc.lineAt(cm.posAtDOM(callout)); let last = first; while (last.number < doc.lines && /^\s*>/.test(doc.line(last.number + 1).text)) last = doc.line(last.number + 1);
        if (/^\s*>/.test(first.text)) showBlock(el, note, first.from, last.to);
      }
    }
  }
  draw(el, context) {
    if (this.stopped) return; if (el.matches('.table-cell-wrapper')) { if (context.sourcePath) this.drawSoon(context.sourcePath); return; }
    const info = context.getSectionInfo(el); if (el.querySelector('.metadata-container, .frontmatter') && !el.querySelector('p')) return;
    if (!this.notes || !info || !context.sourcePath?.endsWith('.md')) { if (/\S/.test(el.textContent)) showUnknown(el); if (el.querySelector('.callout') && context.sourcePath) this.drawSoon(context.sourcePath); return; }
    const note = this.notes.get(context.sourcePath), text = info.text.replace(/\r\n?/g, '\n');
    showOrigins(el, { text, marks: text === note.text ? note.marks : follow(note.marks, note.text, text) }, info.lineStart, info.lineEnd);
  }
}
