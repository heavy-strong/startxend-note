// The part of the Obsidian plugin that knows nothing about Obsidian, against real files and the real Folio store.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { each, fill, follow, kindOf, toRecord } from '../authorship/core.js';
import { textHash } from '../desktop/folder-vault.mjs';
import { Notes } from '../obsidian-plugin/src/notes.js';
import { openStore, sleep, tempFolder, until } from './helpers.mjs';

const put = (root, name, text) => { fs.mkdirSync(path.dirname(path.join(root, name)), { recursive: true }); fs.writeFileSync(path.join(root, name), text); };
const get = (root, name) => fs.readFileSync(path.join(root, name), 'utf8');
const shown = (text, { runs }) => { const parts = []; each(runs, 0, text.length, (from, to, mark) => { const kind = kindOf(mark); if (parts.at(-1)?.[0] === kind) parts.at(-1)[1] += text.slice(from, to); else parts.push([kind, text.slice(from, to)]); }); return parts.map(part => part.join(':')).join('|'); };
const seen = note => shown(note.text, note.marks), drafts = root => { try { return fs.readdirSync(path.join(root, '.folio/drafts')).filter(name => name.endsWith('.json')); } catch { return []; } };
async function plugin(t, root, on = {}, options) {
  const told = { copies: [], orphans: [], notices: [], replaced: [] };
  const notes = new Notes(root, { copy: async (note, text, marks) => { told.copies.push([text, marks]); }, orphan: (note, kept) => told.orphans.push(kept), notice: text => told.notices.push(text), replace: (note, text) => { told.replaced.push(text); notes.edited(note, text, follow(note.marks, note.text, text)); return true; }, ...on }, options);
  notes.saveDelay = 50; await notes.start(); t.after(() => { if (!notes.closed) notes.close(); }); return { notes, told };
}
const type = (note, notes, text, mark = 'm') => notes.edited(note, note.text + text, { runs: [...note.marks.runs, ...fill(text.length, mark)], origins: note.marks.origins });
/** What Obsidian does 2 s after the first letter. */
const save = async (root, note, notes, text = note.text) => { fs.writeFileSync(path.join(root, note.path), text); await notes.modified(note.path); };
const open = (notes, rel) => { const note = notes.get(rel); notes.opened(note, note.text, { runs: fill(note.text.length, 'u'), origins: {} }); return note; };

