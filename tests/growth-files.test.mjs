import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import test from 'node:test';
import { entry } from '../growth.js';
import { mergeGrowth, quickHash } from '../shared/growth.js';
import { webBridge } from '../web-bridge.js';
import { NoteStore } from '../store.js';
import { openStore, sleep, tempFolder, until } from './helpers.mjs';

const read = (root, name) => JSON.parse(fs.readFileSync(path.join(root, '.folio/growth', name), 'utf8')), ids = value => value.entries.map(item => item.id).sort();
const QUOTE = '기압이 낮아지면 물이 더 일찍 끓는다고 배웠다.';
function folder(t, notes) { const root = tempFolder(t); for (const [name, text] of Object.entries(notes)) { fs.mkdirSync(path.dirname(path.join(root, name)), { recursive: true }); fs.writeFileSync(path.join(root, name), text); } return root; }

test('entries follow a note through rename, move, trash and restore, and the note itself stays the same', async t => {
  const root = folder(t, { '업무/회의.md': '글 ' + QUOTE }), { store, note, errors } = await openStore(t, root), one = entry('recall', { quote: QUOTE });
  await store.addGrowth(note('회의'), [one]); assert.deepEqual(ids(read(root, '업무/회의.json')), [one.id]); assert.equal(fs.readFileSync(path.join(root, '업무/회의.md'), 'utf8'), '글 ' + QUOTE);
  await store.move(note('회의'), { title: '결정', folder: '보관' }); assert.deepEqual(ids(read(root, '보관/결정.json')), [one.id]); assert.ok(!fs.existsSync(path.join(root, '.folio/growth/업무/회의.json')));
  await store.move(note('결정'), { title: '결정 A' }); await store.move(note('결정 A'), { title: '결정 a' }); assert.deepEqual(store.growthOf(note('결정 a')), [one]); assert.deepEqual(ids(read(root, '보관/결정 a.json')), [one.id]);
  await store.trash(note('결정 a')); assert.equal(fs.existsSync(path.join(root, '.folio/growth/보관/결정 a.json')), false);
  const back = await store.restore(store.notes.find(item => item.deleted)); assert.deepEqual(store.growthOf(back), [one]); assert.deepEqual(ids(read(root, '보관/결정 a.json')), [one.id]); assert.deepEqual(errors, []);
});

test('a rename in another program is followed while Folio is open, and found again when it was closed', async t => {
  const root = folder(t, { '가.md': QUOTE, '나.md': '다른 글입니다' }), first = await openStore(t, root), one = entry('recall', { quote: QUOTE }), two = entry('recall', {});
  await first.store.addGrowth(first.note('가'), [one]); await first.store.addGrowth(first.note('나'), [two]);
  fs.renameSync(path.join(root, '가.md'), path.join(root, '가2.md')); assert.ok(await until(() => fs.existsSync(path.join(root, '.folio/growth/가2.json')))); assert.ok(await until(() => first.note('가2') && first.store.growthOf(first.note('가2')).length === 1));
  await first.vault.close();
  fs.renameSync(path.join(root, '가2.md'), path.join(root, '셋.md')); fs.renameSync(path.join(root, '나.md'), path.join(root, '넷.md'));
  const second = await openStore(t, root); assert.deepEqual(second.store.growthOf(second.note('셋')), [one]); assert.deepEqual(second.store.growthOf(second.note('넷')), [two]); assert.deepEqual(fs.readdirSync(path.join(root, '.folio/growth')).sort(), ['넷.json', '셋.json'].sort((a, b) => a < b ? -1 : 1));
});

test('when two notes could be meant, nothing is moved and nothing is lost', async t => {
  const root = folder(t, { '가.md': QUOTE }), first = await openStore(t, root), one = entry('recall', { quote: QUOTE }); await first.store.addGrowth(first.note('가'), [one]); await first.vault.close();
  fs.renameSync(path.join(root, '가.md'), path.join(root, '나.md')); fs.copyFileSync(path.join(root, '나.md'), path.join(root, '다.md'));
  const { store, note } = await openStore(t, root); assert.equal(store.growthOf(note('나')).length + store.growthOf(note('다')).length, 0); assert.deepEqual(ids(read(root, '가.json')), [one.id]);
});

