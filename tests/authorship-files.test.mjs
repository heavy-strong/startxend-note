// Records on disk: they follow their note, survive a restart and never change a note that was not edited.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { each, fill, kindOf } from '../authorship/core.js';
import { textHash } from '../desktop/folder-vault.mjs';
import { files, openStore, sleep, tempFolder, until } from './helpers.mjs';

const put = (root, name, text) => { fs.mkdirSync(path.dirname(path.join(root, name)), { recursive: true }); fs.writeFileSync(path.join(root, name), text); };
const get = (root, name) => fs.readFileSync(path.join(root, name), 'utf8');
const recordOf = (root, name) => JSON.parse(get(root, `.folio/authorship/${name}.json`));
const has = (root, name) => fs.existsSync(path.join(root, `.folio/authorship/${name}.json`));
const shown = (store, note) => { const parts = []; each(store.marksOf(note).runs, 0, note.content.length, (from, to, mark) => { const kind = kindOf(mark); if (parts.at(-1)?.[0] === kind) parts.at(-1)[1] += note.content.slice(from, to); else parts.push([kind, note.content.slice(from, to)]); }); return parts.map(part => part.join(':')).join('|'); };
/** Append text of one kind, as the editor would. */
const add = (store, note, text, mark, origin) => { const { runs, origins } = store.marksOf(note); store.edit(note, note.content + text, { runs: [...runs, ...fill(text.length, mark)], origins: origin ? { ...origins, [mark.slice(2)]: origin } : origins }); };
const ai = { kind: 'ai', tool: 'claude', time: '2026-12-09', text: 'AI 글' };

test('기록은 노트와 함께 저장되고 다시 열어도 같다. CRLF와 BOM도 유지된다', async t => {
  const root = tempFolder(t); put(root, '업무/가.md', '\ufeff옛 글\r\n둘째 😀\r\n'); let { store, vault, note } = await openStore(t, root);
  add(store, note('가'), '내 글', 'm'); await store.flush(); const record = recordOf(root, '업무/가');
  assert.equal(get(root, '업무/가.md'), '\ufeff옛 글\r\n둘째 😀\r\n내 글'); assert.equal(record.version, 1); assert.equal(record.hash, textHash('옛 글\n둘째 😀\n내 글')); assert.equal(record.text, '옛 글\n둘째 😀\n내 글');
  await vault.close(); ({ store, vault, note } = await openStore(t, root)); assert.equal(shown(store, note('가')), 'u:옛 글\n둘째 😀\n|m:내 글');
  await vault.close(); put(root, '업무/가.md', '옛 글\n둘째 😀\n내 글\n밖에서 더함'); ({ store, note } = await openStore(t, root)); assert.equal(shown(store, note('가')), 'u:옛 글\n둘째 😀\n|m:내 글|u:\n밖에서 더함');
});

test('밖에서 바뀐 글은 출처 모름이 되고, 뒤늦게 온 기록이 출처를 채운다', async t => {
  const root = tempFolder(t); put(root, '가.md', '처음\n'); const { store, note } = await openStore(t, root); add(store, note('가'), '내 글', 'm'); await store.flush();
  const text = '처음\n내 글\n다른 앱의 AI 글'; put(root, '가.md', text); assert.ok(await until(() => note('가').content === text)); assert.equal(shown(store, note('가')), 'u:처음\n|m:내 글|u:\n다른 앱의 AI 글');
  await store.flush(); await sleep(100);
  // Their record claims everything is 내 글 except the new part, which is AI.
  put(root, '.folio/authorship/가.json', JSON.stringify({ version: 1, hash: textHash(text), text, runs: [[6, 'me'], [text.length - 6, 'ai', 'x']], origins: { x: ai } }));
  assert.ok(await until(() => shown(store, note('가')).includes('a:다른 앱의 AI 글') || shown(store, note('가')).includes('|a:'))); assert.equal(shown(store, note('가')), 'm:처음\n내 글|a:\n다른 앱의 AI 글');
  put(root, '.folio/authorship/가.json', JSON.stringify({ version: 1, hash: textHash(text), text, runs: [[text.length, 'me']], origins: {} })); await sleep(400);
  assert.equal(shown(store, note('가')), 'm:처음\n내 글|a:\n다른 앱의 AI 글');
  put(root, '가.md', text + '\n> [!ai] AI · codex (2026-12-10)\n> 요약'); assert.ok(await until(() => /a:[^|]*요약$/.test(shown(store, note('가')))));
});

