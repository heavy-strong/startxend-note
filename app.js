import { localDay, validateVault } from './core.js';
import { editedSentences, follow, kindOf, LABELS, onlyKind, originOf, percentages, sentences, shares } from './authorship/core.js';
import { answerPaste, confirmMine, correctOrigin, updateOrigin } from './authorship/extension.js';
import { escapeHTML as esc, markdown } from './markdown.js';
import { backlinks, leadsTo } from './links.js';
import { buildIndex, dailyTemplate, folderTree, frontmatter, hasTag, inFolder, info, linkable, norm, search as searchNotes, snippet, templateChanges, templates } from './notes.js';
import { createEditor, format } from './editor.js';
import { createGraph } from './graph-view.js';
import { createGrowth } from './growth-view.js';
import { NoteStore } from './store.js';
import { decodeText } from './text.js';
import { planConversion } from './shared/convert.js';
import { invalidTitle } from './shared/names.js';
import { webBridge } from './web-bridge.js';
import { welcome } from './welcome.js';

const $ = selector => document.querySelector(selector), $$ = selector => [...document.querySelectorAll(selector)];
const listen = (target, name, handler) => (typeof target === 'string' ? $(target) : target).addEventListener(name, handler);
const remember = (key, value) => { try { localStorage.setItem(key, value); } catch { /* Only a preference. */ } };
const desktop = Boolean(window.folioDesktop);
const bridge = window.folioDesktop ?? webBridge(localStorage, window, welcome);
const UNTITLED = '제목 없는 노트';
const PAGE = 120; // Cards drawn at once

const journalKey = root => 'folio-journal-v3:' + root;
const journal = {
  read(root) { try { return JSON.parse(localStorage.getItem(journalKey(root))) ?? []; } catch { return []; } },
  write(root, entries) { localStorage.setItem(journalKey(root), JSON.stringify(entries)); } /* Throws when full; the store then says so if the file cannot be written either. */,
  clear(root) { localStorage.removeItem(journalKey(root)); },
};

let section = 'all', filter = '', sort = 'updated', view = 'grid', shown = PAGE, currentId = null, ready = false;
let index = buildIndex([]);
const told = []; // Messages while the notes are opened; one toast shows them all.
const store = new NoteStore(bridge, {
  text(note, text) { if (note.id === currentId && $('#editor-dialog').open) showExternal(note, text); else refreshSoon(); },
  links(note, changes) { if (note.id === currentId && $('#editor-dialog').open) { editor.external(note.content, store.marksOf(note), changes); schedulePreview(); } },
  marks(note) { if (note.id === currentId && $('#editor-dialog').open) { editor.external(note.content, store.marksOf(note)); schedulePreview(); } },
  // Moving the text under a syllable that is being composed would break it.
  settled: note => note.id !== currentId || !$('#editor-dialog').open || (!editor.view.composing && editor.text === note.content),
  /** Texts that came from iCloud, or could not be brought here. `on.text` has shown the text already. */
  away(notes) { if (notes.some(note => note.id === currentId) && $('#editor-dialog').open) updateLock(); refreshSoon(); },
  lack(note) { if (note.id === currentId && $('#editor-dialog').open) updateLock(); },
  growth(note) { if (note.id === currentId && $('#editor-dialog').open) schedulePreview(); else refreshSoon(); },
  list() { index = buildIndex(active()); if ($('#editor-dialog').open) { refreshSide(); showPlace(); } else render(); },
  status(kind, error) { $('#save-status').textContent = { saving: '저장 중…', saved: '저장됨', error: '저장 실패', waiting: '받은 뒤 저장' }[kind]; $('#save-status').title = error?.message ?? ''; if (kind === 'error') toast('저장하지 못했습니다. 잠시 후 다시 시도합니다. ' + message(error)); },
  notice(text) { if (!ready) told.push(text); toast(text, 7000); },
}, { journal });
/** Cards, search and backlinks also show text that another program changed. */
let refreshTimer;
const refreshSoon = () => { clearTimeout(refreshTimer); refreshTimer = setTimeout(() => { index = buildIndex(active()); if ($('#editor-dialog').open) refreshSide(); else render(); }, 200); };
const active = () => store.notes.filter(note => !note.deleted);
const away = () => store.away();
const AWAY = { fetching: '받는 중', failed: '받지 못함' };
/** Said where something looks at all notes and could not look into some. */
const awayLine = () => away().length ? `${away().length.toLocaleString('ko-KR')}개 노트는 아직 받는 중` : '';
const current = () => store.notes.find(note => note.id === currentId && !note.deleted);
const lookup = (target, { how, from } = {}) => { const { note } = leadsTo(index, { how, address: target }, from ?? current()); return note && { note, content: note.away ? `*${AWAY[note.away]}*` : note.content, get marks() { return note.away ? undefined : store.marksOf(note); } }; };
const message = error => String(error?.message ?? error).replace(/Error invoking remote method '[^']+': (Error: )?/, '');

// A popover shares the top layer with modal dialogs, so messages stay visible above the editor.
/** `action` is `[label, work]`, for example a way back. */
function toast(text, time = 3500, action = null) { const el = $('#toast'); el.textContent = text; if (action) { const button = document.createElement('button'); button.textContent = action[0]; button.addEventListener('click', () => { el.hidePopover(); action[1](); }); el.append(button); }
  // Outside an open modal dialog nothing can be clicked.
  (action && $$('dialog[open]').at(-1) || document.body).append(el);
  if (el.matches(':popover-open')) el.hidePopover(); el.showPopover(); clearTimeout(toast.timer); toast.timer = setTimeout(() => el.hidePopover(), time); }
const attempt = async work => { try { return await work(); } catch (error) { toast(message(error)); return undefined; } };