test('Obsidian에서 쓴 글을 Folio가 내 글로 읽고, Folio의 기록은 Obsidian에서 보인다', async t => {
  const root = tempFolder(t); put(root, '가.md', '옛 글'); const { store, note } = await openStore(t, root), { notes } = await plugin(t, root), mine = open(notes, '가.md');
  type(mine, notes, ' 새 글'); await save(root, mine, notes); assert.ok(await until(() => shown(note('가').content, store.marksOf(note('가'))) === 'u:옛 글|m: 새 글'));
  notes.watchRecords(); store.edit(note('가'), '옛 글 새 글 AI', { runs: [[3, 'u'], [4, 'm'], [3, 'a:x']], origins: { x: { kind: 'ai', tool: 'claude' } } }); store.records.get(note('가').id).externalAt = 0; await store.flush();
  await notes.modified('가.md'); notes.changed(mine, get(root, '가.md').replace(/\r/g, '')); assert.ok(await until(() => { notes.checkRecords(); return /m: 새 글\|a: AI$/.test(seen(mine)); }), seen(mine));
});
test('두 앱이 동시에 기록해도 어느 쪽 기록도 사라지지 않는다', async t => {
  const root = tempFolder(t); put(root, '가.md', '첫 줄\n둘째 줄\n셋째 줄'); const { store, note } = await openStore(t, root), { notes } = await plugin(t, root), mine = open(notes, '가.md');
  notes.edited(mine, mine.text, { runs: [[4, 'm'], [9, 'u']], origins: {} }); store.edit(note('가'), note('가').content, { runs: [[4, 'u'], [5, 'a:x'], [4, 'u']], origins: { x: { kind: 'ai' } } }); notes.saveRecord(mine); await store.flush();
  const want = 'm:첫 줄\n|a:둘째 줄\n|u:셋째 줄'; assert.ok(await until(() => { notes.checkRecords(); return seen(mine) === want && shown(note('가').content, store.marksOf(note('가'))) === want; }));
  await sleep(300); const file = path.join(root, '.folio/authorship/가.json'), before = fs.statSync(file).mtimeMs; await sleep(500); assert.equal(fs.statSync(file).mtimeMs, before); // They stop writing.
});
test('저장하지 않은 글이 있는 동안 Folio는 기다린다. 끝나거나 멈추면 풀린다', async t => {
  const root = tempFolder(t); put(root, '가.md', '글'); put(root, '나.md', '글'); const { store, note } = await openStore(t, root), { notes } = await plugin(t, root), mine = open(notes, '가.md');
  type(mine, notes, ' 더'); assert.equal(drafts(root).length, 1); await assert.rejects(store.move(note('가'), { title: '다' }), /저장하지 않은 글/); await assert.rejects(store.trash(note('가')), /저장하지 않은 글/); await store.move(note('나'), { title: '라' });
  await save(root, mine, notes); assert.deepEqual(drafts(root), []); await until(() => note('가').content === '글 더'); store.records.get(note('가').id).externalAt = 0; await store.move(note('가'), { title: '다' }); assert.equal(get(root, '다.md'), '글 더');
  const other = open(notes, '라.md'); type(other, notes, '!'); const file = path.join(root, '.folio/drafts', drafts(root)[0]), first = JSON.parse(fs.readFileSync(file)).time; assert.ok(await until(() => JSON.parse(fs.readFileSync(file)).time > first, 3000));
  notes.now = () => Date.now() + 60_000; assert.ok(await until(() => !drafts(root).length, 3000)); // It could not be saved for a long time.
  notes.now = Date.now; type(other, notes, '?'); assert.equal(drafts(root).length, 1); notes.close(); assert.deepEqual(drafts(root), []);
});
test('Obsidian이 덮어쓴 밖의 글을 되살린다', async t => {
  const root = tempFolder(t); put(root, '가.md', '첫 줄\n\n둘째 줄\n'); const { notes, told } = await plugin(t, root), mine = open(notes, '가.md');
  notes.edited(mine, '첫 줄 내 글\n\n둘째 줄\n', { runs: [[3, 'u'], [4, 'm'], [mine.text.length - 3, 'u']], origins: {} });
  put(root, '가.md', '첫 줄\n\n둘째 줄\n밖에서 더한 줄\n'); assert.ok(await until(() => mine.stash)); await save(root, mine, notes);
  assert.deepEqual(told.replaced, ['첫 줄 내 글\n\n둘째 줄\n밖에서 더한 줄\n']); assert.equal(seen(mine), 'u:첫 줄|m: 내 글|u:\n\n둘째 줄\n밖에서 더한 줄\n'); assert.deepEqual(told.copies, []); await save(root, mine, notes); assert.ok(!mine.dirty);
  // Half of a file, an empty file and our own older version are no outside text.
  type(mine, notes, 'A'); type(mine, notes, 'B'); for (const text of ['', mine.disk.slice(0, 5), mine.text.slice(0, -1), mine.text.slice(0, 7)]) { put(root, '가.md', text); await sleep(80); assert.equal(mine.stash, null, JSON.stringify(text)); }
  // The same line changed on both sides: the other text becomes a note of its own.
  await save(root, mine, notes); const base = mine.text; notes.edited(mine, base.replace('첫 줄', '첫째 줄'), follow(mine.marks, base, base.replace('첫 줄', '첫째 줄'))); put(root, '가.md', base.replace('첫 줄', '처음 줄')); assert.ok(await until(() => mine.stash)); await save(root, mine, notes); assert.equal(told.copies.length, 1); assert.match(told.copies[0][0], /^처음 줄/); assert.doesNotMatch(shown(...told.copies[0]), /m:[^|]*처음/);
});
test('Obsidian이 이미 받아들인 밖의 글을 지우면 되살리지 않는다', async t => {
  const root = tempFolder(t); put(root, '가.md', '첫 줄\n'); const { notes, told } = await plugin(t, root), mine = open(notes, '가.md'); type(mine, notes, '내 글\n');
  put(root, '가.md', '첫 줄\n\n밖\n'); assert.ok(await until(() => mine.stash)); await notes.modified('가.md'); notes.changed(mine, '첫 줄\n내 글\n\n밖\n'); notes.edited(mine, '첫 줄\n내 글\n', follow(mine.marks, mine.text, '첫 줄\n내 글\n')); await save(root, mine, notes); assert.deepEqual(told.replaced, []); assert.deepEqual(told.copies, []);
});
test('저장하기 전에 밖에서 이름이 바뀌거나 지워진 노트의 글은 사라지지 않는다', async t => {
  const root = tempFolder(t), rewrite = async (rel, change) => { const next = change(get(root, rel)); if (next === null) return false; fs.writeFileSync(path.join(root, rel), next); await notes.modified(rel); return true; };
  put(root, '가.md', '첫 줄'); put(root, '나.md', '둘'); const { notes, told } = await plugin(t, root, { rewrite }); notes.moved = 300; let mine = open(notes, '가.md'); type(mine, notes, ' 내 글');
  fs.renameSync(path.join(root, '가.md'), path.join(root, '새 이름.md')); notes.added('새 이름.md'); await notes.removed('가.md'); assert.equal(get(root, '새 이름.md'), '첫 줄 내 글'); assert.equal(seen(notes.get('새 이름.md')), 'u:첫 줄|m: 내 글'); assert.deepEqual(drafts(root), []); assert.deepEqual(told.orphans, []);
  mine = open(notes, '나.md'); type(mine, notes, ' 더'); fs.rmSync(path.join(root, '나.md')); await notes.removed('나.md'); assert.equal(told.orphans.length, 1); assert.equal(get(root, told.orphans[0]), '둘 더'); assert.ok(!fs.existsSync(path.join(root, '나.md')));
  mine = open(notes, '새 이름.md'); fs.rmSync(path.join(root, '새 이름.md')); await notes.removed('새 이름.md'); assert.equal(told.orphans.length, 1); // Nothing was unsaved.
});
test('Obsidian에서 이름을 바꾸면 기록과 표시가 따라간다', async t => {
  const root = tempFolder(t); put(root, '가.md', '글'); const { notes } = await plugin(t, root), mine = open(notes, '가.md'); type(mine, notes, ' 내 글'); notes.saveRecord(mine); fs.mkdirSync(path.join(root, '폴더')); fs.renameSync(path.join(root, '가.md'), path.join(root, '폴더/나.md')); notes.renamed('가.md', '폴더/나.md');
  assert.ok(fs.existsSync(path.join(root, '.folio/authorship/폴더/나.json'))); assert.ok(!fs.existsSync(path.join(root, '.folio/authorship/가.json'))); assert.deepEqual(JSON.parse(fs.readFileSync(path.join(root, '.folio/drafts', drafts(root)[0]))).notes, ['폴더/나.md']);
  notes.drop(mine); await save(root, mine, notes); assert.equal(seen(notes.get('폴더/나.md')), 'u:글|m: 내 글');
});
test('human 표시는 폴더를 처음 열 때의 목록만 따르고, Folio와 같은 목록을 쓴다', async t => {
  const root = tempFolder(t), old = '---\nauthorship: human\n---\n옛 글'; put(root, '가.md', old); put(root, '나.md', old + ' 둘'); const { notes } = await plugin(t, root), list = get(root, '.folio/first-seen.json');
  const mine = open(notes, '가.md'); assert.ok(notes.isClaimed(mine)); assert.doesNotMatch(seen(mine), /m:/); assert.ok(await until(() => fs.existsSync(path.join(root, '.folio/authorship/가.json')))); notes.close(); put(root, '나.md', old + ' 둘\nAI 줄'); put(root, '다.md', old + ' 셋');
  const { store, note } = await openStore(t, root); assert.deepEqual(['가', '나', '다'].map(title => store.isClaimed(note(title))), [true, false, false]); assert.equal(get(root, '.folio/first-seen.json'), list);
  const again = await plugin(t, root); const back = again.notes.get('가.md'); assert.equal(again.notes.confirm(back, { claimed: true }).count, 1); assert.match(seen(back), /m:옛 글$/); assert.equal(get(root, '가.md'), old);
});
test('기록을 쓸 수 없으면 한 번 알리고, 다시 시작한 뒤에도 이어서 저장한다', async t => {
  const root = tempFolder(t); put(root, '가.md', '글'); let kept = {}; const storage = { load: () => structuredClone(kept), save: value => { kept = structuredClone(value); } }, first = await plugin(t, root, {}, { storage }); first.notes.recordRetry = 100; put(root, '.folio/authorship', 'x');
  const mine = open(first.notes, '가.md'); type(mine, first.notes, ' 내 글'); await save(root, mine, first.notes); await sleep(300); assert.equal(first.told.notices.length, 1); assert.deepEqual(drafts(root), []); assert.equal(get(root, '가.md'), '글 내 글'); first.notes.close(); assert.ok(kept['가.md']);
  fs.rmSync(path.join(root, '.folio/authorship')); const { notes } = await plugin(t, root, {}, { storage }); assert.equal(seen(open(notes, '가.md')), 'u:글|m: 내 글'); assert.ok(await until(() => fs.existsSync(path.join(root, '.folio/authorship/가.json')))); assert.deepEqual(kept, {});
  // The note gets another name while Obsidian is closed, and nothing can be kept when the storage is full.
  notes.close(); put(root, '나.md', '둘'); fs.rmSync(path.join(root, '.folio/authorship'), { recursive: true }); put(root, '.folio/authorship', 'x'); const second = await plugin(t, root, {}, { storage }), other = open(second.notes, '나.md'); type(other, second.notes, ' 내 글'); await save(root, other, second.notes); second.notes.close(); assert.doesNotMatch(JSON.stringify(kept), /내 글/); fs.renameSync(path.join(root, '나.md'), path.join(root, '다.md')); put(root, '나.md', '새 글');
  const third = await plugin(t, root, {}, { storage: { ...storage, save() { throw new Error('QuotaExceededError'); } } }); assert.equal(seen(open(third.notes, '다.md')), 'u:둘|m: 내 글'); put(root, '사본.md', '둘 내 글'); assert.equal(seen(open(third.notes, '사본.md')), 'u:둘 내 글'); assert.equal(seen(open(third.notes, '나.md')), 'u:새 글'); type(third.notes.get('나.md'), third.notes, '!'); third.notes.saveRecord(third.notes.get('나.md')); assert.match(third.told.notices[0], /보관하지 못/);
});
test('플러그인만 켜고 읽으면 노트도 기록도 바뀌지 않는다', async t => {
  const root = tempFolder(t); put(root, '가.md', '\ufeff글\r\n둘\r\n'); put(root, '나.md', '> [!ai] 예\n> 글\n'); const before = ['가.md', '나.md'].map(name => fs.readFileSync(path.join(root, name)).toString('hex')), { notes } = await plugin(t, root);
  assert.equal(open(notes, '가.md').text, '글\n둘\n'); assert.match(seen(open(notes, '나.md')), /^a:/); await sleep(200); notes.close(); assert.deepEqual(['가.md', '나.md'].map(name => fs.readFileSync(path.join(root, name)).toString('hex')), before); assert.ok(!fs.existsSync(path.join(root, '.folio/authorship/가.json')));
});
test('Obsidian이 놓친 밖의 글도 편집 화면에 들어오고, 직접 쓴 글은 빠지지 않는다', async t => {
  const root = tempFolder(t); put(root, '가.md', '첫 줄\n\n끝\n'); const { notes, told } = await plugin(t, root), mine = open(notes, '가.md'); notes.missed = 150; const front = text => notes.edited(mine, mine.text.replace('\n', text + '\n'), follow(mine.marks, mine.text, mine.text.replace('\n', text + '\n')));
  // Right after our own save, and the editor never shows it.
  front('A'); await save(root, mine, notes); put(root, '가.md', mine.text + '밖1\n'); await notes.modified('가.md'); assert.ok(await until(() => mine.text === '첫 줄A\n\n끝\n밖1\n', 2000), mine.text); await save(root, mine, notes);
  // The same, but the person goes on typing before that.
  front('B'); await save(root, mine, notes); put(root, '가.md', mine.text + '밖2\n'); await notes.modified('가.md'); front('C'); await save(root, mine, notes); assert.equal(mine.text, '첫 줄ABC\n\n끝\n밖1\n밖2\n'); await save(root, mine, notes);
  // Started from the text before our save, seen after it.
  const before = mine.text; front('D'); await save(root, mine, notes); front('E'); put(root, '가.md', before + '밖3\n'); await notes.modified('가.md'); await save(root, mine, notes); assert.equal(mine.text, '첫 줄ABCDE\n\n끝\n밖1\n밖2\n밖3\n'); await save(root, mine, notes);
  // Written just before our save, when no event has been handled yet.
  front('F'); put(root, '가.md', mine.disk + '밖4\n'); notes.beforeWrite('가.md'); await save(root, mine, notes); assert.equal(mine.text, '첫 줄ABCDEF\n\n끝\n밖1\n밖2\n밖3\n밖4\n'); assert.deepEqual(told.copies, []);
  // Written between our save and the report about it.
  await save(root, mine, notes); front('G'); notes.beforeWrite('가.md', mine.text); put(root, '가.md', mine.text + '밖5\n'); await notes.modified('가.md'); assert.ok(await until(() => mine.text === '첫 줄ABCDEFG\n\n끝\n밖1\n밖2\n밖3\n밖4\n밖5\n', 2000), mine.text); assert.deepEqual(told.copies, []);
});
test('같은 줄이나 옆 줄을 양쪽에서 고쳐도, 합친 노트에 두 글이 모두 있으면 충돌 노트를 만들지 않는다', async t => {
  const root = tempFolder(t); put(root, '가.md', '첫 줄\n둘째 줄\n'); const { notes, told } = await plugin(t, root), mine = open(notes, '가.md');
  const edit = text => notes.edited(mine, text, follow(mine.marks, mine.text, text));
  /** `taken`: what Obsidian makes of both, or null if it did not see the change. */
  const round = async (ours, theirs, taken, late = false) => { edit(ours); put(root, '가.md', theirs); if (late) { notes.changed(mine, taken); await notes.modified('가.md'); } else { assert.ok(await until(() => mine.stash)); await notes.modified('가.md'); if (taken) notes.changed(mine, taken); } await save(root, mine, notes); await sleep(30); await save(root, mine, notes); };
  await round('첫 줄 내\n둘째 줄\n', '첫 줄 밖\n둘째 줄\n', '첫 줄 밖 내\n둘째 줄\n'); assert.equal(get(root, '가.md'), '첫 줄 밖 내\n둘째 줄\n');
  await round('첫 줄 밖 내 글\n둘째 줄\n', '첫 줄 밖 내\n둘째 줄 밖2\n', '첫 줄 밖 내 글\n둘째 줄 밖2\n'); await round(mine.text.replace('글', '글!'), mine.disk.replace('첫', '맨 첫'), null); assert.equal(get(root, '가.md'), '맨 첫 줄 밖 내 글!\n둘째 줄 밖2\n');
  await round(mine.text.replace('!', '! 가'), mine.disk.replace('!', '! 나'), mine.text.replace('!', '! 나 가'), true); assert.match(mine.text, /! 나 가\n/); assert.deepEqual(told.copies, []);
  // Obsidian did not take it in: nothing may be called done.
  await round(mine.text.replace('가\n', '가나\n'), mine.disk.replace('가\n', '가다\n'), null); assert.equal(told.copies.length, 1); assert.match(told.copies[0][0], /가다\n/);
});
test('한 글자를 쳤다 지우면 Obsidian의 저장 시간이 지난 뒤 알림을 끝낸다', async t => {
  const root = tempFolder(t); put(root, '가.md', '글'); const { notes } = await plugin(t, root), mine = open(notes, '가.md'); type(mine, notes, '아'); assert.equal(drafts(root).length, 1); notes.edited(mine, '글', { runs: fill(1, 'u'), origins: {} });
  await sleep(1200); assert.equal(drafts(root).length, 1); notes.now = () => Date.now() + 1500; assert.ok(await until(() => !drafts(root).length, 2500)); assert.ok(!mine.dirty);
  notes.now = Date.now; type(mine, notes, '아'); notes.now = () => Date.now() + 4000; await sleep(1200); assert.equal(drafts(root).length, 1); // Text that is not in the file yet stays announced.
});
test('갑자기 꺼진 Obsidian의 알림 파일만 지운다', async t => {
  const root = tempFolder(t), old = Date.now() - 120_000, file = (name, time, value = JSON.stringify({ version: 1, time, notes: ['가.md'] })) => { put(root, '.folio/drafts/' + name, value); fs.utimesSync(path.join(root, '.folio/drafts', name), time / 1000, time / 1000); };
  file('obsidian-00000001.json', old); file('obsidian-00000002.json', old, '{깨짐'); file('obsidian-00000003.json', Date.now() - 10_000); file('other-program.json', old); file('obsidian-메모.json', old); await plugin(t, root); assert.deepEqual(drafts(root).sort(), ['obsidian-00000003.json', 'obsidian-메모.json', 'other-program.json'].sort());
});
test('처음에 .folio에 쓸 수 없던 폴더는 나중에 처음 여는 폴더로 보지 않는다', async t => {
  const root = tempFolder(t), old = '---\nauthorship: human\n---\n옛 글'; put(root, '가.md', old); put(root, '.folio', '폴더가 아님'); let seen = null; const storage = { load: () => ({}), save() {}, seen: value => value ? (seen = value) : seen };
  const first = await plugin(t, root, {}, { storage }); assert.ok(!first.notes.isClaimed(open(first.notes, '가.md'))); first.notes.close(); fs.rmSync(path.join(root, '.folio')); put(root, '가.md', old + '\nAI가 더한 줄');
  const { notes } = await plugin(t, root, {}, { storage }); assert.ok(!notes.isClaimed(open(notes, '가.md'))); assert.deepEqual(JSON.parse(get(root, '.folio/first-seen.json')).hashes, []);
});
test('충돌 노트를 만들 수 없으면 밖의 글을 이전 버전 폴더에 두고 알린다', async t => {
  const root = tempFolder(t); put(root, '가.md', '첫 줄'); const { notes, told } = await plugin(t, root, { copy: async () => { throw new Error('no space'); } }), mine = open(notes, '가.md'); notes.edited(mine, '첫 줄 내', follow(mine.marks, '첫 줄', '첫 줄 내')); put(root, '가.md', '첫 줄 밖'); assert.ok(await until(() => mine.stash)); await save(root, mine, notes);
  assert.equal(told.notices.length, 1); const kept = told.notices[0].match(/\.folio\/history\/.*\.md/)[0]; assert.equal(get(root, kept), '첫 줄 밖');
});
test('Obsidian이 저장을 시작하면서 밖의 글만 보여 줘도 직접 쓴 글은 돌아온다', async t => {
  const root = tempFolder(t); put(root, '가.md', '첫 줄\n\n끝\n'); const { notes, told } = await plugin(t, root), mine = open(notes, '가.md'), front = text => { const next = mine.text.replace('\n', text + '\n'); notes.edited(mine, next, { runs: [[mine.text.indexOf('\n'), 'u'], [text.length, 'm'], [mine.text.length - mine.text.indexOf('\n'), 'u']], origins: {} }); };
  front('가6'); const typed = mine.text; put(root, '가.md', '첫 줄\n\n끝\n밖\n'); assert.ok(await until(() => mine.stash));
  notes.beforeWrite('가.md', typed); notes.changed(mine, '첫 줄\n\n끝\n밖\n'); put(root, '가.md', typed); await notes.modified('가.md'); // The editor shows the file, then the typed text is written over it.
  assert.ok(await until(() => mine.text === '첫 줄가6\n\n끝\n밖\n', 2000), mine.text); assert.equal(seen(mine), 'u:첫 줄|m:가6|u:\n\n끝\n밖\n'); assert.deepEqual(told.copies, []); await save(root, mine, notes); await sleep(50); assert.equal(get(root, '가.md'), '첫 줄가6\n\n끝\n밖\n');
  // The same, but the save is already reported when the older view arrives.
  const past = mine.text; front('나7'); const later = mine.text; put(root, '가.md', past + '밖2\n'); assert.ok(await until(() => mine.stash)); put(root, '가.md', later); mine.stash = null; await notes.modified('가.md'); assert.ok(!mine.dirty); notes.changed(mine, past + '밖2\n');
  assert.ok(await until(() => mine.text === '첫 줄가6나7\n\n끝\n밖\n밖2\n', 2000), mine.text); assert.match(seen(mine), /^u:첫 줄가6\|m:나7\|/); await save(root, mine, notes); await save(root, mine, notes);
  // Text that was saved and then deleted by another program does not come back.
  assert.ok(!mine.dirty); put(root, '가.md', '첫 줄\n\n끝\n밖\n'); await notes.modified('가.md'); notes.changed(mine, '첫 줄\n\n끝\n밖\n'); await sleep(100); assert.equal(mine.text, '첫 줄\n\n끝\n밖\n');
});
test('떠난 노트는 밖에서 저장한 그대로 받아들인다: 충돌 노트도, 옛 기록도 만들지 않는다', async t => {
  const root = tempFolder(t), here = new Set(), base = '# 제목\n\n첫 줄\n', ai = { x: { kind: 'ai', how: 'command', tool: 'claude' } }, stored = name => JSON.parse(get(root, `.folio/authorship/${name}.json`));
  const rewrite = async (rel, change) => { const next = change(get(root, rel)); if (next === null) return false; fs.writeFileSync(path.join(root, rel), next); await notes.modified(rel); return true; };
  const { notes, told } = await plugin(t, root, { shows: note => here.has(note.path), replace: (note, text) => { if (!here.has(note.path)) return false; notes.edited(note, text, follow(note.marks, note.text, text)); return true; }, rewrite }); notes.missed = 60;
  /** Another program writes the text and its record, as Folio and `folio` do. */
  const outside = async (name, text, record = null) => { fs.writeFileSync(path.join(root, name + '.md'), text); if (record) put(root, `.folio/authorship/${name}.json`, JSON.stringify({ ...toRecord(record, text), hash: textHash(text) })); await notes.modified(name + '.md'); notes.checkRecords(); await sleep(200); };
  const visit = (name, text = base) => { put(root, name + '.md', text); here.add(name + '.md'); return open(notes, name + '.md'); }, leave = name => here.delete(name + '.md');
  for (const [name, typed] of [['본', false], ['쓴', true]]) {
    const mine = visit(name); if (typed) { type(mine, notes, '내 글\n'); await save(root, mine, notes); } leave(name); const kinds = typed ? 'u:' + base + '|m:내 글\n' : 'u:' + base;
    for (let i = 0; i < 3; i++) { const now = get(root, name + '.md'); await outside(name, now + `밖 ${i}\n`); assert.equal(mine.text, now + `밖 ${i}\n`); }
    const now = mine.text, added = '에이전트 글\n'; await outside(name, now + added, { runs: [...mine.marks.runs, [added.length, 'a:x']], origins: ai }); assert.ok(seen(mine).startsWith(kinds)); assert.ok(seen(mine).endsWith('|a:' + added), seen(mine));
    await sleep(100); assert.equal(stored(name).text, get(root, name + '.md')); assert.ok(stored(name).runs.some(run => run[1] === 'ai')); // The record of the command is still there.
    await outside(name, now); assert.equal(mine.text, now); assert.equal(open(notes, name + '.md').text, now); // Also back to a version from a moment ago.
  }
  // Left before the text was saved: both texts are in the file, and there is no second note.
  let mine = visit('급히'); type(mine, notes, '방금 쓴 글\n'); leave('급히'); put(root, '급히.md', '# 제목 밖\n\n첫 줄\n'); await sleep(80); await save(root, mine, notes); assert.ok(await until(() => get(root, '급히.md') === '# 제목 밖\n\n첫 줄\n방금 쓴 글\n', 2000), get(root, '급히.md')); assert.match(seen(mine), /m:방금 쓴 글\n$/);
  // In an editor when it was changed, left a moment later.
  mine = visit('떠남'); put(root, '떠남.md', base + '밖\n'); const seeing = notes.modified('떠남.md'); leave('떠남'); await seeing; assert.ok(await until(() => mine.text === base + '밖\n', 2000)); assert.deepEqual(told.copies, []); assert.deepEqual(told.replaced, []);
});