test('기록은 이름 변경, 이동, 휴지통, 복원, 밖에서 한 이름 변경을 따라간다', async t => {
  const root = tempFolder(t); put(root, '가.md', ''); let { store, vault, note } = await openStore(t, root); add(store, note('가'), '내 글', 'm'); add(store, note('가'), 'AI 글', 'a:x', ai); await store.flush();
  await store.move(note('가'), { title: '나', folder: '업무' }); assert.ok(has(root, '업무/나') && !has(root, '가'));
  await store.trash(note('나')); assert.ok(!has(root, '업무/나')); await store.restore(store.notes.find(item => item.deleted)); assert.match(shown(store, note('나')), /m:내 글\|a:AI 글$/); assert.ok(has(root, '업무/나'));
  fs.renameSync(path.join(root, '업무/나.md'), path.join(root, '다.md')); assert.ok(await until(() => note('다'))); assert.ok(await until(() => has(root, '다'))); assert.match(shown(store, note('다')), /a:AI 글$/);
  await vault.close(); fs.renameSync(path.join(root, '다.md'), path.join(root, '라.md')); ({ store, note } = await openStore(t, root)); assert.match(shown(store, note('라')), /m:내 글\|a:AI 글$/); assert.ok(has(root, '라') && !has(root, '다'));
});

test('충돌 사본과 이전 버전에도 출처가 남는다', async t => {
  const root = tempFolder(t); put(root, '가.md', '첫 줄'); const { store, note } = await openStore(t, root); add(store, note('가'), ' AI 글', 'a:x', { ...ai, text: ' AI 글' }); store.edit(note('가'), note('가').content + '\n끝'); await store.flush();
  const saved = get(root, '가.md'); store.edit(note('가'), saved.replace('첫 줄', '내가 바꾼')); fs.writeFileSync(path.join(root, '가.md'), saved.replace('첫 줄', '남이 바꾼')); await store.flush();
  const copy = store.notes.find(item => item.title.includes('충돌')); assert.match(shown(store, copy), /남이 바꾼\|a: AI 글\|/); assert.ok(has(root, copy.path.slice(0, -3)));
  // Put today's first version back by hand.
  const day = fs.readdirSync(path.join(root, '.folio/history'))[0]; assert.equal(get(root, `.folio/history/${day}/가.md`), '첫 줄');
});

test('이전 버전을 되돌리면 그때의 출처도 돌아온다', async t => {
  const root = tempFolder(t); put(root, '가.md', ''); let { store, vault, note } = await openStore(t, root); add(store, note('가'), '처음 쓴 내 글입니다', 'm'); await store.flush(); const text = get(root, '가.md'); fs.rmSync(path.join(root, '.folio/history'), { recursive: true });
  store.edit(note('가'), '모두 지우고 새로 씀'); await store.flush(); const day = fs.readdirSync(path.join(root, '.folio/history'))[0]; fs.copyFileSync(path.join(root, '.folio/history', day, '가.md'), path.join(root, '가.md'));
  assert.ok(await until(() => note('가').content === text)); assert.ok(await until(() => shown(store, note('가')) === 'm:처음 쓴 내 글입니다'));
});