// ── List ───────────────────────────────────────────────────────────────────
const sectionTitle = () => ({ all: '모든 노트', star: '즐겨찾기', daily: '일일 노트', graph: '그래프 뷰', growth: '돌아보기', trash: '휴지통', folder: filter, tag: '# ' + filter })[section];
function render() {
  index = buildIndex(active());
  const notes = active(), trash = store.notes.filter(note => note.deleted);
  const nav = [['all', '▤', '모든 노트', notes.length], ['star', '☆', '즐겨찾기', notes.filter(note => note.star).length], ['daily', '▦', '일일 노트', ''], ['graph', '♧', '그래프 뷰', ''], ['growth', '↺', '돌아보기', growth?.today() || ''], ['trash', '♲', '휴지통', trash.length]];
  $('#navigation').innerHTML = nav.map(([id, icon, label, count]) => `<button data-section="${id}" class="${section === id ? 'active' : ''}"><span class="nav-icon">${icon}</span>${label}<span>${count}</span></button>`).join('');
  $('#folders').innerHTML = folderTree(store, notes).map(f => `<button class="folder-button ${section === 'folder' && filter === f.path ? 'active' : ''}" data-folder="${esc(f.path)}" title="${esc(f.path)}" style="padding-left:${12 + f.depth * 14}px"><span>▱</span><b>${esc(f.name)}</b><span>${f.count}</span></button>`).join('');
  const tags = [...new Map(notes.flatMap(note => info(note).tags.map(tag => [norm(tag), tag]))).values()].sort((a, b) => a.localeCompare(b, 'ko'));
  $('#tags').innerHTML = tags.map(tag => `<button class="tag ${section === 'tag' && norm(filter) === norm(tag) ? 'active' : ''}" data-tag="${esc(tag)}"># ${esc(tag)}</button>`).join('');
  $('#tag-count').textContent = tags.length; $('#total-notes').textContent = notes.length + '개의 노트' + (away().length ? ` · ${away().length}개 받는 중` : '');
  $('#page-title').innerHTML = esc(sectionTitle()) + '<span class="heading-dot">.</span>'; $('#current-section').textContent = sectionTitle();
  $('#dashboard').hidden = section !== 'all'; $('#confirm-folder').hidden = section !== 'folder'; $('#graph-view').hidden = section !== 'graph'; $('#growth-view').hidden = section !== 'growth'; $('#notes-grid').hidden = $('.notes-toolbar').hidden = ['graph', 'growth'].includes(section);
  document.body.classList.toggle('graph-open', section === 'graph');
  document.body.dataset.awayCount = away().length; // For checks from outside, like `data-away` on a card and on the editor.
  if (section === 'graph') { if (ready) void graph.show(); return; }
  if (section === 'growth') { if (growth && ready) growth.render($('#growth-view')); return; }
  const list = (section === 'trash' ? trash : notes).filter(note => ({ star: () => note.star, folder: () => inFolder(note, filter), tag: () => hasTag(note, filter), daily: () => /^\d{4}-\d{2}-\d{2}$/.test(note.title) })[section]?.() ?? true);
  list.sort((a, b) => sort === 'title' ? a.title.localeCompare(b.title, 'ko') : b[sort] - a[sort]);
  $('#note-count').textContent = list.length + '개의 노트';
  $('#notes-grid').className = 'notes-grid ' + (view === 'list' ? 'list' : ''); $('#view-grid').classList.toggle('active', view === 'grid'); $('#view-list').classList.toggle('active', view === 'list');
  $('#notes-grid').innerHTML = list.slice(0, shown).map(card).join('') + (list.length > shown ? `<button class="more" data-more>노트 ${list.length - shown}개 더 보기</button>` : '') || `<div class="empty">${ready ? '아직 노트가 없어요.<br>새로운 생각을 기록해 보세요.' : ''}</div>`;
}
function card(note) {
  const tag = note.deleted ? 'div' : 'button', parsed = info(note);
  return `<${tag} class="note-card" ${note.deleted ? '' : `data-note="${note.id}"`}${note.away ? ` data-away="${note.away}"` : ''}><div class="card-top"><span class="note-icon">▤</span><span>${note.star ? '★' : ''}</span></div><h3>${esc(note.title)}</h3><p${note.away ? ' class="away"' : ''}>${esc(AWAY[note.away] || note.readonly || parsed.text.slice(0, 400).replace(/[#*\[\]>`]/g, '').slice(0, 160))}</p><div class="card-tags">${parsed.tags.slice(0, 3).map(item => `<span># ${esc(item)}</span>`).join('')}</div><div class="card-bottom"><span>▱ ${esc(note.folder || '미분류')}</span><span>${new Date(note.updated).toLocaleDateString('ko-KR', { month: 'short', day: 'numeric' })}</span></div>${note.deleted ? `<div class="trash-actions"><button data-restore="${note.id}">복원</button><button data-purge="${note.id}">영구 삭제</button></div>` : ''}</${tag}>`;
}
function go(next, value = '') { section = next; filter = value; shown = PAGE; document.body.classList.remove('menu-open'); render(); }

// ── Editor ─────────────────────────────────────────────────────────────────
let selectFrame;
const editor = createEditor($('#note-content'), {
  onChange(text, marks) { const note = current(); if (!note) return; store.edit(note, text, marks); schedulePreview(); },
  onPaste: askOrigin,
  onOpenLink: (target, how) => openLink(target, { how }),
  onUnfold: () => growth.unfold(),
  onSelect: () => { cancelAnimationFrame(selectFrame); selectFrame = requestAnimationFrame(() => growth.showTarget()); },
  suggest,
});
function suggest(query) {
    const same = title => (index.titles.get(norm(title))?.length ?? 0) > 1;
    return searchNotes(active().filter(note => note.id !== currentId && linkable(note.title)), query, 8).filter(hit => !query.trim() || hit.score >= 500 || hit.score === 50).map(({ note }) => same(note.title) && note.folder ? `${note.folder}/${note.title}` : note.title);
}
/** Tells the page that entries or folding changed. */
const growth = createGrowth({ incomplete: awayLine, store, editor, current, active, mode: () => mode(), toast, lookup, suggest, remember, ask: (label, value) => ask(label, value), createNote: (title, text, marks) => createNote(title, text, '', marks), changed: () => { if ($('#editor-dialog').open && current()) updatePreview(); }, closed: () => { if (!$('#editor-dialog').open) render(); } });
const graph = createGraph({ incomplete: awayLine, root: () => store.root, notes: active, index: () => index, open: id => openNote(id), create: (target, from) => openLink(target, { from }), toast });
if (navigator.webdriver) window.folioGraph = graph; // For the browser tests.
const trail = { back: [], forward: [] };
const mode = () => $('.writing-area').dataset.mode;
let previewTimer, drawTime = 0;
/** The longer the preview, outline and tags take to draw, the longer the pause in typing it waits for. */
function schedulePreview() { clearTimeout(previewTimer); previewTimer = setTimeout(updatePreview, drawTime < 20 ? 30 : Math.min(300 + drawTime * 3, 5000)); }
function updatePreview() {
  clearTimeout(previewTimer);
  const note = current(); if (!note) return;
  const start = performance.now(); requestAnimationFrame(() => setTimeout(() => { drawTime = performance.now() - start; }));
  const shown = growth.update(note);
  if (mode() !== 'edit') $('#preview').innerHTML = markdown(shown.text, { lookup, marks: shown.marks });
  $('#word-count').textContent = note.away ? '' : note.content.length + '자'; showShares(note);
  $('#outline').innerHTML = shown.headings.map(h => `<button data-heading="${h.line}" style="padding-left:${11 + (h.level - 1) * 8}px">${esc(h.text)}</button>`).join('') || `<small>${note.away ? AWAY[note.away] : '제목을 추가해 보세요'}</small>`;
  $('#note-tags').innerHTML = info(note).tags.map(tag => `<button class="tag" data-tag="${esc(tag)}"># ${esc(tag)}</button>`).join('') || (note.away ? '' : '<small>본문에 #태그를 쓰면 여기에 모입니다</small>');
}
function refreshSide() {
  const note = current(); if (!note) return;
  const back = backlinks(index, active(), note);
  $('#backlink-count').textContent = back.length;
  $('#backlinks').innerHTML = back.slice(0, 200).map(other => `<button data-note="${other.id}">↗ ${esc(other.title)}</button>`).join('') || (away().length ? '' : '<small>아직 연결된 노트가 없어요</small>');
  if (away().length) $('#backlinks').insertAdjacentHTML('beforeend', `<small>${awayLine()}</small>`);
}
function showPlace() {
  const note = current(); if (!note) return;
  if (document.activeElement !== $('#note-title')) $('#note-title').value = titleOf(note);
  $('#note-folder').innerHTML = ['', ...folderTree(store, active()).map(f => f.path)].map(f => `<option value="${esc(f)}">${esc(f || '미분류')}</option>`).join(''); $('#note-folder').value = note.folder;
  $('#editor-path').textContent = note.folder || '미분류'; $('#editor-star').textContent = note.star ? '★' : '☆';
}
let lockTimer;
/** One note is edited in one app at a time; see docs/obsidian-coexistence.md. */
function updateLock() {
  clearTimeout(lockTimer);
  const note = current(); if (!note) return;
  const wait = store.busyFor(note), { lacking } = store.record(note), failed = note.away === 'failed' || lacking === 'failed';
  const reason = (note.away === 'failed' ? 'iCloud에서 노트를 받지 못했습니다. 인터넷 연결을 확인해 주세요.' : note.readonly) || (wait ? '다른 앱에서 편집 중입니다. 입력이 멈추면 여기서 다시 쓸 수 있습니다.' : '');
  const said = reason || (lacking === 'failed' ? 'iCloud에서 이 노트의 파일을 받지 못해 저장을 기다리고 있습니다. 계속 쓸 수 있습니다.' : '');
  const kept = note.away && store.kept.some(entry => !entry.growth && entry.path === note.path) ? ' 전에 쓴 글은 임시로 보관했습니다. 받은 뒤 합칩니다.' : '';
  editor.setReadOnly(Boolean(reason)); $('#note-lock span').textContent = said && said + kept; $('#note-lock').hidden = !said; $('#note-fetch').hidden = !failed;
  if (note.away) $('#editor-dialog').dataset.away = note.away; else delete $('#editor-dialog').dataset.away;
  if (lacking) $('#editor-dialog').dataset.lacking = lacking; else delete $('#editor-dialog').dataset.lacking;
  $('#export-note').disabled = $('#delete-note').disabled = Boolean(note.away);
  $('#note-title').readOnly = $('#note-folder').disabled = Boolean(reason);
  if (wait) lockTimer = setTimeout(updateLock, wait + 20);
}
function showExternal(note, text) {
  if (text === null) { currentId = null; $('#editor-dialog').close(); toast(`“${note.title}” 노트가 다른 앱에서 삭제되었습니다.`); return; }
  if ($('#editor-dialog').dataset.away && !note.away) { store.remember(note); editor.show(text, store.marksOf(note)); refreshSide(); } // It was not here before, so there is nothing to undo.
  else editor.external(text, store.marksOf(note));
  showPlace(); schedulePreview(); updateLock();
}
async function openNote(id, { heading = '', step = null, from, to } = {}) {
  const note = store.notes.find(item => item.id === id); if (!note || note.deleted) return;
  const dialog = $('#editor-dialog'), previous = dialog.open ? currentId : null;
  if (previous && previous !== id) { await commitTitle(); if (!step) { trail.back.push(previous); trail.forward.length = 0; } }
  if (previous !== id) {
    currentId = id; hideAsk(); store.remember(note); editor.show(note.content, store.marksOf(note), { from, to }); index = buildIndex(active());
    $('#note-title').value = note.title; showPlace(); updatePreview(); refreshSide(); updateLock();
    if (!dialog.open) dialog.showModal();
    if (note.away) void store.bring(note);
    $('#preview').scrollTop = 0;
  }
  $('#nav-back').disabled = !trail.back.length; $('#nav-forward').disabled = !trail.forward.length;
  if (heading) { const hit = info(note).headings.find(h => norm(h.text) === norm(heading)); if (hit) showLine(hit.line); else toast(`“${heading}” 제목을 찾지 못했습니다.`); }
  else if (mode() !== 'preview' && !note.readonly) editor.view.focus();
}
async function navigate(from, to) { while (trail[from].length) { const id = trail[from].pop(); if (!store.notes.some(note => note.id === id && !note.deleted)) continue; trail[to].push(currentId); await openNote(id, { step: from }); return; } }
/** `how` is 'markdown' for the address of `[text](address)`. */
async function openLink(address, { how, from = current() } = {}) {
  const hit = leadsTo(index, { how, address }, from), { target } = hit;
  if (hit.note) return openNote(hit.note.id, { heading: hit.heading });
  if (!hit.title) return;
  if (store.notes.some(note => note.deleted && norm(note.title) === norm(hit.title))) return toast(`“${hit.title}” 노트는 휴지통에 있습니다. 복원한 뒤 다시 시도하세요.`);
  const path = target.split('#')[0].trim(), folder = path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : from?.folder ?? '';
  await createNote(hit.title, '', folder);
}
function showLine(line) { if (mode() !== 'edit') $('#heading-' + line)?.scrollIntoView({ behavior: 'smooth' }); if (mode() !== 'preview') editor.showLine(line); }
/** What a rename or a move did to the links. */
function tellLinks({ changed, left, unread, away }, what) {
  const text = [], names = [...new Set(left)].map(note => `“${note.title}”`);
  if (changed) text.push(`노트 ${changed}개의 링크를 ${what}에 맞게 바꿨습니다.`);
  if (left.length) text.push(`${names[0]}${names.length > 1 ? ` 외 ${names.length - 1}개` : ''} 노트의 링크 ${left.length}개는 바꾸지 못했습니다. 이름이나 폴더에 # 같은 글자가 있으면 링크로 쓸 수 없습니다.`);
  if (away?.length) text.push(`아직 받는 중인 노트 ${away.length}개(${away.slice(0, 3).map(note => `“${note.title}”`).join(', ')}${away.length > 3 ? ` 외 ${away.length - 3}개` : ''})의 링크는 받는 대로 바꿉니다. 그 전에 앱을 닫으면 바뀌지 않습니다.`);
  if (unread) text.push(unread === 'some' ? '읽지 못한 폴더가 있습니다. 그 폴더의 그림·파일로 가는 링크는 바꾸지 않았습니다.' : '폴더의 파일 목록을 읽지 못해 이 노트의 그림·파일 링크는 바꾸지 않았습니다.');
  if (text.length) toast(text.join(' '), left.length || unread || away ? 7000 : 3500);
}
let naming = null; // The last title on its way to the file: `{ note, title, done }`.
/** The title a note has, or will have in a moment. */
const titleOf = note => naming?.note === note ? naming.title : note.title;
/** Runs when a title is finished, not on every key: the file is renamed once and links follow. */
function commitTitle() {
  const note = current(), field = $('#note-title'), title = field.value.trim().normalize('NFC');
  if (!note) return undefined;
  if (title === titleOf(note)) return naming?.note === note ? naming.done : undefined;
  if (!title) { field.value = titleOf(note); return undefined; }
  const mine = naming = { note, title }; mine.done = rename(); return mine.done;
  async function rename() {
    const result = await attempt(() => store.move(note, { title })), last = naming === mine; if (last) naming = null;
    if (result) tellLinks(result, '새 제목'); else if (last && note.id === currentId && field.value.trim().normalize('NFC') === title) field.value = note.title;
    afterMove(note);
  }
}
async function commitFolder(folder) { const note = current(), result = note && await attempt(() => store.move(note, { folder })); if (result) tellLinks(result, '새 위치'); afterMove(note); }
function afterMove(note) { index = buildIndex(active()); if (note?.id !== currentId || !$('#editor-dialog').open) return; updatePreview(); refreshSide(); showPlace(); }
async function createNote(name = UNTITLED, content = '', folder = section === 'folder' ? filter : '', marks) {
  if (!ready) return undefined;
  const note = await attempt(() => store.create(folder, name, content, {}, marks)); if (!note) return undefined;
  if (mode() === 'preview') setMode('split', false);
  await openNote(note.id, { from: content.length });
  if (name === UNTITLED) $('#note-title').select();
  return note;
}
/** A template with its values filled in. Its text keeps the origins recorded for the template. */
function filled(template, title) {
  const changes = templateChanges(template.content, title), text = changes.reduceRight((result, { from, to, insert }) => result.slice(0, from) + insert + result.slice(to), template.content);
  return { text, ...follow(store.marksOf(template), template.content, text, { inherit: true, changes }) };
}
/** A template is used only with its text. */
async function isHere(note) { if (note.away) await Promise.race([store.bring(note), new Promise(done => setTimeout(done, 5000))]); if (note.away) toast(`“${note.title}” 노트를 iCloud에서 받는 중입니다. 잠시 후 다시 시도해 주세요.`); return !note.away; }
async function daily() {
  const date = localDay(), found = active().find(note => note.title === date); if (found) return openNote(found.id);
  const template = dailyTemplate(active()); if (template && !await isHere(template)) return undefined;
  if (template) { const { text, runs, origins } = filled(template, date); return createNote(date, text, '', { runs, origins }); }
  return createNote(date, `# ${date}\n\n## 오늘의 기록\n\n\n## 할 일\n- [ ] \n\n## 감사한 일\n`, '');
}
async function insertTemplate(id) {
  const template = store.notes.find(note => note.id === id); if (!template || !await isHere(template)) return;
  if (!$('#editor-dialog').open && !await createNote()) return;
  const { text, runs, origins } = filled(template, current().title);
  // Properties only work at the very top of a note.
  const at = frontmatter(text).length && !frontmatter(editor.text).length ? 0 : editor.selection.from;
  if (mode() === 'preview') setMode('split');
  editor.replace(at, at, text, { kind: 'template', runs, origins }, [at + text.length, at + text.length]);
}
function setMode(next, keep = true) {
  if (!['edit', 'split', 'preview'].includes(next)) next = 'split';
  $('.writing-area').dataset.mode = next; $$('#editor-modes button').forEach(button => button.classList.toggle('active', button.dataset.mode === next));
  if (keep) remember('folio-mode', next);
  updatePreview(); editor.view.requestMeasure();
}