test('a new note under the name of a deleted one does not get its entries; the same note coming back does', async t => {
  const root = folder(t, { '제목.md': QUOTE }), { store, note } = await openStore(t, root), one = entry('recall', { quote: QUOTE }); await store.addGrowth(note('제목'), [one]);
  fs.renameSync(path.join(root, '제목.md'), path.join(root, 'x.txt')); assert.ok(await until(() => !note('제목'))); fs.renameSync(path.join(root, 'x.txt'), path.join(root, '제목.md')); assert.ok(await until(() => note('제목') && store.growthOf(note('제목')).length === 1), 'came back');
  fs.rmSync(path.join(root, '제목.md')); assert.ok(await until(() => !note('제목'))); fs.writeFileSync(path.join(root, '제목.md'), '전혀 다른 노트의 글'); assert.ok(await until(() => note('제목'))); await store.enqueue(() => {}); assert.deepEqual(store.growthOf(note('제목')), []);
  assert.ok(fs.readdirSync(path.join(root, '.folio/growth')).some(name => /^제목~before-/.test(name.normalize('NFC'))));
  fs.rmSync(path.join(root, '제목.md')); assert.ok(await until(() => !note('제목'))); fs.mkdirSync(path.join(root, '.folio/growth'), { recursive: true }); fs.writeFileSync(path.join(root, '.folio/growth/제목.json'), JSON.stringify({ version: 1, seen: {}, entries: [one] }));
  const made = await store.create('', '제목', '앱에서 만든 새 노트'); await store.addGrowth(made, [entry('fold', { value: 'off' })]); assert.equal(store.growthOf(made).length, 1); assert.equal(read(root, '제목.json').entries.length, 1);
});

test('a damaged file and one from a newer version are neither read nor replaced', async t => {
  const root = folder(t, { '가.md': '글', '나.md': '글 둘' }); fs.mkdirSync(path.join(root, '.folio/growth'), { recursive: true }); const bad = { '가.json': '{"version":1,', '나.json': '{"version":2,"entries":[],"more":1}' };
  for (const [name, text] of Object.entries(bad)) fs.writeFileSync(path.join(root, '.folio/growth', name), text);
  const { store, note, notices } = await openStore(t, root); await store.addGrowth(note('가'), [entry('recall')]); await store.addGrowth(note('나'), [entry('recall')]); store.edit(note('가'), '글을 더 씀'); await store.flush();
  for (const [name, text] of Object.entries(bad)) assert.equal(fs.readFileSync(path.join(root, '.folio/growth', name), 'utf8'), text); assert.equal(notices.length, 1); assert.equal(fs.readFileSync(path.join(root, '가.md'), 'utf8'), '글을 더 씀');
});

test('two open apps keep the entries of both', async t => {
  const root = folder(t, { '가.md': QUOTE }), a = await openStore(t, root), b = await openStore(t, root), all = [];
  for (let i = 0; i < 40; i++) { const x = entry('recall', { n: i }), y = entry('answer', { n: i }); all.push(x.id, y.id); await Promise.all([a.store.addGrowth(a.note('가'), [x]), b.store.addGrowth(b.note('가'), [y])]); if (i % 7 === 0) await sleep(20); }
  assert.ok(await until(() => a.store.growthOf(a.note('가')).length === 80 && b.store.growthOf(b.note('가')).length === 80)); assert.deepEqual(ids(read(root, '가.json')), all.sort());
});