test('P1: `authorship: human`만으로는 내 글이 되지 않는다. 확정한 뒤에는 기록이 말한다', async t => {
  const root = tempFolder(t), text = '---\nauthorship: human\n---\n내가 쓴 글'; put(root, '가.md', text); let { store, vault, note } = await openStore(t, root); assert.equal(shown(store, note('가')), 'u:' + text); await store.flush(); assert.ok(!has(root, '가')); assert.equal(get(root, '가.md'), text);
  store.confirm([note('가')]); await store.flush(); assert.match(shown(store, note('가')), /m:.*내가 쓴 글$/s); assert.equal(get(root, '가.md'), text);
  put(root, '가.md', text + '\nAI가 더한 글'); assert.ok(await until(() => /\|u:\nAI가 더한 글$/.test(shown(store, note('가')))));
  // A copy made in the Finder, and the same folder without its records, say nothing about who wrote it.
  await vault.close(); fs.copyFileSync(path.join(root, '가.md'), path.join(root, '가 사본.md')); ({ store, vault, note } = await openStore(t, root)); assert.doesNotMatch(shown(store, note('가 사본')), /m:/); assert.match(shown(store, note('가')), /m:.*내가 쓴 글\|u:\nAI가 더한 글$/s);
  await vault.close(); fs.rmSync(path.join(root, '.folio'), { recursive: true }); ({ store, vault, note } = await openStore(t, root)); for (const item of store.notes) assert.doesNotMatch(shown(store, item), /m:/);
  add(store, note('가'), ' 더', 'm'); await store.flush(); assert.match(get(root, '가.md'), /^---\nauthorship: mixed\n/);
});

test('속성이 human이던 글은 고친 뒤에도 따로 확정할 수 있다', async t => {
  const root = tempFolder(t), old = '---\nauthorship: human\n---\n예전에 쓴 글'; put(root, '가.md', old); put(root, '나.md', old); put(root, '다.md', '그냥 글'); let { store, vault, note } = await openStore(t, root);
  // Typed, saved, and read again after the property has become `mixed`.
  add(store, note('가'), ' 더 씀', 'm'); await store.flush(); assert.match(get(root, '가.md'), /^---\nauthorship: mixed\n/); assert.ok(!has(root, '나')); assert.match(shown(store, note('가')), /^u:.*예전에 쓴 글\|m: 더 씀$/s);
  await vault.close(); put(root, '가.md', get(root, '가.md') + '\nAI가 더한 줄'); ({ store, vault, note } = await openStore(t, root)); assert.match(shown(store, note('가')), /^u:.*예전에 쓴 글\|m: 더 씀\|u:\nAI가 더한 줄$/s);
  // Opened but not edited, then changed by another program while Folio is closed.
  store.remember(note('나')); store.remember(note('다')); await store.flush(); assert.ok(has(root, '나')); assert.ok(!has(root, '다')); assert.equal(get(root, '나.md'), old);
  await vault.close(); put(root, '나.md', old + '\nAI가 더한 줄'); ({ store, vault, note } = await openStore(t, root)); assert.deepEqual(store.notes.filter(item => store.isClaimed(item)).map(item => item.title).sort(), ['가', '나']);
  const { count, undo } = store.confirm(store.notes, { claimed: true }); assert.equal(count, 2); assert.match(shown(store, note('가')), /m:예전에 쓴 글 더 씀\|u:\nAI가 더한 줄$/); assert.match(shown(store, note('나')), /m:예전에 쓴 글\|u:\nAI가 더한 줄$/); assert.equal(shown(store, note('다')), 'u:그냥 글');
  undo(); assert.match(shown(store, note('나')), /^u:[^|]*$/s); assert.ok(store.isClaimed(note('나'))); await store.flush();
});
test('밖에서 바뀐 human 노트는 열지 않았어도 처음 글과 더한 글을 구분한다', async t => {
  const root = tempFolder(t), old = '---\nauthorship: human\n---\n예전에 쓴 글'; put(root, '가.md', old); let { store, vault, note } = await openStore(t, root);
  put(root, '가.md', old + '\nAI가 더한 줄'); assert.ok(await until(() => has(root, '가'))); await store.flush(); await vault.close(); ({ store, note } = await openStore(t, root));
  store.confirm(store.notes, { claimed: true }); assert.match(shown(store, note('가')), /m:예전에 쓴 글\|u:\nAI가 더한 줄$/); await store.flush();
});