// ── Who wrote what ─────────────────────────────────────────────────────────
function showShares(note) {
  if (note.away || store.record(note).waiting) { $('#origin-shares').innerHTML = `<span class="share">${note.away ? AWAY[note.away] : '출처 기록을 받는 중'}</span>`; $('#confirm-claimed').hidden = $('#show-originals').hidden = true; return; }
  const marks = store.marksOf(note), parts = percentages(shares(note.content, marks.runs)), order = ['m', 'a', 'q', 'u'].filter(kind => parts[kind]);
  $('#origin-shares').innerHTML = order.length ? order.map(kind => `<span class="share share-${kind}"><i></i>${LABELS[kind]} ${parts[kind]}%</span>`).join('') : '<span class="share">아직 글이 없습니다</span>';
  $('#confirm-claimed').hidden = note.readonly || note.deleted || !store.isClaimed(note);
  const count = parts.a ? edited(note).length : 0;
  $('#show-originals').hidden = !count; $('#show-originals').textContent = `고친 AI 문장 ${count}개`;
}
const edited = note => { const { length } = frontmatter(note.content); return editedSentences(note.content.slice(length), length, store.marksOf(note)); };
function showOriginals() {
  const note = current(), { origins } = store.marksOf(note), words = text => new Set(text.split(/\s+/).filter(Boolean));
  $('#originals').innerHTML = edited(note).slice(0, 200).map(({ from, to, mark }) => {
    const origin = origins[originOf(mark)], now = note.content.slice(from, to).trim(), have = words(now);
    const score = text => { const other = words(text); let same = 0; for (const word of other) if (have.has(word)) same++; return same / (other.size + have.size); };
    const before = sentences(origin.text).slice(0, 2000).map(item => origin.text.slice(item.from, item.to).trim()).reduce((best, text) => score(text) > score(best) ? text : best);
    return `<section><h4>지금</h4><p>${esc(now)}</p><h4>원래 AI 글${origin.tool || origin.time ? ` · ${esc([origin.tool, origin.time?.slice(0, 10)].filter(Boolean).join(' · '))}` : ''}</h4><p class="original">${esc(before)}</p></section>`;
  }).join('');
  $('#originals-dialog').showModal();
}
let askTimer;
const hideAsk = () => { clearTimeout(askTimer); $('#paste-ask').hidden = true; };
/** One light question about pasted text. It never takes the focus; without an answer the text stays 출처 모름. */
function askOrigin(id, text) {
  const bar = $('#paste-ask'), later = time => { clearTimeout(askTimer); askTimer = setTimeout(hideAsk, time); };
  bar.innerHTML = '<span>붙여넣은 글은 누가 썼나요?</span><button data-answer="ai">AI</button><button data-answer="quote">인용</button><button data-answer="mine">내 글</button><button data-answer="" aria-label="답하지 않기" title="답하지 않으면 출처 모름으로 둡니다">✕</button>';
  bar.hidden = false; later(20_000);
  bar.onclick = event => {
    const answer = event.target.closest('[data-answer]')?.dataset.answer; if (answer === undefined) return;
    const mark = answer && answerPaste(editor.view, id, { ai: 'a', quote: 'q', mine: 'm' }[answer], answer === 'ai' ? { text } : {});
    if (mark && answer === 'ai') growth.seen(originOf(mark));
    if (!mark || answer === 'mine') return hideAsk();
    const field = answer === 'ai' ? 'tool' : 'source';
    bar.innerHTML = `<span>${LABELS[kindOf(mark)]}(으)로 표시했습니다.</span><input aria-label="${answer === 'ai' ? 'AI 도구' : '출처'}" placeholder="${answer === 'ai' ? '도구 이름 (선택)' : '책, 주소 등 (선택)'}" maxlength="200"><button data-answer="">완료</button>`; later(20_000);
    const input = bar.querySelector('input'), keep = () => { if (input.value.trim()) updateOrigin(editor.view, mark, { [field]: input.value.trim() }); };
    input.addEventListener('input', () => later(60_000)); input.addEventListener('change', keep);
    input.addEventListener('keydown', key => { if (key.key === 'Enter' && !key.isComposing) { key.preventDefault(); keep(); hideAsk(); editor.view.focus(); } });
  };
}
function confirmHere() {
  if (store.record(current()).waiting) return toast('이 노트의 출처 기록을 iCloud에서 받는 중입니다. 받은 뒤 확정해 주세요.');
  const { from, to } = editor.selection;
  if (from === to) return confirmNotes([current()], '이 노트');
  const { count, kept } = confirmMine(editor.view, from, to);
  toast([count ? '고른 글에서 출처를 모르던 부분을 내 글로 확정했습니다. ⌘Z로 되돌릴 수 있습니다.' : kept ? '' : '고른 글은 이미 내 글입니다.', kept ? 'AI 글과 인용은 그대로 두었습니다.' : ''].filter(Boolean).join('\n')); editor.view.focus();
}
function correctHere() {
  if ($('#editor-dialog').open && store.record(current())?.waiting) return toast('이 노트의 출처 기록을 iCloud에서 받는 중입니다. 받은 뒤 바로잡아 주세요.');
  const { from, to } = editor.selection;
  if (!$('#editor-dialog').open || from === to) return toast('출처가 잘못 표시된 글을 먼저 고르세요.');
  const count = correctOrigin(editor.view, from, to);
  toast(count ? '고른 글을 출처 모름으로 바꿨습니다. 내가 쓴 글이면 내 글로 확정하세요. ⌘Z로 되돌릴 수 있습니다.' : '고른 글은 이미 출처 모름입니다.', 5000); editor.view.focus();
}
/** Only text of unknown origin becomes 내 글. */
function confirmNotes(notes, name, only) {
  const { count, undo } = store.confirm(notes, only); lastConfirm = undo;
  toast(count ? `${name}에서 ${only ? 'human으로 표시됐던' : '출처를 모르던'} 글을 내 글로 확정했습니다${notes.length > 1 ? ` (노트 ${count}개)` : ''}.` : '출처를 모르는 글이 없습니다.', 10_000, count ? ['되돌리기', undoConfirm] : null);
}
let lastConfirm = null;
function undoConfirm() { if (!lastConfirm) return toast('되돌릴 확정이 없습니다.'); lastConfirm(); lastConfirm = null; toast('내 글 확정을 되돌렸습니다.'); }
function setShow(value) { if (!['all', 'm', 'a', 'off'].includes(value)) value = 'all'; $('#editor-dialog').dataset.show = $('#origin-show').value = value; remember('folio-show', value); editor.view.requestMeasure(); }
const nextShow = () => { const order = ['all', 'm', 'a', 'off']; setShow(order[(order.indexOf($('#origin-show').value) + 1) % 4]); toast(`출처 표시: ${$('#origin-show').selectedOptions[0].textContent}`); };
let searchKind = '';
const filtered = new WeakMap();
/** A note reduced to the text of one kind, so that the usual search works on it. The title has no recorded origin. */
function ofKind(note, kind) {
  const { runs } = store.marksOf(note), known = filtered.get(note);
  if (known?.runs === runs && known.kind === kind && known.of === note.content) return known.view;
  const content = onlyKind(note.content, runs, kind), view = /\S/.test(content) ? { note, title: '', folder: '', tags: [], content, updated: note.updated } : null;
  filtered.set(note, { runs, kind, of: note.content, view }); return view;
}

