// The screens for own thoughts next to AI text (docs/growth.md). Rules live in growth.js, files in store.js.
import { fromRecord, LABELS, originOf, percentages, sentences, shares, slice, splice, toRecord } from './authorship/core.js';
import { localDay } from './core.js';
import { createEditor } from './editor.js';
import { aiPieces, answeredOn, countsAsOwn, daysBetween, dressed, entry, folded, foldingOff, insertion, INTERVALS, isClose, knowledge, monthly, parseIntervals, PER_DAY, questionFor, quoted, QUOTE_MAX, recalls, RESULTS, shownFor, sourceOf, sourcesIn, STATES, states, subjectAt, todays, typedText, veil } from './growth.js';
import { info } from './notes.js';
import { escapeHTML, markdown } from './markdown.js';
import { quickHash } from './shared/growth.js';

const $ = selector => document.querySelector(selector), esc = value => escapeHTML(String(value ?? '')).replaceAll("'", '&#39;');
const korean = day => { const [, month, date] = day.split('-').map(Number); return `${month}월 ${date}일`; };
const short = (text, length = 90) => { const line = text.replace(/\s+/g, ' ').trim(); return line.length > length ? line.slice(0, length) + '…' : line; };
const read = key => { try { return localStorage.getItem(key); } catch { return null; } };