const claims = (store, title) => store.isClaimed(store.notes.find(note => note.title === title));
test('폴더를 처음 열 때 human이던 글만 표시를 얻는다', async t => {
  const root = tempFolder(t), old = '---\nauthorship: human\n---\n예전에 쓴 글', list = path.join(root, '.folio/first-seen.json'); put(root, '가.md', old); put(root, '나.md', old + ' 둘'); put(root, '다.md', '그냥 글'); put(root, '라.md', old + ' 셋'); let { store, vault, note } = await openStore(t, root);
  const text = fs.readFileSync(list, 'utf8'); assert.equal(JSON.parse(text).hashes.length, 3); assert.doesNotMatch(text, /가|나|예전|human/); assert.ok(claims(store, '가')); assert.ok(!has(root, '가'));
  // Nobody opened these notes. While Folio is closed an agent adds a line to one, one is renamed and one arrives.
  await vault.close(); put(root, '가.md', old + '\nAI가 더한 줄'); fs.renameSync(path.join(root, '나.md'), path.join(root, '새 이름.md')); put(root, '새로 온 노트.md', old + ' 넷');
  ({ store, vault, note } = await openStore(t, root)); assert.deepEqual(['가', '새 이름', '라', '새로 온 노트'].map(title => claims(store, title)), [false, true, true, false]); assert.equal(fs.readFileSync(list, 'utf8'), text);
  assert.equal(store.confirm(store.notes, { claimed: true }).count, 2); assert.doesNotMatch(shown(store, note('가')), /m:/); assert.match(shown(store, note('새 이름')), /m:예전에 쓴 글 둘$/);
  await store.flush(); put(root, '켜져 있을 때 온 노트.md', old + ' 다섯'); assert.ok(await until(() => note('켜져 있을 때 온 노트'))); assert.ok(!claims(store, '켜져 있을 때 온 노트'));
  assert.equal(store.confirm([note('가')]).count, 1); await store.flush(); // The normal confirmation is still there.
  // Without the list there is no hint, and a folder with records never gets a new one.
  await vault.close(); fs.rmSync(list); put(root, '바.md', old + ' 여섯'); ({ store, vault, note } = await openStore(t, root)); assert.ok(!claims(store, '바')); assert.ok(!fs.existsSync(list));
  await vault.close(); put(root, '.folio/first-seen.json', '{깨짐'); ({ store, vault, note } = await openStore(t, root)); assert.ok(!claims(store, '바')); assert.equal(get(root, '.folio/first-seen.json'), '{깨짐');
});
test('처음 본 글의 목록을 쓸 수 없어도 폴더는 열리고 표시는 없다', { skip: process.getuid?.() === 0 }, async t => {
  const root = tempFolder(t), old = '---\nauthorship: human\n---\n예전에 쓴 글'; put(root, '가.md', old); fs.mkdirSync(path.join(root, '.folio')); fs.chmodSync(path.join(root, '.folio'), 0o500);
  const { store, note } = await openStore(t, root); assert.equal(note('가').content, old); assert.ok(!claims(store, '가'));
});