// ── Dialogs, search and commands ───────────────────────────────────────────
async function ask(label, value = '') {
  const dialog = $('#prompt-dialog'); $('#prompt-title').textContent = label; $('#prompt-input').value = value; dialog.returnValue = 'cancel'; dialog.showModal(); $('#prompt-input').select(); $('#prompt-input').focus();
  return new Promise(done => dialog.addEventListener('close', () => done(dialog.returnValue === 'ok' ? $('#prompt-input').value.trim() : null), { once: true }));
}
function download(name, data, type) { const url = URL.createObjectURL(new Blob([data], { type })), link = document.createElement('a'); link.href = url; link.download = name; link.click(); setTimeout(() => URL.revokeObjectURL(url), 1000); }
let picking = 'note';
const commands = [['새 노트', 'new', '⌘N'], ['오늘의 노트', 'daily', ''], ['템플릿 삽입', 'template', ''], ['그래프 뷰', 'graph', '⌘G'], ['이 노트 주변 그래프', 'around', ''], ['편집·읽기 전환', 'mode', '⌘E'], ['출처 표시 전환', 'show', ''], ['고른 글이나 이 노트를 내 글로 확정', 'confirm', ''], ['고른 글의 출처 바로잡기', 'correct', ''], ['이 폴더를 내 글로 확정', 'confirm-folder', ''], ['내 글 확정 되돌리기', 'undo-confirm', ''], ['내 생각 먼저 쓰기', 'thought', ''], ['접어 둔 AI 글 펼치기', 'unfold', ''], ['내 말로 다시 쓰기', 'rewrite', ''], ['AI 글 확인 상태: 출처 확인', 'checked', ''], ['AI 글 확인 상태: 틀림', 'wrong', ''], ['AI 글 확인 상태: 미확인', 'unchecked', ''], ['다시 떠올리기에 추가', 'recall', ''], ['생각이 바뀌었어요', 'change', ''], ['이 노트의 AI 글 접어 두기 켜기·끄기', 'fold', ''], ['돌아보기', 'growth', ''], ['테마 변경', 'theme', ''], ...(desktop ? [['다른 폴더 열기', 'vaults', '']] : []), ['설정', 'settings', '⌘,']];
const run = id => ({ new: () => createNote(), daily, template: () => showSearch('', 'template'), graph: () => { $('#editor-dialog').close(); go('graph'); graph.focus(); }, around: async () => { const note = $('#editor-dialog').open && current(); if (!note) return toast('먼저 노트를 여세요.'); $('#editor-dialog').close(); go('graph'); await graph.around(note); graph.focus(); }, growth: () => { $('#editor-dialog').close(); go('growth'); }, ...Object.fromEntries(Object.entries({ thought: () => growth.thought(), unfold: () => growth.unfold(), rewrite: () => growth.rewrite(), recall: () => growth.addRecall(), change: () => growth.change(), fold: () => growth.toggleFold(), checked: () => growth.setState('checked'), wrong: () => growth.setState('wrong'), unchecked: () => growth.setState('unchecked') }).map(([name, work]) => [name, () => $('#editor-dialog').open ? work() : toast('먼저 노트를 여세요.')])), mode: toggleMode, show: nextShow, confirm: () => $('#editor-dialog').open ? confirmHere() : toast('먼저 노트를 여세요.'), correct: correctHere, 'confirm-folder': confirmFolder, 'undo-confirm': undoConfirm, theme, vaults: showVaults, settings: () => $('#settings-dialog').showModal() })[id]?.();
function confirmFolder() {
  if (section !== 'folder') return toast('먼저 왼쪽에서 폴더를 고르세요.');
  $('#editor-dialog').close();
  const name = `“${filter}” 폴더`, open = active().filter(note => inFolder(note, filter) && !note.readonly && shares(note.content, store.marksOf(note).runs).count.u), human = open.filter(note => store.isClaimed(note));
  if (!open.length) return toast('출처를 모르는 글이 없습니다.');
  if (!human.length) return confirmNotes(open, name);
  $('#confirm-intro').textContent = `${name}에서 출처를 모르는 글만 내 글로 바꿉니다. AI 글과 인용은 그대로 두며, 되돌릴 수 있습니다.`;
  $('[data-confirm=human]').textContent = `authorship: human으로 표시됐던 글만 (노트 ${human.length}개)`;
  $('[data-confirm=all]').textContent = `출처를 모르는 모든 글 (노트 ${open.length}개)`;
  $('#confirm-choices').onclick = event => { const choice = event.target.closest('[data-confirm]')?.dataset.confirm; if (!choice) return; $('#confirm-dialog').close(); choice === 'human' ? confirmNotes(human, name, { claimed: true }) : confirmNotes(open, name); };
  $('#confirm-dialog').showModal();
}
const toggleMode = () => { if ($('#editor-dialog').open) setMode(mode() === 'preview' ? 'edit' : 'preview'); };
function theme() { document.body.classList.toggle('dark'); remember('folio-theme', document.body.classList.contains('dark') ? 'dark' : 'light'); }
function search() {
  const q = $('#global-search').value.trim(), words = norm(q).split(' ').filter(word => word && !word.startsWith('#')).map(word => word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  const mark = text => words.length ? text.split(new RegExp(`(${words.join('|')})`, 'i')).map((part, i) => i % 2 ? `<mark>${esc(part)}</mark>` : esc(part)).join('') : esc(text);
  const row = (attrs, name, detail = '', side = '') => `<button class="search-result" ${attrs}><b>${name}</b>${side ? `<span>${side}</span>` : ''}${detail ? `<small>${detail}</small>` : ''}</button>`;
  let html = '';
  if (picking === 'note' && q.startsWith('>')) html = commands.filter(([name]) => norm(name).includes(norm(q.slice(1)))).map(([name, id, key]) => row(`data-command="${id}"`, name, '', key)).join('');
  else {
    const pool = picking === 'template' ? templates(active()) : active();
    const views = searchKind && picking === 'note' ? pool.map(note => ofKind(note, searchKind)).filter(Boolean) : pool;
    html = searchNotes(views, q).map(({ note: view, at }) => ({ note: view.note ?? view, view, at })).map(({ note, view, at }) => row(picking === 'template' ? `data-template="${note.id}"` : `data-search-note="${note.id}"`, mark(note.title), mark(snippet(view, at)), note.away ? `<i class="away">${AWAY[note.away]}</i>` : esc(note.folder))).join('');
    if (picking === 'template' && !pool.length) html = '<div class="empty">Templates 또는 템플릿 폴더에 노트를 만들면<br>여기에서 골라 넣을 수 있어요.</div>';
    if (picking === 'note' && q && !invalidTitle(q) && !q.startsWith('#') && !index.titles.has(norm(q))) html += row(`data-create="${esc(q)}"`, `＋ “${esc(q)}” 노트 만들기`, '', '⇧↵');
  }
  $('#search-away').textContent = q.startsWith('>') ? '' : awayLine(); $('#search-away').hidden = !$('#search-away').textContent;
  $('#search-kinds').hidden = picking !== 'note' || q.startsWith('>');
  $('#search-results').innerHTML = html || '<div class="empty">검색 결과가 없어요.</div>'; $('#search-results button')?.classList.add('selected');
}
function moveSelection(step) { const items = $$('#search-results button'); if (!items.length) return; const at = items.findIndex(item => item.classList.contains('selected')); items[at]?.classList.remove('selected'); const next = items[(at + step + items.length) % items.length]; next.classList.add('selected'); next.scrollIntoView({ block: 'nearest' }); }
function showSearch(text = '', kind = 'note') { if (!ready) return; picking = kind; index = buildIndex(active()); $('#global-search').placeholder = kind === 'template' ? '템플릿 검색' : '노트 검색 또는 > 명령어 입력'; if (!$('#search-dialog').open) $('#search-dialog').showModal(); $('#global-search').value = text; search(); $('#global-search').focus(); }

// ── Folders on disk ────────────────────────────────────────────────────────
const shortPath = path => path.replace(/^\/Users\/[^/]+/, '~');
async function showVaults() {
  const state = await bridge.info();
  $('#vault-intro').textContent = state.missing ? `전에 열던 폴더를 찾지 못했습니다: ${shortPath(state.missing)}` : '노트는 고른 폴더에 .md 파일로 저장됩니다. Obsidian과 같은 폴더를 열 수 있습니다.';
  $('#vault-recent').innerHTML = state.recent.map(root => `<button data-vault="${esc(root)}" class="${ready && root === store.root ? 'selected' : ''}"><b>${esc(root.split('/').at(-1))}</b><small>${esc(shortPath(root))}</small></button>`).join('');
  $('#vault-convert').hidden = !state.legacy; $('#vault-convert b').textContent = `기존 Folio 노트 ${state.legacy}개 옮기기`;
  $('#vault-close').hidden = !ready; if (!$('#vault-dialog').open) $('#vault-dialog').showModal();
}
/** A reload gives every part of the page a clean start on the new folder. */
let leaving = false, left = false;
async function switchVault(work) {
  if (leaving) return; leaving = true;
  await attempt(async () => {
    if (ready) { await commitTitle(); await store.leave({ kept: true }); }
    const result = await work(); if (!result) return;
    if (ready) { await bridge.settle?.(); await store.leave({ kept: true }); } // What came in at the last moment.
    if (result.target) sessionStorage.setItem('folio-notice', `노트 ${result.notes}개를 새 폴더로 옮겼습니다. ${result.cleaned ? `글자가 깨진 노트 ${result.cleaned}개는 그 글자만 �로 바꾸거나 뺐습니다. ` : ''}기존 파일은 백업으로 그대로 두었습니다.`);
    left = true; location.reload();
  });
  leaving = left;
}
async function importFiles(files) {
  let count = 0;
  for (const file of files) {
    if (file.size > 200 * 1024 * 1024) throw new Error('200MB 이하의 파일을 골라 주세요.');
    const text = decodeText(await file.arrayBuffer());
    if (/\.json$/i.test(file.name)) { const plan = planConversion(validateVault(JSON.parse(text))); for (const item of plan.files) { const at = item.path.lastIndexOf('/'); await store.create(at < 0 ? '' : item.path.slice(0, at), item.path.slice(at + 1, -3), item.text, item); count++; } }
    else { await store.create(section === 'folder' ? filter : '', file.name.replace(/\.[^.]+$/, '').normalize('NFC'), text); count++; }
  }
  toast(`노트 ${count}개를 추가했습니다.`);
}

// ── Events ─────────────────────────────────────────────────────────────────
const actions = {
  'new-note': () => createNote(), 'daily-cta': daily, 'search-launch': () => showSearch(), 'command-button': () => showSearch('>'), 'close-search': () => $('#search-dialog').close(), 'nav-back': () => navigate('back', 'forward'), 'nav-forward': () => navigate('forward', 'back'), 'editor-close-x': () => $('#editor-dialog').close(),
  settings: () => $('#settings-dialog').showModal(), vault: () => desktop ? showVaults() : $('#settings-dialog').showModal(), 'theme-toggle': theme, 'settings-theme': theme, 'mobile-menu': () => document.body.classList.toggle('menu-open'), 'view-grid': () => { view = 'grid'; render(); }, 'view-list': () => { view = 'list'; render(); },
  'add-folder': async () => { if (!ready) return; const name = await ask('새 폴더 이름', section === 'folder' ? filter + '/' : ''); if (!name) return; if (name.split('/').some(invalidTitle)) return toast('폴더 이름에 \\ : * ? " < > | 문자를 쓰거나 점으로 시작할 수 없습니다.'); if (await attempt(async () => { await store.mkdir(name.normalize('NFC')); return true; })) go('folder', name.normalize('NFC')); },
  'note-fetch': () => { void store.bring(current()); updateLock(); },
  'editor-star': () => { const note = current(); void attempt(() => store.star(note)); $('#editor-star').textContent = note.star ? '★' : '☆'; },
  'delete-note': async () => { const note = current(); if (await attempt(async () => { await store.trash(note); return true; })) { currentId = null; $('#editor-dialog').close(); toast('휴지통으로 이동했습니다. 복원할 수 있습니다.'); } },
  'export-note': () => download(current().title + '.md', current().content, 'text/markdown;charset=utf-8'), 'import-notes': () => ready && $('#file-input').click(),
  'show-vault': () => bridge.showVault?.(), 'switch-vault': () => { $('#settings-dialog').close(); void showVaults(); }, 'vault-choose': () => switchVault(() => bridge.choose()), 'vault-convert': () => switchVault(() => bridge.convert()), 'vault-close': () => $('#vault-dialog').close(),
  'confirm-mine': confirmHere, 'confirm-claimed': () => confirmNotes([current()], '이 노트', { claimed: true }), 'correct-origin': correctHere, 'confirm-folder': confirmFolder, 'show-originals': showOriginals,
};
for (const [id, work] of Object.entries(actions)) listen('#' + id, 'click', work);
listen(document, 'click', async event => {
  const el = event.target.closest('button,[data-note]'); if (!el) return;
  const d = el.dataset;
  if (d.section) go(d.section);
  if (d.folder !== undefined) go('folder', d.folder);
  if (d.tag) { $('#editor-dialog').close(); go('tag', d.tag); }
  if (d.note) await openNote(d.note);
  if (d.searchNote) { $('#search-dialog').close(); await openNote(d.searchNote); }
  if (d.template) { $('#search-dialog').close(); await insertTemplate(d.template); }
  if (d.create) { $('#search-dialog').close(); await createNote(d.create); }
  if (d.close) $('#' + d.close).close(d.close === 'prompt-dialog' ? 'cancel' : undefined);
  if (d.more !== undefined) { shown += PAGE * 5; render(); }
  if (d.sort) { sort = d.sort; shown = PAGE; $$('[data-sort]').forEach(button => button.classList.toggle('selected', button === el)); render(); }
  if (d.mode) setMode(d.mode);
  if (d.kind !== undefined) { searchKind = d.kind; $$('#search-kinds button').forEach(button => button.classList.toggle('active', button === el)); search(); $('#global-search').focus(); }
  if (d.link) await openLink(d.link, { how: d.how, from: store.notes.find(note => note.id === d.from) });
  if (d.heading) showLine(Number(d.heading));
  if (d.command) { $('#search-dialog').close(); await run(d.command); }
  if (d.format) format(editor, d.format);
  if (d.vault) { if (ready && d.vault === store.root) $('#vault-dialog').close(); else await switchVault(() => bridge.use(d.vault)); }
  if (d.restore) await attempt(() => store.restore(store.notes.find(note => note.id === d.restore)));
  if (d.purge && await ask('영구 삭제하려면 “삭제”를 입력하세요') === '삭제') await attempt(() => store.purge(store.notes.find(note => note.id === d.purge)));
});
listen('#editor-dialog', 'close', async () => { if (current()) await commitTitle(); trail.back.length = trail.forward.length = 0; clearTimeout(lockTimer); if (!$('#editor-dialog').open) render(); });
// Escape first closes the search bar or suggestions inside the editor, not the whole note.
listen('#editor-dialog', 'cancel', event => { if ($('#note-content .cm-search, #note-content .cm-tooltip-autocomplete')) event.preventDefault(); });
listen('#vault-dialog', 'cancel', event => { if (!ready) event.preventDefault(); });
listen('#note-title', 'change', commitTitle);
listen('#origin-show', 'change', event => setShow(event.target.value));
// Pressing these must not move the caret out of the text or drop the selection.
for (const id of ['#paste-ask', '#confirm-mine', '#correct-origin', '#rewrite', '#add-recall']) listen(id, 'mousedown', event => { if (event.target.tagName !== 'INPUT') event.preventDefault(); });
listen('#note-title', 'keydown', event => { if (event.key === 'Enter' && !event.isComposing) { event.preventDefault(); editor.view.focus(); } });
listen('#note-folder', 'change', event => commitFolder(event.target.value));
listen('#preview', 'change', event => {
  const line = event.target.dataset.task; if (line === undefined) return;
  if (editor.readOnly) { event.target.checked = !event.target.checked; return; }
  const at = editor.view.state.doc.line(Number(line) + 1), box = at.text.search(/\[[ xX]\]/);
  editor.replace(at.from + box, at.from + box + 3, event.target.checked ? '[x]' : '[ ]', 'task');
});
// While Hangul is being composed, Enter and arrows belong to the input method.
const composing = event => event.isComposing || event.keyCode === 229;
listen('#global-search', 'input', search);
listen('#global-search', 'keydown', event => {
  if (composing(event)) return;
  if (event.key === 'Enter') { event.preventDefault(); (event.shiftKey && $('#search-results [data-create]') || $('#search-results .selected'))?.click(); }
  if (event.key === 'ArrowDown' || event.key === 'ArrowUp') { event.preventDefault(); moveSelection(event.key === 'ArrowDown' ? 1 : -1); }
});
listen('#note-graph', 'click', () => run('around'));
// Physical key codes, so the shortcuts also work with the Korean layout. Capturing runs before the editor's own keys.
document.addEventListener('keydown', event => {
  if (composing(event) && !event.metaKey && !event.ctrlKey) return;
  const mod = event.metaKey || event.ctrlKey, editing = $('#editor-dialog').open && !$$('dialog[open]').some(dialog => dialog.id !== 'editor-dialog');
  const combo = (mod ? 'mod+' : '') + (event.shiftKey ? 'shift+' : '') + (event.altKey ? 'alt+' : '') + event.code;
  const inText = { 'mod+KeyB': () => format(editor, 'bold'), 'mod+KeyI': () => format(editor, 'italic'), 'mod+Enter': () => format(editor, 'task') };
  const inEditor = { 'mod+KeyE': toggleMode, 'mod+alt+ArrowLeft': () => navigate('back', 'forward'), 'mod+alt+ArrowRight': () => navigate('forward', 'back') };
  const anywhere = { 'mod+KeyK': () => showSearch(), 'mod+KeyO': () => showSearch(), 'mod+shift+KeyF': () => showSearch(), 'mod+KeyP': () => showSearch('>'), 'mod+KeyN': () => run('new'), 'alt+KeyN': () => run('new'), 'mod+KeyG': () => run('graph'), 'mod+Comma': () => $('#settings-dialog').open || run('settings'), 'mod+KeyS': () => attempt(async () => { await commitTitle(); await store.flush(); }) };
  const action = (editing && editor.view.hasFocus && inText[combo]) || (editing && inEditor[combo]) || (ready && !$('#prompt-dialog').open && !$('#write-dialog').open && anywhere[combo]);
  if (!action) return;
  event.preventDefault(); event.stopPropagation(); if (['mod+KeyN', 'alt+KeyN', 'mod+KeyG'].includes(combo)) $('#search-dialog').close(); void action();
}, true);
listen('#file-input', 'change', async event => { const files = [...event.target.files]; event.target.value = ''; $('#settings-dialog').close(); await attempt(() => importFiles(files)); });
// Like Obsidian, save when the window loses focus, and look for changes when it comes back.
listen(window, 'blur', () => { if (ready) store.flush().catch(() => {}); });
listen(window, 'focus', () => { if (ready) bridge.refresh().catch(() => {}); });
listen(window, 'beforeunload', () => {
  const note = $('#editor-dialog').open ? current() : null;
  // The open note and the chosen folder belong to these notes only.
  sessionStorage.setItem('folio-ui', JSON.stringify(left ? { section: 'all', filter: '', sort, view } : { section, filter, sort, view, open: note?.path, mode: mode(), ...editor.selection }));
  if (ready && (store.hasUnsaved() || store.growthWaiting().length)) { store.writeJournal(); store.flush().catch(() => {}); }
});
const removeCloseListener = window.folioDesktop?.onCloseRequested(async () => { try { if (ready) { await commitTitle(); await store.leave(); } bridge.readyToClose(); } catch (error) { bridge.cancelClose(message(error)); } });
if (import.meta.hot) import.meta.hot.dispose(() => removeCloseListener?.());

// ── Start ──────────────────────────────────────────────────────────────────
try { document.body.classList.toggle('dark', localStorage.getItem('folio-theme') === 'dark'); setMode(localStorage.getItem('folio-mode'), false); setShow(localStorage.getItem('folio-show')); } catch { /* Defaults. */ }
let saved = null; try { saved = JSON.parse(sessionStorage.getItem('folio-ui')); } catch { /* First start. */ }
if (saved) ({ section, filter, sort, view } = saved);
$$('[data-sort]').forEach(button => button.classList.toggle('selected', button.dataset.sort === sort));
document.body.classList.toggle('desktop', desktop);
render();
try {
  if (!(await bridge.info()).vault) await showVaults();
  else {
    const recovered = await store.load(); ready = true;
    $('#vault b').textContent = store.name; $('#vault-path').textContent = desktop ? shortPath(store.root) : '이 브라우저의 저장 공간';
    render();
    const notice = sessionStorage.getItem('folio-notice'); sessionStorage.removeItem('folio-notice');
    const lines = [recovered && `저장이 끝나지 않았던 노트 ${recovered}개를 복구했습니다.`, ...told, notice].filter(Boolean);
    if (lines.length) toast(lines.join('\n'), 4000 + 3000 * lines.length);
    const open = saved?.open && store.byPath(saved.open); if (open) { setMode(saved.mode, false); await openNote(open.id, saved); }
  }
} catch (error) { ready = false; toast('노트를 불러오지 못했습니다. ' + message(error), 10_000); if (desktop) await showVaults(); }
if ('serviceWorker' in navigator) {
  if (import.meta.hot || desktop) navigator.serviceWorker.getRegistrations().then(list => { for (const item of list) if (item.active?.scriptURL.endsWith('/sw.js')) void item.unregister(); }).catch(() => {});
  else navigator.serviceWorker.register('./sw.js').catch(() => {});
}