/** `app` gives access to the rest of the page: store, editor, current(), active(), mode(), toast(), ask(), openNote(), createNote(), changed(). */
export function createGrowth(app) {
  const { store, editor, toast } = app, opened = new Set();
  let shownNote = null, writer = null, open = null, month = localDay().slice(0, 7);
  const marksOf = note => store.marksOf(note), entriesOf = note => store.growthOf(note);
  const allOff = () => read('folio-fold') === 'off', intervals = () => parseIntervals(read('folio-intervals') ?? '') ?? INTERVALS;
  const usable = note => { if (!note || note.deleted || !store.notes.includes(note)) return '노트를 찾을 수 없어 저장하지 않았습니다.'; if (note.readonly) return '이 노트에는 쓸 수 없습니다.'; return store.busyFor(note) ? '다른 앱에서 편집 중인 노트입니다. 입력이 멈춘 뒤 다시 눌러 주세요.' : ''; };

  // ── The open note ────────────────────────────────────────────────────────
  const partsOf = note => allOff() || foldingOff(entriesOf(note)) ? [] : folded(note.content, marksOf(note), entriesOf(note), opened);
  /** Brings folds, states and the two bars up to date. Returns what the reading view and the outline show. */
  function update(note) {
    if (note.id !== shownNote) { shownNote = note.id; opened.clear(); }
    const marks = marksOf(note), pieces = states(note.content, marks, entriesOf(note)), parts = partsOf(note), ai = pieces.length > 0;
    editor.layer(parts, pieces);
    $('#fold-bar').hidden = !parts.length;
    if (parts.length) $('#fold-text').textContent = `AI 글${parts.length > 1 ? ` ${parts.length}곳을` : '을'} 접어 두었습니다. 펼치기 전에 내 생각을 써 보세요.`;
    $('#rewrite').hidden = $('#check-label').hidden = !ai; $('#growth-bar').hidden = Boolean(note.readonly);
    showTarget();
    const shown = veil(note.content, marks, parts, text => `*접어 둔 AI 글 ${text.replace(/\s/g, '').length}자*`);
    return { text: shown.text, marks: dressed(shown.marks, parts.length ? states(shown.text, shown.marks, entriesOf(note)) : pieces), headings: info(parts.length ? { title: note.title, tags: note.tags, content: shown.text } : note).headings };
  }
  function unfold() { const note = app.current(); if (!note) return; for (const { mark } of aiPieces(note.content, marksOf(note))) opened.add(originOf(mark)); app.changed(); }
  /** AI text the person marked as such a moment ago was read already. */
  const seen = id => opened.add(id);
  function setFold(value) {
    if (value === 'all') { app.remember('folio-fold', 'off'); showSettings(); toast('모든 노트에서 AI 글을 접지 않습니다. 설정에서 다시 켤 수 있습니다.', 5000); app.changed(); }
    if (value === 'note') { void store.addGrowth(app.current(), [entry('fold', { value: 'off' })]); toast('이 노트의 AI 글은 접지 않습니다.', 5000, ['되돌리기', () => setFold('on')]); app.changed(); }
    if (value === 'on') { opened.clear(); void store.addGrowth(app.current(), [entry('fold', { value: 'on' })]); app.changed(); }
  }
  function toggleFold() {
    const note = app.current(); if (!note) return toast('먼저 노트를 여세요.');
    if (allOff()) return toast('설정에서 AI 글 접기가 꺼져 있습니다.');
    if (foldingOff(entriesOf(note)) || !partsOf(note).length) setFold('on'); else setFold('note');
  }

  /** What the buttons work on: the selection, the AI text at the caret, or all AI text of the note. */
  function target() {
    const note = app.current(); if (!note) return null;
    const marks = marksOf(note), pieces = aiPieces(note.content, marks), { from, to } = editor.selection; if (!pieces.length) return null;
    if (app.mode() !== 'preview' && from !== to) { const some = pieces.filter(piece => piece.from < to && piece.to > from); return { note, marks, scope: some.length ? 'selection' : 'none', pieces: some, from, to }; }
    const here = app.mode() !== 'preview' && !partsOf(note).length && pieces.find(piece => piece.from <= from && piece.to >= from);
    return here ? { note, marks, scope: 'block', pieces: pieces.filter(piece => piece.mark === here.mark) } : { note, marks, scope: 'all', pieces };
  }
  const reach = (piece, lines) => lines.length ? { from: piece.from + lines[0].from, to: piece.from + lines.at(-1).to } : {};
  /** Selected sentences of each piece. */
  const chosen = ({ note, pieces, from, to }) => pieces.map(piece => { const part = note.content.slice(piece.from, piece.to); return { ...piece, quote: sentences(part).filter(line => piece.from + line.from < to && piece.from + line.to > from).map(line => part.slice(line.from, line.to).trim()).join('\n'), ...reach(piece, sentences(part).filter(line => piece.from + line.from < to && piece.from + line.to > from)) }; }).filter(piece => piece.quote);
  function showTarget() {
    const at = target(), select = $('#check-state'); if (!at) return;
    $('#check-scope').textContent = { selection: '고른 AI 글', block: '이 AI 글', all: 'AI 글 전체', none: 'AI 글' }[at.scope]; select.disabled = at.scope === 'none';
    const all = states(at.note.content, at.marks, entriesOf(at.note)).filter(item => at.scope === 'all' || (at.scope === 'selection' ? item.from < at.to && item.to > at.from : at.pieces.some(piece => piece.mark === item.mark))).filter(item => /\S/.test(at.note.content.slice(item.from, item.to))), kinds = new Set(all.map(item => item.state));
    select.value = kinds.size === 1 ? [...kinds][0] : 'mixed';
  }
  function setState(state) {
    const at = target(); if (!at || at.scope === 'none' || !Object.hasOwn(STATES, state)) { showTarget(); return toast('확인 상태를 표시할 AI 글을 고르세요.'); }
    const { origins } = at.marks, items = at.scope === 'selection' ? chosen(at).flatMap(piece => { const source = sourceOf(piece.mark, origins); return source ? [entry('check', { sources: [source], state, quote: piece.quote })] : []; }) : [entry('check', { sources: sourcesIn(at.pieces, origins), state })];
    if (!items.length || !items[0].sources.length) { showTarget(); return toast('누가 쓴 글인지 자세한 기록이 없는 AI 글이라 표시할 수 없습니다.'); }
    void store.addGrowth(at.note, items); app.changed();
    toast(`${{ selection: '고른 AI 문장', block: '이 AI 글', all: 'AI 글 전체' }[at.scope]}: ${STATES[state]}`);
  }

  // ── Writing ──────────────────────────────────────────────────────────────
  // What is being written is kept on this device until it is in a note.
  const draftKey = () => 'folio-writing:' + store.root;
  const drafts = () => { try { return JSON.parse(localStorage.getItem(draftKey())) ?? {}; } catch { return {}; } };
  const setDraft = (key, value) => { const all = drafts(); if (value) all[key] = value; else delete all[key]; try { localStorage.setItem(draftKey(), JSON.stringify(all)); } catch { if (value) $('#write-note').textContent = '임시 보관을 하지 못했습니다. 저장할 때까지 창을 닫지 마세요.'; } };
  const ownValue = () => ({ text: writer.text, marks: writer.marks });
  const say = text => { $('#write-note').textContent = text; };
  function keep(text, marks) { if (!open?.key) return; setDraft(open.key, /\S/.test(text) ? { note: open.note.title, type: open.type, text, record: { ...toRecord(marks, text), text: undefined }, at: Date.now() } : null); }
  function actions(list) { $('#write-actions').replaceChildren(...list.map(([label, work, kind]) => { const button = document.createElement('button'); button.type = 'button'; button.textContent = label; if (kind) button.className = kind; button.addEventListener('click', work); return button; })); }
  const close = () => $('#write-dialog').close();
  /** `type`, `key` (of the draft), `title`, `hint`, `cover` (instead of the other text) and `buttons`; `value` shows finished text. */
  function show(next) {
    open = next; const dialog = $('#write-dialog'), draft = next.key && drafts()[next.key], restored = draft && fromRecord({ ...draft.record, text: draft.text });
    if (!dialog.open) dialog.showModal();
    writer ??= createEditor($('#write-content'), { label: '내 글 쓰기', tabs: false, hint: '여기에 쓰세요.', suggest: app.suggest, onOpenLink() {}, onChange: (text, marks) => keep(text, marks), onPaste: () => say(`붙여넣은 글은 출처 모름으로 저장합니다.${open?.type === 'rewrite' ? ' 내 지식에는 직접 입력한 글만 들어갑니다.' : ''}`) });
    const value = next.value ?? (restored ? { text: draft.text, marks: restored } : { text: '', marks: { runs: [], origins: {} } });
    writer.show(value.text, value.marks, { from: value.text.length }); writer.setReadOnly(Boolean(next.value));
    $('#write-title').textContent = next.title; $('#write-hint').textContent = next.hint ?? ''; $('#write-hint').hidden = !next.hint; say(restored ? '쓰던 글을 이어서 씁니다.' : '');
    other(next.cover === undefined ? null : { label: next.otherLabel, cover: next.cover }); $('#write-keep').hidden = true; actions(next.buttons);
    if (!next.value) writer.view.focus();
  }
  function other(value) {
    const box = $('#write-other'); box.hidden = !value; $('#write-columns').classList.toggle('single', !value); if (!value) return;
    $('#write-other-label').textContent = value.label; $('#write-other-text').className = value.cover ? 'covered' : 'markdown';
    if (value.cover) $('#write-other-text').textContent = value.cover; else $('#write-other-text').innerHTML = value.html;
  }
  /** Both texts next to each other. Nothing can be changed here any more. */
  function reveal(label, html) { writer.setReadOnly(true); other({ label, html }); $('#write-other').focus(); }
  /** Text of a note with the marks it has everywhere else: who wrote it, and the state of AI text. */
  // Another note in it is only a link: its AI text may be unchecked.
  const marked = (note, text, marks) => markdown(text, { lookup: app.lookup, embeds: false, marks: marks && dressed(marks, states(text, marks, entriesOf(note))) });
  /** Several parts of a note as one text. */
  function excerpt(note, parts) {
    const marks = marksOf(note), texts = parts.map(part => note.content.slice(part.from, part.to)), runs = splice([], [{ from: 0, to: 0, runs: parts.flatMap((part, i) => [...(i ? [[2, 'm']] : []), ...slice(marks.runs, part.from, part.to)]) }]);
    return { text: texts.join('\n\n'), marks: { runs, origins: marks.origins } };
  }
  const changeButton = (note, subject) => ['생각이 바뀌었어요', () => change(note, subject)];
  /** Puts the text into the note. Returns false, and keeps everything as it is, if that is not possible now. */
  function put(type, { subject, result, data = {} }) {
    const { note, key } = open, value = ownValue(), problem = usable(note);
    if (problem) { say(problem + ' 쓰던 글은 그대로 있습니다.'); return false; }
    const item = entry(type, { subject, ...data }), edit = insertion(note, type, item.id, value, { subject, day: item.day, result }, item.time), { from, insert, runs, origins } = edit, next = note.content.slice(0, from) + insert + note.content.slice(from);
    if (note === app.current() && $('#editor-dialog').open) editor.replace(from, from, insert, { kind: 'own', runs, origins });
    else { const marks = marksOf(note); store.edit(note, next, { runs: splice(marks.runs, [{ from, to: from, runs }]), origins: { ...marks.origins, ...origins } }); }
    if (note.content !== next) { say('노트에 넣지 못했습니다. 쓰던 글은 그대로 있습니다.'); return false; }
    const counts = type !== 'rewrite' || countsAsOwn(value); open.saved = true; if (counts) void store.addGrowth(note, [item]);
    clearDraft(note, key);
    app.changed(); return { item, counts };
  }
  /** Until the note is on the disk the draft is the only other copy. Another program can hold that up for long. */
  function clearDraft(note, key) {
    const kept = drafts()[key]?.at; if (!kept) return;
    const look = () => { if (drafts()[key]?.at !== kept || !store.notes.includes(note)) return; if (store.isDirty(note)) setTimeout(look, 2000); else setDraft(key, null); }; store.flush().then(look, look);
  }
  const nothing = () => !/\S/.test(writer.text) && (say('먼저 내용을 써 주세요.'), writer.view.focus(), true);

  function thought() {
    const note = app.current(), marks = note && marksOf(note), parts = note ? partsOf(note) : []; if (!parts.length) return toast('접어 둔 AI 글이 없습니다.');
    const pieces = aiPieces(note.content, marks).filter(piece => parts.some(part => piece.from < part.to && piece.to > part.from)), sources = sourcesIn(pieces, marks.origins), about = new Set(parts.map(part => subjectAt(note, marks, entriesOf(note), part.from))), subject = about.size === 1 ? [...about][0] : note.title;
    const ai = excerpt(note, parts);
    const save = () => {
      if (nothing()) return;
      if (!put('thought', { subject, data: { sources } })) return;
      for (const { id } of sources) opened.add(id); app.changed();
      reveal('AI 글', marked(note, ai.text, ai.marks)); say('내 생각을 노트에 저장했습니다.'); actions([changeButton(note, subject), ['닫기', close, 'primary']]);
    };
    show({ type: 'thought', note, key: 'thought:' + sources.map(source => source.id).join(), title: '내 생각 먼저', hint: subject, otherLabel: 'AI 글', cover: '내 생각을 저장하면 AI 글이 여기에 보입니다.', submit: save, buttons: [['그냥 펼치기', () => { close(); unfold(); }], ['저장하고 AI 글 보기', save, 'primary']] });
  }
  function rewrite() {
    const at = target(); if (!at || at.scope === 'none') return toast('내 말로 다시 쓸 AI 글을 고르세요.');
    const { note, marks } = at, problem = usable(note); if (problem) return toast(problem);
    const parts = (at.scope === 'selection' ? chosen(at) : at.pieces).filter(part => /\S/.test(note.content.slice(part.from, part.to))), ai = excerpt(note, parts), quote = ai.text.trim(), sources = sourcesIn(at.pieces, marks.origins);
    if (!sources.length || !quote) return toast('누가 쓴 글인지 자세한 기록이 없는 AI 글이라 연결할 수 없습니다.');
    explain({ note, ai, quote, sources, subject: subjectAt(note, marks, entriesOf(note), at.pieces[0].from) });
  }
  /** `replaces` is the id of an earlier version that this one takes the place of in the list. */
  function explain({ note, ai, quote, sources, subject, replaces }) {
    const save = () => {
      if (nothing()) return;
      const close = isClose(typedText(ownValue()), quote), done = put('rewrite', { subject, data: { sources, quote: quote.slice(0, QUOTE_MAX), close, ...(replaces ? { replaces } : {}) } }); if (!done) return;
      reveal('AI 글', marked(note, ai.text, ai.marks)); actions([changeButton(note, subject), ['닫기', () => $('#write-dialog').close(), 'primary']]);
      say(!done.counts ? '노트에 저장했습니다. 직접 입력한 글이 거의 없어 내 지식으로 기록하지는 않았습니다.' : close ? '내 지식으로 저장했습니다. AI 글과 표현이 거의 같습니다.' : '내 지식으로 저장했습니다.');
    };
    show({ type: 'rewrite', note, key: `rewrite:${replaces ?? sources.map(source => source.id).join()}:${quickHash(quote)}`, title: '내 말로 다시 쓰기', hint: `${subject} — 기억나는 대로 설명해 보세요.`, otherLabel: 'AI 글', cover: '다 쓰면 AI 글이 여기에 보입니다.', submit: save, buttons: [['저장하고 비교하기', save, 'primary']] });
  }
  function change(note = app.current(), subject = note && subjectAt(note, marksOf(note), entriesOf(note), app.mode() === 'preview' ? 0 : editor.selection.from)) {
    if (!note) return toast('먼저 노트를 여세요.');
    const save = () => { if (nothing()) return; if (put('change', { subject })) { close(); toast('바뀐 생각을 노트에 저장했습니다.'); } };
    show({ type: 'change', note, key: `change:${note.path}:${subject}`, title: '바뀐 생각', hint: `${subject} — 지금은 어떻게 생각하나요?`, submit: save, buttons: [['노트에 저장', save, 'primary']] });
  }

  // ── Recall ───────────────────────────────────────────────────────────────
  async function addRecall() {
    const note = app.current(), problem = note ? usable(note) : '먼저 노트를 여세요.'; if (problem) return toast(problem);
    const marks = marksOf(note), entries = entriesOf(note), { from, to } = editor.selection, quote = app.mode() === 'preview' ? '' : note.content.slice(from, to).trim();
    if (quote.length > QUOTE_MAX) return toast(`한 번에 ${QUOTE_MAX.toLocaleString()}자까지 고를 수 있습니다.`);
    const at = quote ? from + note.content.slice(from, to).indexOf(quote) : 0, item = { sources: sourcesIn(aiPieces(note.content, marks, at, at + quote.length), marks.origins), ...(quote ? { quote } : {}) };
    if (quote && states(note.content, marks, entries).some(piece => piece.state !== 'checked' && piece.from < at + quote.length && piece.to > at)) return toast('확인하지 않았거나 틀린 AI 글이 들어 있습니다. 출처를 확인한 뒤 등록하세요.', 5000);
    if (!quote && !shownFor(note, marks, entries, item)) return toast('확인한 글이 없어 등록하지 않았습니다. AI 글은 출처를 확인한 뒤 등록하세요.', 5000);
    const known = recalls(entries, intervals()).find(one => (one.item.quote ?? '') === quote); if (known) return toast(`이미 등록했습니다. ${korean(known.due)}부터 묻습니다.`);
    const subject = subjectAt(note, marks, entries, at), question = await app.ask('나중에 물어볼 질문', questionFor(subject)); if (question === null) return;
    const added = entry('recall', { ...item, sources: quote ? item.sources : [], subject, question: question || questionFor(subject) }); void store.addGrowth(note, [added]);
    toast(`${korean(recalls([added], intervals())[0].due)}에 돌아보기에서 묻습니다.`, 6000, ['취소', () => { void store.addGrowth(note, [entry('stop', { recall: added.id })]); }]);
  }
  const everything = () => app.active().filter(note => !note.readonly && entriesOf(note).length).map(note => ({ note, entries: entriesOf(note) }));
  const listed = () => everything().flatMap(({ note, entries }) => recalls(entries, intervals()).map(one => ({ note, ...one })));
  function today(list = listed(), day = localDay()) { const due = list.filter(one => one.due <= day || one.answers.at(-1)?.day === day); return todays(due.filter(({ note, item, due: when }) => when > day || shownFor(note, marksOf(note), entriesOf(note), item)), day, PER_DAY, everything().reduce((sum, { entries }) => sum + answeredOn(entries, day), 0)); }
  function answer({ note, item }) {
    const subject = String(item.subject ?? note.title);
    const seeNote = () => {
      const seen = store.notes.includes(note) && shownFor(note, marksOf(note), entriesOf(note), item); if (!seen) return say('지금은 이 글을 물을 수 없습니다. 노트가 바뀌었거나 AI 글을 다시 확인해야 합니다.');
      const wrote = /\S/.test(writer.text); reveal('노트에 있는 글', marked(note, seen.text, seen.marks));
      say([seen.gone ? '이 글은 노트에서 지워졌습니다. 등록할 때의 글입니다.' : seen.changed ? '등록한 뒤 노트의 글이 바뀌었습니다.' : '', seen.left ? `확인하지 않았거나 틀린 AI 글 ${seen.left}곳은 뺐습니다.` : '', '기억한 것과 맞았나요?'].filter(Boolean).join(' '));
      $('#write-keep').hidden = !wrote; $('#write-keep input').checked = true;
      actions(Object.entries(RESULTS).map(([result, label]) => [label, () => {
        if (wrote && $('#write-keep input').checked) { if (!put('answer', { subject, result, data: { recall: item.id, result } })) return; }
        else { void store.addGrowth(note, [entry('answer', { recall: item.id, result, subject })]); open.saved = true; setDraft(open.key, null); }
        const next = recalls(entriesOf(note), intervals()).find(one => one.item.id === item.id); $('#write-keep').hidden = true; app.changed();
        say(next ? `${korean(next.due)}에 다시 묻습니다.` : ''); actions([changeButton(note, subject), ['닫기', close, 'primary']]); $('#write-actions .primary').focus();
      }]));
    };
    show({ type: 'answer', note, key: 'answer:' + item.id, title: String(item.question ?? questionFor(subject)), hint: '노트를 보기 전에 먼저 써 보세요.', otherLabel: '노트에 있는 글', cover: '답을 쓴 뒤 노트의 글을 볼 수 있습니다.', submit: () => nothing() || seeNote(), buttons: [['떠오르지 않아요', seeNote], ['다 썼어요', () => nothing() || seeNote(), 'primary']] });
  }

  // ── 돌아보기 ─────────────────────────────────────────────────────────────
  function render(box) {
    const all = everything(), list = listed(), day = localDay(), due = today(list, day), own = all.flatMap(({ note, entries }) => knowledge(note, marksOf(note), entries)).sort((a, b) => a.item.time < b.item.time ? 1 : -1), kept = Object.entries(drafts());
    const row = (main, side, buttons) => `<li><div><p>${main}</p><small>${side}</small></div><div class="row-buttons">${buttons}</div></li>`, link = (note, text = note.title) => `<button class="text-link" data-note="${note.id}">${esc(text)}</button>`, group = (title, inner, id) => `<section aria-labelledby="${id}"><h2 id="${id}">${title}</h2>${inner}</section>`;
    const asked = due.map((one, i) => row(esc(one.item.question ?? questionFor(one.note.title)), `${esc(one.note.title)} · ${daysBetween(one.last, day)}일 전에 ${one.answers.length ? '떠올림' : '등록'}`, `<button class="primary" data-answer-recall="${i}">답 쓰기</button>`)).join('');
    const { gaps, asked: count, rewritten, changed } = monthly(all, month), [year, number] = month.split('-').map(Number);
    const total = { count: { m: 0, a: 0, q: 0, u: 0 }, total: 0 }; for (const note of app.active()) if (!note.readonly && localDay(new Date(note.updated)).startsWith(month)) { const one = shares(note.content, marksOf(note).runs); total.total += one.total; for (const kind of Object.keys(total.count)) total.count[kind] += one.count[kind]; }
    const parts = percentages(total), subjects = items => items.length ? `<ul class="plain">${items.slice(0, 50).map(({ note, item }) => `<li>${link(note, item.subject || note.title)} <small>${korean(item.day)}</small></li>`).join('')}</ul>` : '<p class="quiet">없습니다.</p>';
    box.innerHTML = [
      app.incomplete() ? `<p class="quiet" data-away>${app.incomplete()}</p>` : '',
      group('오늘의 질문', due.length ? `<ul class="rows">${asked}</ul>` : '<p class="quiet">오늘은 물어볼 것이 없습니다. 노트에서 <b>다시 떠올리기에 추가</b>를 누르면 며칠 뒤 여기에 나옵니다.</p>', 'growth-today'),
      kept.length ? group('쓰다 만 글', `<ul class="rows">${kept.map(([key, draft]) => row(esc(short(draft.text)), `${esc(draft.note)} · 아직 노트에 저장하지 않았습니다`, `<button data-draft-note="${esc(key)}">새 노트로 저장</button><button data-draft-drop="${esc(key)}">지우기</button>`)).join('')}</ul>`, 'growth-drafts') : '',
      group('내 지식', own.length ? `<ul class="rows">${own.slice(0, 20).map((one, i) => row(esc(short(one.text)), `${link(one.note, one.item.subject || one.note.title)} · ${korean(one.item.day)}${one.item.close === true ? ' · AI 글과 표현이 거의 같음' : ''}`, `${one.item.close === true ? `<button data-again="${i}" aria-label="${esc(one.item.subject || one.note.title)} 다시 써 보기">다시 써 보기</button>` : ''}<button data-compare="${i}">AI 글과 나란히 보기</button>`)).join('')}</ul>${own.length > 20 ? `<p class="quiet">최근 20개를 보여 줍니다.</p>` : ''}` : '<p class="quiet">AI 글을 내 말로 다시 쓰면 여기에 모입니다.</p>', 'growth-own'),
      group(`<span>월간 기록</span><span class="month"><button data-month="-1" aria-label="이전 달">‹</button><span aria-live="polite">${year}년 ${number}월</span><button data-month="1" aria-label="다음 달" ${month >= day.slice(0, 7) ? 'disabled' : ''}>›</button></span>`, `
        <h3>다시 떠올린 것</h3>${count ? `<table><thead><tr><th scope="col">지난번 이후</th><th scope="col">맞음</th><th scope="col">일부만</th><th scope="col">다름</th></tr></thead><tbody>${gaps.map(gap => `<tr><th scope="row">${gap.name}</th><td>${gap.right}</td><td>${gap.partly}</td><td>${gap.wrong}</td></tr>`).join('')}</tbody></table>` : '<p class="quiet">없습니다.</p>'}
        <h3>내 말로 다시 쓴 것</h3>${subjects(rewritten)}<h3>생각이 바뀐 주제</h3>${subjects(changed)}
        <h3>글의 출처</h3>${total.total ? `<p class="month-shares">${['m', 'a', 'q', 'u'].filter(kind => parts[kind]).map(kind => `<span class="share share-${kind}"><i></i>${LABELS[kind]} ${parts[kind]}%</span>`).join('')}</p>` : '<p class="quiet">없습니다.</p>'}<p class="quiet">마지막으로 고친 때가 이 달인 노트의 지금 글입니다. 누가 썼는지를 나타내며 능력을 나타내는 점수가 아닙니다.</p>`, 'growth-month'),
      list.length ? `<details><summary>다시 떠올리기에 등록한 글 ${list.length}개</summary><ul class="rows">${list.map((one, i) => row(esc(one.item.question ?? ''), `${link(one.note)} · ${shownFor(one.note, marksOf(one.note), entriesOf(one.note), one.item) ? korean(one.due) + '부터' : 'AI 글을 확인할 때까지 묻지 않습니다'}`, `<button data-stop="${i}" aria-label="${esc(one.item.question ?? '')} 그만 묻기">그만 묻기</button>`)).join('')}</ul></details>` : '',
    ].join('');
    box.onclick = event => {
      const data = event.target.closest('button')?.dataset; if (!data) return;
      if (data.answerRecall) answer(due[data.answerRecall]);
      if (data.compare) { const { note, item, text } = own[data.compare], quote = String(item.quote ?? ''); show({ title: '내 지식', hint: item.subject, value: { text, marks: { runs: [[text.length, 'm']], origins: {} } }, buttons: [['닫기', close, 'primary']] }); other({ label: '원래 AI 글', html: marked(note, quote, quoted(quote, marksOf(note), item.sources)) }); $('#write-actions .primary').focus(); }
      if (data.again) { const { note, item } = own[data.again], quote = String(item.quote ?? ''), problem = usable(note); if (problem) toast(problem); else explain({ note, ai: { text: quote, marks: quoted(quote, marksOf(note), item.sources) }, quote, sources: item.sources ?? [], subject: item.subject || note.title, replaces: item.id }); }
      if (data.month) { const next = new Date(year, number - 1 + Number(data.month), 1); month = localDay(next).slice(0, 7); render(box); box.querySelector(`[data-month="${data.month}"]:not(:disabled), [data-month="-1"]`)?.focus(); }
      if (data.stop) { const { note, item } = list[data.stop]; void store.addGrowth(note, [entry('stop', { recall: item.id })]); render(box); toast('이 질문은 더 묻지 않습니다. 노트는 그대로입니다.'); }
      if (data.draftNote) { const draft = drafts()[data.draftNote], marks = fromRecord({ ...draft.record, text: draft.text }); void app.createNote(`${draft.note} - 쓰다 만 글`, draft.text, marks ?? undefined).then(note => { if (note) setDraft(data.draftNote, null); }); }
      if (data.draftDrop) { const draft = drafts()[data.draftDrop]; setDraft(data.draftDrop, null); render(box); toast('쓰다 만 글을 지웠습니다.', 10_000, ['되돌리기', () => { setDraft(data.draftDrop, draft); render(box); }]); }
    };
  }
  function showSettings() { $('#fold-setting').textContent = allOff() ? '켜기' : '끄기'; $('#fold-setting').setAttribute('aria-label', `AI 글 접어 두기 ${allOff() ? '켜기' : '끄기'}`); $('#interval-setting').value = intervals().join(', '); }

  // ── Events ───────────────────────────────────────────────────────────────
  $('#fold-think').addEventListener('click', thought); $('#fold-open').addEventListener('click', () => { unfold(); editor.view.focus(); });
  $('#fold-choice').addEventListener('change', event => { setFold(event.target.value); event.target.value = 'on'; });
  $('#check-state').addEventListener('change', event => setState(event.target.value));
  $('#rewrite').addEventListener('click', rewrite); $('#add-recall').addEventListener('click', addRecall);
  $('#fold-setting').addEventListener('click', () => { app.remember('folio-fold', allOff() ? 'on' : 'off'); showSettings(); if (app.current()) app.changed(); });
  $('#interval-setting').addEventListener('change', event => { const list = parseIntervals(event.target.value); if (list) app.remember('folio-intervals', list.join(', ')); else toast('1 이상의 날수를 작은 것부터 쉼표로 나눠 써 주세요. 예: 3, 7, 21'); showSettings(); });
  const dialog = $('#write-dialog');
  dialog.addEventListener('cancel', event => { if (dialog.querySelector('.cm-search, .cm-tooltip-autocomplete')) event.preventDefault(); });
  dialog.addEventListener('close', () => { const left = open?.key && drafts()[open.key]; if (left && !open.saved) toast('쓰던 글은 이 기기에 남아 있습니다. 같은 곳에서 이어 쓸 수 있습니다.', 5000); open = null; app.closed(); if ($('#editor-dialog').open && !document.activeElement?.matches('#editor-dialog *')) editor.view.focus(); });
  dialog.addEventListener('keydown', event => { if (event.code === 'Enter' && (event.metaKey || event.ctrlKey) && !writer.readOnly) { event.preventDefault(); open?.submit?.(); } });
  showSettings();
  return { update, unfold, thought, setState, seen, showTarget, toggleFold, rewrite, addRecall, change: () => change(), render, today: () => today().length };
}