const limited = limit => { let list = []; return { get list() { return list; }, limit, read: () => list, write(_root, entries) { const text = JSON.stringify(entries); if (text.length > this.limit) throw new Error('QuotaExceededError'); list = JSON.parse(text); }, clear: () => { list = []; } }; };
test('임시 보관소가 모자라면 저장하지 않은 글을 먼저 보관하고, 보관하지 못한 기록은 그렇게 알린다', { skip: process.getuid?.() === 0 }, async t => {
  const root = tempFolder(t), long = '합성 문장입니다. '.repeat(200); for (let i = 0; i < 60; i++) put(root, `n${i}.md`, long + i); put(root, '.folio/authorship/x', ''); fs.rmSync(path.join(root, '.folio/authorship/x')); fs.chmodSync(path.join(root, '.folio/authorship'), 0o500); t.after(() => { try { fs.chmodSync(path.join(root, '.folio/authorship'), 0o700); } catch { /* already removed */ } });
  const journal = limited(200_000), { store, note, notices } = await openStore(t, root, { journal }); store.confirm(store.notes); await store.flush(); assert.equal(journal.list.length, 60); assert.doesNotMatch(JSON.stringify(journal.list), /합성/); assert.equal(notices.length, 1); assert.match(notices[0], /임시로 보관/);
  journal.limit = 8000; store.edit(note('n5'), long + '5 새 글'); store.writeJournal(); assert.equal(journal.list[0].text, long + '5 새 글'); assert.ok(journal.list.length > 1 && journal.list.length < 60); assert.ok(!store.unprotected);
  await store.flush(); assert.equal(notices.length, 2); assert.match(notices[1], /보관하지 못/); await store.flush(); assert.equal(notices.length, 2);
});
test('기록이 막힌 채 앱을 끄고 이름을 바꿔도 기록이 노트를 찾아간다', { skip: process.getuid?.() === 0 }, async t => {
  const root = tempFolder(t), dir = path.join(root, '.folio/authorship'); put(root, '가.md', '내가 쓴 글'); put(root, '나.md', '다른 글'); fs.mkdirSync(dir, { recursive: true }); fs.chmodSync(dir, 0o500); const journal = limited(1e6); let { store, vault, note } = await openStore(t, root, { journal });
  store.confirm([note('가')]); await store.flush(); clearTimeout(store.recordTimer); store.schedule = () => {}; await vault.close(); fs.chmodSync(dir, 0o700); fs.renameSync(path.join(root, '가.md'), path.join(root, '새 이름.md')); put(root, '가.md', '새로 온 글');
  ({ store, note } = await openStore(t, root, { journal })); assert.equal(shown(store, note('새 이름')), 'm:내가 쓴 글'); assert.equal(shown(store, note('가')), 'u:새로 온 글'); await store.flush(); assert.ok(has(root, '새 이름')); assert.deepEqual(journal.list, []);
});
test('처음 본 글의 목록은 잃어버려도 다시 만들지 않는다', async t => {
  const root = tempFolder(t), old = '---\nauthorship: human\n---\n예전에 쓴 글', list = path.join(root, '.folio/first-seen.json'); put(root, '가.md', old); let { store, vault } = await openStore(t, root); assert.ok(claims(store, '가')); await vault.close(); fs.rmSync(list); put(root, '가.md', old + '\nAI가 더한 줄');
  ({ store, vault } = await openStore(t, root)); assert.ok(!claims(store, '가')); assert.ok(!fs.existsSync(list)); assert.ok(!fs.existsSync(path.join(root, '.folio/authorship')));
});