test('two programs that write the same file at the same moment lose nothing', async t => {
  const root = folder(t, { '가.md': QUOTE }), script = `
    import { FolderVault } from ${JSON.stringify(new URL('../desktop/folder-vault.mjs', import.meta.url).href)}; import { mergeGrowth } from ${JSON.stringify(new URL('../shared/growth.js', import.meta.url).href)};
    const [, root, name] = process.argv, vault = new FolderVault(root); let mine = { version: 1, seen: {}, entries: [] };
    for (let i = 0; i < 300; i++) { mine = mergeGrowth(mine, { version: 1, seen: {}, entries: [{ id: name + i, type: 'recall', time: '2026-12-01' }] }); const { growth } = vault.saveGrowth('가.md', mine); mine = mergeGrowth(mine, growth); }
    process.stdout.write(JSON.stringify(mine));`;
  const run = name => new Promise((done, fail) => { const child = spawn(process.execPath, ['--input-type=module', '-e', script, root, name]); let out = '', err = ''; child.stdout.on('data', data => { out += data; }); child.stderr.on('data', data => { err += data; }); child.on('close', code => code ? fail(new Error(err)) : done(JSON.parse(out))); });
  const [a, b] = await Promise.all([run('a'), run('b')]); assert.equal(mergeGrowth(a, b).entries.length, 600);
  // Whoever notices that something is missing writes it again; see NoteStore.absorbGrowth.
  const { store, note } = await openStore(t, root); store.absorbGrowth(note('가'), a); store.absorbGrowth(note('가'), b); await store.enqueue(() => {}); assert.equal(read(root, '가.json').entries.length, 600);
});

test('links inside .folio are refused', async t => {
  const root = folder(t, { '가.md': QUOTE }), outside = tempFolder(t); fs.mkdirSync(path.join(root, '.folio')); const { store, note, vault } = await openStore(t, root); fs.rmSync(path.join(root, '.folio/growth'), { recursive: true, force: true }); fs.symlinkSync(outside, path.join(root, '.folio/growth'));
  await store.addGrowth(note('가'), [entry('recall')]); assert.deepEqual(fs.readdirSync(outside), []); await vault.close(); await assert.rejects(openStore(t, root), /바로가기/);
});

test('AI text that only the note itself declares keeps its id, so that a check still holds after a restart', async t => {
  const root = folder(t, { '가.md': '---\nauthorship: ai\n---\n' + QUOTE }), first = await openStore(t, root), n = first.note('가'), { runs, origins } = first.store.marksOf(n), id = Object.keys(origins)[0]; assert.ok(runs.length);
  await first.store.addGrowth(n, [entry('check', { sources: [{ id, key: '' }], state: 'checked' })]); await first.store.flush(); await first.vault.close();
  const second = await openStore(t, root); assert.ok(second.store.marksOf(second.note('가')).origins[id]); assert.equal(fs.readFileSync(path.join(root, '가.md'), 'utf8'), '---\nauthorship: ai\n---\n' + QUOTE);
});

test('the browser keeps entries too, through rename, trash and two tabs', async () => {
  const data = new Map(), storage = { getItem: key => data.get(key) ?? null, setItem: (key, value) => data.set(key, value) }, listeners = [], target = { addEventListener: (_name, work) => listeners.push(work) };
  const make = async () => { const store = new NoteStore(webBridge(storage, target)); await store.load(); return store; }, a = await make(), note = await a.create('', '가', QUOTE), b = await make(), x = entry('recall'), y = entry('recall');
  await a.addGrowth(note, [x]); await b.addGrowth(b.notes[0], [y]); listeners.forEach(work => work({ key: 'folio-files-v1' })); await Promise.all([a.enqueue(() => {}), b.enqueue(() => {})]); assert.equal(a.growthOf(note).length, 2); assert.equal(b.growthOf(b.notes[0]).length, 2);
  await a.move(note, { title: '나' }); await a.trash(note); await a.restore(a.notes[0]); const c = await make(); assert.deepEqual(c.growthOf(c.notes[0]).map(item => item.id).sort(), [x.id, y.id].sort()); for (const store of [a, b, c]) store.stopTimers();
});