const broken = { '읽기 전용': root => { const dir = path.join(root, '.folio/authorship'); fs.mkdirSync(dir, { recursive: true }); fs.chmodSync(dir, 0o500); return () => fs.chmodSync(dir, 0o700); }, '폴더 자리에 파일': root => { const dir = path.join(root, '.folio/authorship'); fs.rmSync(dir, { recursive: true, force: true }); put(root, '.folio/authorship', 'x'); return () => fs.rmSync(dir); }, '바로가기': (root, other) => { const dir = path.join(root, '.folio/authorship'); fs.rmSync(dir, { recursive: true, force: true }); fs.mkdirSync(path.join(root, '.folio'), { recursive: true }); fs.symlinkSync(other, dir); return () => fs.unlinkSync(dir); } };
for (const [name, block] of Object.entries(broken)) test('P3: 기록을 쓸 수 없어도 노트는 저장·이동·휴지통·복원되고, 기록은 나중에 저장된다: ' + name, async t => {
  const root = tempFolder(t); put(root, '가.md', '글'); let list = []; const journal = { read: () => list, write: (_root, entries) => { list = JSON.parse(JSON.stringify(entries)); }, clear: () => { list = []; } };
  let { store, vault, note, notices } = await openStore(t, root, { journal }); const mend = block(root, tempFolder(t)); let mended = false; t.after(() => { if (!mended) mend(); }); store.recordRetry = 300;
  add(store, note('가'), ' 내 글', 'm'); await store.flush(); assert.equal(get(root, '가.md'), '글 내 글'); store.confirm([note('가')]); await store.flush(); assert.equal(notices.filter(item => /출처/.test(item)).length, 1); assert.ok(list[0]?.record);
  await store.move(note('가'), { title: '나' }); await store.trash(note('나')); assert.deepEqual(store.notes.map(item => item.deleted), [true]); await store.restore(store.notes[0]); assert.deepEqual(files(root), ['나.md']); assert.equal(store.notes.length, 1); assert.equal(shown(store, note('나')), 'm:글 내 글');
  if (name !== '바로가기') { store.stopTimers(); clearTimeout(store.recordTimer); store.schedule = () => {}; await vault.close(); ({ store, vault, note, notices } = await openStore(t, root, { journal })); store.recordRetry = 300; assert.equal(shown(store, note('나')), 'm:글 내 글'); await sleep(600); }
  mend(); mended = true; assert.ok(await until(() => has(root, '나'), 4000)); assert.deepEqual(recordOf(root, '나').runs.map(run => run[1]), ['me', 'me']); await store.flush(); assert.deepEqual(list, []);
});

test('폴더 전체 확정은 출처 모름만 바꾸고 되돌릴 수 있으며 .md 파일은 그대로다', async t => {
  const root = tempFolder(t); put(root, '업무/가.md', '옛 글'); put(root, '업무/나.md', '글\n> [!ai] 요약'); put(root, '밖.md', 'x'); const { store, note } = await openStore(t, root), before = files(root).map(name => get(root, name));
  const { count, undo } = store.confirm(store.notes.filter(item => item.folder === '업무')); await store.flush(); assert.equal(count, 2); assert.equal(shown(store, note('가')), 'm:옛 글'); assert.equal(shown(store, note('나')), 'm:글\n|a:> [!ai] 요약'); assert.equal(recordOf(root, '업무/가').runs[0][1], 'me');
  assert.deepEqual(files(root).map(name => get(root, name)), before); assert.ok(!has(root, '밖'));
  add(store, note('가'), ' 추가', 'm'); undo(); await store.flush(); assert.equal(shown(store, note('가')), 'u:옛 글|m: 추가'); assert.equal(shown(store, note('나')), 'u:글\n|a:> [!ai] 요약');
});

test('속성은 AI 글이 있는 노트를 저장할 때만 바꾸고, 링크 변경은 원래 종류를 따른다', async t => {
  const root = tempFolder(t); put(root, '가.md', '글'); put(root, '나.md', '> [!ai] 요약'); const { store, note } = await openStore(t, root);
  store.edit(note('가'), '글 더'); await store.flush(); assert.equal(get(root, '가.md'), '글 더'); assert.equal(get(root, '나.md'), '> [!ai] 요약');
  add(store, note('나'), '\n내 글', 'm'); await store.flush(); assert.equal(get(root, '나.md'), '---\nauthorship: mixed\n---\n> [!ai] 요약\n내 글'); assert.match(shown(store, note('나')), /\|a:> \[!ai\] 요약\|m:\n내 글$/);
});

test('강제 종료 뒤 복구한 글도 출처를 유지한다', async t => {
  const root = tempFolder(t); put(root, '가.md', '글'); let saved = []; const journal = { read: () => saved, write: (_root, list) => { saved = JSON.parse(JSON.stringify(list)); }, clear: () => { saved = []; } };
  const first = await openStore(t, root, { journal }); add(first.store, first.note('가'), ' 내 글', 'm'); add(first.store, first.note('가'), ' AI', 'a:x', ai); first.store.writeJournal(); first.store.stopTimers(); await first.vault.close();
  const { store, note } = await openStore(t, root, { journal }); assert.match(shown(store, note('가')), /\n글\|m: 내 글\|a: AI$/);
});

test('노트 6,000개: 기능을 켜도 고치지 않은 파일은 바이트까지 같다', { timeout: 60_000 }, async t => {
  const root = tempFolder(t), bodies = ['평범한 글', '---\nauthorship: ai\n---\nAI 글', '---\nauthorship: human\n---\n내 글', '글\r\n> [!ai] 요약\r\n> 둘', '한 줄 *(AI · 2026-12-09)*'];
  for (let i = 0; i < 6000; i++) put(root, `폴더 ${i % 30}/노트 ${i}.md`, `${bodies[i % 5]} ${i}`);
  const sum = () => files(root).sort().map(name => { const full = path.join(root, name); return name + createHash('sha256').update(fs.readFileSync(full)).digest('hex') + fs.statSync(full).mtimeMs; });
  const before = sum(), start = performance.now(), { store, vault, note } = await openStore(t, root), opened = performance.now() - start;
  for (const item of store.notes) store.marksOf(item); const read = performance.now() - start - opened; await store.flush();
  const after = sum(); assert.deepEqual(after, before); assert.equal(store.notes.length, 6000);
  await vault.close(); const again = performance.now(); await openStore(t, root); t.diagnostic(`open ${Math.round(opened)} ms, all origins ${Math.round(read)} ms, open again with 1,200 records ${Math.round(performance.now() - again)} ms`);
});

// ── Recovery and reports that are tried again ─────────────────────────────
const memory = entries => ({ list: entries, read() { return this.list; }, write(root, list) { this.list = list; }, clear() { this.list = []; } });
const copyOf = store => store.notes.find(item => item.title.includes('충돌'));
for (const [name, at] of [['더 오래된', -60_000], ['더 새로운', 60_000]]) test(`${name} 임시 기록을 복구해도 노트와 사본에 출처가 남는다`, async t => {
  const root = tempFolder(t); put(root, '가.md', ''); let { store, vault, note } = await openStore(t, root);
  add(store, note('가'), '내 글\n', 'm'); add(store, note('가'), 'AI 글\n', 'a:x', ai); add(store, note('가'), '끝', 'm'); await store.flush();
  const text = get(root, '가.md'), head = text.slice(0, text.indexOf('내 글')), short = head + '내 글\n끝, 저장 못 한 글', runs = [...(head ? [[head.length, 'unknown']] : []), [short.length - head.length, 'me']];
  await vault.close(); ({ store, note } = await openStore(t, root, { journal: memory([{ path: '가.md', base: text, text: short, at: Date.now() + at, record: { version: 1, hash: textHash(short), runs, origins: {} } }]) }));
  const full = at < 0 ? note('가') : copyOf(store), less = at < 0 ? copyOf(store) : note('가');
  assert.equal(full.content, text); assert.match(shown(store, full), /m:내 글\n\|a:AI 글\n\|m:끝$/); assert.match(shown(store, less), /m:내 글\n끝, 저장 못 한 글$/); assert.equal(less.content.includes('AI 글'), false);
});
test('다시 시도해서 받아들인 밖의 글은 출처 모름이고 내 글은 그대로다', async t => {
  const root = tempFolder(t); put(root, '가.md', '처음'); const { store, note, bridge } = await openStore(t, root), { create } = bridge; store.retry = 300;
  add(store, note('가'), '\n내 글', 'm'); await store.flush(); const text = get(root, '가.md'); store.edit(note('가'), text.replace('처음', '안에서')); store.stopTimers();
  bridge.create = async () => { throw new Error('disk full'); }; put(root, '가.md', text.replace('처음', '밖에서') + '\n밖의 글'); assert.ok(await until(() => store.missed.length)); bridge.create = create;
  assert.ok(await until(() => copyOf(store) && note('가').content.endsWith('밖의 글'))); await store.flush();
  assert.match(shown(store, note('가')), /m:\n내 글\|u:\n밖의 글$/); assert.match(shown(store, copyOf(store)), /밖에서\|m:\n내 글\|u:\n밖의 글$/);
});