test('questions stay with a deleted note, and do not move to another one with the same AI text', async t => {
  const ai = '---\nauthorship: ai\n---\n' + QUOTE, root = folder(t, { '원래.md': ai + '\n원래 노트의 끝', '다른.md': ai + '\n다른 노트의 끝' }), first = await openStore(t, root), n = first.note('원래'), source = Object.keys(first.store.marksOf(n).origins)[0], list = [entry('recall', { quote: QUOTE, sources: [{ id: source, key: '' }] }), entry('check', { sources: [{ id: source, key: '' }], state: 'checked' })];
  await first.store.addGrowth(n, list); await first.store.flush(); await first.vault.close(); const file = path.join(root, '원래.md'), text = fs.readFileSync(file, 'utf8'); fs.rmSync(file);
  const second = await openStore(t, root); assert.deepEqual(second.store.growthOf(second.note('다른')), []); assert.ok(fs.existsSync(path.join(root, '.folio/growth/원래.json')));
  fs.writeFileSync(file, text); assert.ok(await until(() => second.note('원래') && second.store.growthOf(second.note('원래')).length === 2)); assert.deepEqual(second.store.growthOf(second.note('다른')), []);
});

for (const [clock, now] of [['a real clock', null], ['a clock that stands still', (start, _edited) => start], ['a clock that steps back', (start, edited) => start - (edited ? 5000 : 0)]]) test(`a file that became another note while Folio was closed does not get the entries; an edited one keeps them: ${clock}`, async t => {
  const old = '물은 섭씨 100도에서 끓는다. ' + QUOTE, root = folder(t, { '제목.md': old, '고침.md': old }), first = await openStore(t, root), one = entry('recall', { subject: '제목' }), two = entry('recall', { subject: '고침' });
  const start = Date.now(); let edited = false; if (now) first.store.now = () => now(start, edited);
  await first.store.addGrowth(first.note('제목'), [one]); await first.store.addGrowth(first.note('고침'), [two]); edited = true; for (const name of ['제목', '고침']) { const n = first.note(name), text = old + ' 더.'; first.store.edit(n, text, { runs: [[text.length, 'm']], origins: {} }); } await first.store.flush(); await sleep(50); await first.vault.close();
  const kept = fs.readFileSync(path.join(root, '제목.md')); fs.writeFileSync(path.join(root, '제목.md'), '회의는 화요일에 하기로 했다. 준비물은 노트북과 충전기이다.'); fs.writeFileSync(path.join(root, '고침.md'), '크게 고친 노트. 기압이 낮아지면 물이 더 일찍 끓는다고 했다.');
  const second = await openStore(t, root); assert.deepEqual(second.store.growthOf(second.note('제목')), []); assert.deepEqual(second.store.growthOf(second.note('고침')), [two]); assert.ok(fs.readdirSync(path.join(root, '.folio/growth')).some(name => /^제목~before-/.test(name.normalize('NFC')))); await second.vault.close();
  fs.writeFileSync(path.join(root, '제목 옛것.md'), kept); const third = await openStore(t, root); assert.deepEqual(third.store.growthOf(third.note('제목 옛것')).map(item => item.id), [one.id]);
});

test('entries stay with their note when it is edited while they are being saved', async t => {
  const old = '물은 섭씨 100도에서 끓는다. ' + QUOTE, root = folder(t, { '제목.md': old, '옛 이름.md': '다른 이야기. ' + QUOTE }), { store, vault, bridge, note } = await openStore(t, root), one = entry('recall', {}), two = entry('recall', {}), type = name => { const text = note(name).content + ' 더.'; store.edit(note(name), text, { runs: [[text.length, 'm']], origins: {} }); };
  // The file is written, but the page does not know it yet. Then the person types, and Folio closes.
  const save = bridge.saveGrowth; for (const [name, item] of [['제목', one], ['옛 이름', two]]) {
    const written = Promise.withResolvers(), typed = Promise.withResolvers(); bridge.saveGrowth = async (...args) => { const result = await save(...args); written.resolve(); await typed.promise; return result; };
    const added = store.addGrowth(note(name), [item]); await written.promise; type(name); const flushed = store.flush(); typed.resolve(); await Promise.all([added, flushed]);
  }
  await store.enqueue(() => {}); await vault.close(); fs.writeFileSync(path.join(root, '제목.md'), '회의는 화요일에 하기로 했다. 준비물은 노트북과 충전기이다.'); fs.renameSync(path.join(root, '옛 이름.md'), path.join(root, '새 이름.md'));
  const next = await openStore(t, root); assert.deepEqual([next.store.growthOf(next.note('제목')), next.store.growthOf(next.note('새 이름'))], [[], [two]]);
});
test('a renamed note is found again when Folio added a property to it with the last save', async t => {
  const old = '---\ntags: a\n---\n글. ' + QUOTE + '\n', added = '붙여넣은 AI 글입니다. 물은 섭씨 100도에서 끓습니다.\n', root = folder(t, { '가.md': old }), { store, vault, note } = await openStore(t, root), one = entry('recall', {});
  await store.addGrowth(note('가'), [one]); store.edit(note('가'), old + added, { runs: [[old.length, 'm'], [added.length, 'a:x']], origins: { x: { kind: 'ai', how: 'paste', text: added.trim() } } }); await store.flush(); await vault.close();
  assert.match(fs.readFileSync(path.join(root, '가.md'), 'utf8'), /^authorship: mixed$/m); fs.renameSync(path.join(root, '가.md'), path.join(root, '나.md'));
  const next = await openStore(t, root); assert.deepEqual(next.store.growthOf(next.note('나')), [one]);
});
for (const [name, time] of [['글자', '내일'], ['영문', 'zzz'], ['숫자', 9999999999999], ['객체', {}], ['표시할 수 있는 마지막 해', '9999-12-31T23:59:59.999Z'], ['앞선 해', '2090-01-01T00:00:00.000Z'], ['없음', null]]) test(`기록 파일의 시각이 깨졌거나 앞서 있어도 지금 본문을 가리킨다: ${name}`, async t => {
  const root = folder(t, { '가.md': QUOTE }), first = await openStore(t, root), one = entry('recall', {}); await first.store.addGrowth(first.note('가'), [one]); await first.store.flush(); await first.vault.close();
  const file = path.join(root, '.folio/growth/가.json'); fs.writeFileSync(file, JSON.stringify({ ...read(root, '가.json'), seen: { ...read(root, '가.json').seen, time } }));
  for (const more of [' 더.', ' 또.']) { const app = await openStore(t, root); app.store.edit(app.note('가'), app.note('가').content + more); await app.store.flush(); await app.vault.close(); assert.equal(read(root, '가.json').seen.print, quickHash(fs.readFileSync(path.join(root, '가.md'), 'utf8'))); }
  fs.renameSync(path.join(root, '가.md'), path.join(root, '나.md')); const next = await openStore(t, root); assert.deepEqual(next.store.growthOf(next.note('나')), [one]);
});
test('시각이 앞선 파일에 두 앱이 같은 시각을 적어도 나중 본문을 가리킨다', async t => {
  const root = folder(t, { '가.md': QUOTE }), first = await openStore(t, root), one = entry('recall', {}), two = entry('recall', {}); await first.store.addGrowth(first.note('가'), [one]); await first.vault.close();
  const kept = read(root, '가.json'); kept.seen.time = '2090-01-01T00:00:00.000Z'; fs.writeFileSync(path.join(root, '.folio/growth/가.json'), JSON.stringify(kept));
  const a = await openStore(t, root), b = await openStore(t, root); a.vault.ready = b.vault.ready = false; // Neither hears of the other in time.
  await a.store.addGrowth(a.note('가'), [two]); b.store.edit(b.note('가'), QUOTE + ' 비.'); await b.store.flush(); assert.equal(read(root, '가.json').seen.print, quickHash(QUOTE + ' 비.')); await a.vault.close(); await b.vault.close();
  fs.renameSync(path.join(root, '가.md'), path.join(root, '나.md')); const next = await openStore(t, root); assert.deepEqual(ids({ entries: next.store.growthOf(next.note('나')) }), [one.id, two.id].sort());
});
