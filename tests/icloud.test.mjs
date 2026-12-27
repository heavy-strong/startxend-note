import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { FolderVault, textHash } from '../desktop/folder-vault.mjs';
import { Notes } from '../obsidian-plugin/src/notes.js';
import { allText, files, openStore, sleep, tempFolder, until } from './helpers.mjs';
import { iCloud } from './icloud.mjs';

const PAUSES = [150, 150];
const put = (root, name, text) => { fs.mkdirSync(path.dirname(path.join(root, name)), { recursive: true }); fs.writeFileSync(path.join(root, name), text); return path.join(root, name); };
const get = (root, name) => fs.readFileSync(path.join(root, name), 'utf8');
const AI = { x1: { kind: 'ai', how: 'command', tool: 'claude', text: 'AI 글' } };
const recordOf = (text, runs = [[text.length, 'ai', 'x1']], origins = AI) => JSON.stringify({ version: 1, hash: textHash(text), text, runs, origins });
const journalOf = () => { const kept = new Map(); return { read: root => structuredClone(kept.get(root) ?? []), write: (root, list) => { kept.set(root, structuredClone(list)); }, clear: root => { kept.delete(root); } }; };
const open = (t, root, cloud, options = {}) => openStore(t, root, { ...options, cloud: cloud.cloud(), fetching: { pauses: PAUSES, ...options.fetching } });
const kinds = (store, note) => store.marksOf(note).runs.map(([length, mark]) => [length, mark[0]]);
const noNul = (store, root) => { assert.ok(!store.notes.some(note => note.content.includes('\0'))); for (const name of files(root)) if (!fs.statSync(path.join(root, name)).blocks) continue; else assert.ok(!get(root, name).includes('\0'), name); };

// ── 1. 여기에 없는 노트를 빈 노트로 보이지 않는다 ─────────────────────────────
test('내용이 iCloud에만 있는 노트는 받는 중으로 보이고, 받으면 저절로 보통 노트가 된다', async t => {
  const root = tempFolder(t), cloud = iCloud(t), text = '# 회의\n\nAI 글\n'; put(root, '여기.md', '여기 있는 글\n'); const file = put(root, '회의.md', text); put(root, '.folio/authorship/회의.json', recordOf(text)); cloud.evict(file, 'slow'); cloud.evict(path.join(root, '.folio/authorship/회의.json'));
  const { store, note, texts, notices } = await open(t, root, cloud); assert.equal(note('여기').content, '여기 있는 글\n'); assert.equal(note('회의').away, 'fetching'); assert.match(note('회의').readonly, /받는 중/);
  store.edit(note('회의'), '여기에 쓴 글'); assert.equal(note('회의').content, ''); assert.ok(!store.hasUnsaved()); // Nothing can be written into it.
  assert.ok(await until(() => !note('회의').away)); assert.equal(note('회의').content, text); assert.equal(note('회의').readonly, ''); assert.deepEqual(texts.at(-1), ['회의.md', text]); assert.ok(await until(() => !store.record(note('회의')).waiting)); assert.deepEqual(kinds(store, note('회의')), [[text.length, 'a']]);
  store.edit(note('회의'), text + '내 글\n'); await store.flush(); assert.equal(get(root, '회의.md'), '---\nauthorship: mixed\n---\n' + text + '내 글\n'); assert.deepEqual(notices, []); noNul(store, root);
});
for (const mode of ['empty', 'Operation timed out', 'Resource deadlock avoided', 'Resource temporarily unavailable', 'hang']) test(`받지 못하면 알리고, 몇 번만 해 본 뒤 다시 받기를 기다린다: ${mode}`, async t => {
  const root = tempFolder(t), cloud = iCloud(t), file = put(root, '가.md', '가의 글\n'); cloud.evict(file, mode); let told = 0; const { store, note, vault } = await open(t, root, cloud, { fetching: { limit: mode === 'hang' ? 100 : 10_000 }, on: { away: () => { told++; } } });
  assert.ok(await until(() => note('가').away === 'failed')); assert.equal(note('가').content, ''); assert.ok(note('가').reason); assert.ok(told);
  const tries = () => vault.fetcher.jobs.get(file)?.tries; assert.ok(await until(() => tries() === 3)); await sleep(700); assert.equal(tries(), 3); assert.ok(cloud.asked(file) <= 3); // Not for ever.
  cloud.mode(file); vault.fetcher.limit = 10_000; await store.bring(note('가')); assert.ok(await until(() => note('가').content === '가의 글\n')); assert.equal(note('가').away, '');
});
test('0바이트로 표시된 노트와 실제로 빈 노트를 구별한다', async t => {
  const root = tempFolder(t), cloud = iCloud(t); put(root, '빈 노트.md', ''); const file = put(root, '가.md', ''); cloud.evict(file, 'slow'); const { note } = await open(t, root, cloud);
  assert.equal(note('빈 노트').away, ''); assert.equal(note('빈 노트').readonly, ''); assert.equal(note('가').away, 'fetching'); assert.ok(await until(() => !note('가').away)); assert.equal(note('가').content, ''); assert.equal(note('가').readonly, '');
});
test('여는 동안 크기보다 적게 읽힌 노트를 잘린 글로 보이지 않는다', async t => {
  const root = tempFolder(t), cloud = iCloud(t), file = put(root, '가.md', '첫 줄\n둘째 줄\n'), { readFile } = fs.promises; let cut = true;
  fs.promises.readFile = async (name, ...rest) => { const found = await readFile(name, ...rest); return cut && String(name) === file ? found.subarray(0, 5) : found; }; t.after(() => { fs.promises.readFile = readFile; });
  const { note } = await open(t, root, cloud); assert.ok(['', '첫 줄\n둘째 줄\n'].includes(note('가').content)); assert.ok(note('가').away || note('가').content); cut = false; assert.ok(await until(() => note('가').content === '첫 줄\n둘째 줄\n'));
});
test('휴지통의 노트도 받는 중으로 보이고, 받기 전에 복원해도 글이 그대로다', async t => {
  const root = tempFolder(t), cloud = iCloud(t); for (const name of ['가', '나']) put(root, name + '.md', name + '의 글\n'); { const first = await open(t, root, cloud); for (const name of ['가', '나']) await first.store.trash(first.note(name)); await first.vault.close(); }
  const trash = path.join(root, '.folio/trash'), all = fs.readdirSync(trash).map(name => path.join(trash, name)); for (const file of all) cloud.evict(file, file.endsWith('.md') ? 'hang' : 'slow');
  const { store } = await open(t, root, cloud), bin = () => store.notes.filter(note => note.deleted); assert.ok(await until(() => bin().length === 2)); assert.ok(bin().every(note => note.away && !note.content));
  for (const file of all) cloud.mode(file); const back = await store.restore(bin().find(note => note.title === '가')); assert.ok(await until(() => !back.away)); assert.equal(back.content, '가의 글\n'); assert.equal(get(root, '가.md'), '가의 글\n');
});

// ── 2. 기다리지 않는다 ────────────────────────────────────────────────────────
test('여러 노트가 응답하지 않아도 폴더가 바로 열리고 다른 노트는 전과 같이 저장된다', async t => {
  const root = tempFolder(t), cloud = iCloud(t); for (let i = 0; i < 60; i++) put(root, `노트 ${i}.md`, `글 ${i}\n`); for (let i = 0; i < 40; i++) cloud.evict(path.join(root, `노트 ${i}.md`), 'hang');
  let start = performance.now(); const { store, note, vault } = await open(t, root, cloud); const opened = performance.now() - start; assert.ok(opened < 3000, `${opened} ms`); assert.equal(store.away().length, 40);
  const times = []; for (let i = 0; i < 20; i++) { start = performance.now(); store.edit(note('노트 50'), `고친 글 ${i}\n`); await store.flush(); times.push(performance.now() - start); assert.equal(get(root, '노트 50.md'), `고친 글 ${i}\n`); } times.sort((a, b) => a - b); t.diagnostic(`open ${Math.round(opened)} ms, save ${Math.round(times[10])} ms (median), ${Math.round(times.at(-1))} ms at most`); assert.ok(times.at(-1) < 1000);
  start = performance.now(); fs.writeFileSync(path.join(root, '노트 51.md'), '밖에서 쓴 글\n'); assert.ok(await until(() => note('노트 51').content === '밖에서 쓴 글\n')); assert.ok(performance.now() - start < 2000);
  // The one that the person opens does not wait behind those that hang.
  cloud.mode(path.join(root, '노트 0.md')); start = performance.now(); const oldest = store.away().at(0); cloud.mode(path.join(root, oldest.path)); void store.bring(oldest); assert.ok(await until(() => !oldest.away, 3000)); t.diagnostic(`opened note after ${Math.round(performance.now() - start)} ms`);
  start = performance.now(); await vault.close(); assert.ok(performance.now() - start < 1000); // Going to another folder does not wait either.
});
test('`stat`이 한동안 답하지 않아도 앱은 한 번만 멈추고, 새 노트와 빈 노트는 잠기지 않는다', async t => {
  const root = tempFolder(t), cloud = iCloud(t); put(root, '빈 노트.md', ''); put(root, '글.md', '글\n'); const gone = put(root, '없음.md', '없는 글\n'), { store, note, vault } = await openStore(t, root, { cloud: cloud.cloud({ answers: 500, again: 300 }), fetching: { pauses: PAUSES } }); await sleep(1200);
  let last = performance.now(), stops = [], timer = setInterval(() => { const now = performance.now(); if (now - last > 1000) stops.push(Math.round(now - last)); last = now; }, 10); t.after(() => clearInterval(timer));
  cloud.silent(true); const made = await store.create('', '새 노트'); assert.equal(made.away, ''); store.edit(made, '첫 글'); await store.flush(); assert.equal(get(root, '새 노트.md'), '첫 글'); // Folio has written it itself.
  for (let i = 0; i < 6; i++) { put(root, `밖의 빈 노트 ${i}.md`, ''); if (i < 3) { fs.writeFileSync(path.join(root, `밖 ${i}.md`), ''); fs.truncateSync(path.join(root, `밖 ${i}.md`), 9); } }
  assert.ok(await until(() => [0, 1, 2, 3, 4, 5].every(i => note(`밖의 빈 노트 ${i}`)?.away === '') && [0, 1, 2].every(i => note(`밖 ${i}`)?.away === ''))); assert.ok(stops.length <= 1, String(stops)); assert.equal(note('밖의 빈 노트 0').readonly, '');
  cloud.evict(gone, 'slow'); store.edit(note('없음'), '없는 글\n더\n'); await store.flush(); assert.ok(await until(() => get(root, '없음.md') === '없는 글\n더\n')); assert.ok(stops.length <= 1, String(stops)); // Also now nothing is written on top of what is not here.
  cloud.silent(false); assert.ok(await until(() => !vault.cloud.silent)); cloud.evict(path.join(root, '글.md')); assert.ok(!vault.isHere(path.join(root, '글.md')));
});
for (const when of ['여는 중에', '연 뒤에']) test(`폴더를 닫으면 답하지 않는 \`stat\`도 끝난다: ${when}`, async t => {
  const root = tempFolder(t), cloud = iCloud(t); for (let i = 0; i < 5; i++) cloud.evict(put(root, `노트 ${i}.md`, `글 ${i}\n`), 'hang');
  const vault = new FolderVault(root, { cloud: cloud.cloud({ answers: 30_000 }) }); if (when === '여는 중에') cloud.silent(true); const opening = vault.open().catch(() => {});
  if (when === '연 뒤에') { await opening; cloud.silent(true); put(root, '새것.md', ''); fs.truncateSync(path.join(root, '새것.md'), 9); }
  assert.ok(await until(() => cloud.hanging().length === 1)); const start = performance.now(); await vault.close(); await opening; assert.ok(await until(() => !cloud.hanging().length, 1000)); await sleep(300); assert.deepEqual(cloud.hanging(), []); assert.ok(performance.now() - start < 1500); // And no other one is started.
});
test('한 번에 몇 개씩만 받는다', async t => {
  const root = tempFolder(t), cloud = iCloud(t); for (let i = 0; i < 12; i++) cloud.evict(put(root, `노트 ${i}.md`, `글 ${i}\n`), 'slow'); const { store, vault } = await open(t, root, cloud); let most = 0; const timer = setInterval(() => { most = Math.max(most, vault.cloud.running.size); }, 5); t.after(() => clearInterval(timer));
  assert.ok(await until(() => !store.away().length, 10_000)); assert.ok(most <= 3, String(most)); for (let i = 0; i < 12; i++) assert.equal(store.byPath(`노트 ${i}.md`).content, `글 ${i}\n`);
});
for (const code of ['ETIMEDOUT', 'EDEADLK', 'EACCES']) test(`읽지 못한 폴더의 노트를 삭제된 것으로 보지 않는다: ${code}`, async t => {
  const root = tempFolder(t), cloud = iCloud(t); put(root, '가.md', '1'); put(root, '속/나.md', '2'); const { store, note, vault, texts } = await open(t, root, cloud), { readdir } = fs.promises;
  fs.promises.readdir = async (dir, ...rest) => { if (String(dir) === path.join(root, '속')) throw Object.assign(new Error(code), { code }); return readdir(dir, ...rest); }; t.after(() => { fs.promises.readdir = readdir; });
  await vault.refresh(); await sleep(50); assert.equal(note('나')?.content, '2'); assert.ok(!texts.some(([, text]) => text === null));
  const again = await open(t, root, cloud); assert.equal(again.note('가').content, '1'); fs.promises.readdir = readdir; for (const one of [vault, again.vault]) await one.refresh(); assert.ok(await until(() => again.note('나')?.content === '2')); assert.equal(store.notes.length, 2); // The rest of the folder opens.
});

// ── 3. 열어 둔 노트의 내용이 빠질 때 ──────────────────────────────────────────
test('내용만 빠지거나 돌아온 노트는 다시 읽지 않는다: 노트 2,000개', async t => {
  const root = tempFolder(t), cloud = iCloud(t); for (let i = 0; i < 2000; i++) put(root, `폴더 ${i % 20}/노트 ${i}.md`, `글 ${i}\n`); for (let i = 0; i < 200; i++) put(root, `.folio/authorship/폴더 ${i % 20}/노트 ${i}.json`, recordOf(`글 ${i}\n`));
  const { store, texts, vault, notices } = await open(t, root, cloud); await sleep(1100); const before = store.notes.map(note => note.content).join(''); for (const name of files(root)) cloud.evict(path.join(root, name)); for (let i = 0; i < 200; i++) cloud.evict(path.join(root, `.folio/authorship/폴더 ${i % 20}/노트 ${i}.json`));
  await sleep(600); const start = performance.now(); await vault.refresh(); t.diagnostic(`looking at all of them: ${Math.round(performance.now() - start)} ms`); await sleep(300);
  assert.equal(cloud.asked(), 0); assert.deepEqual(texts, []); assert.deepEqual(notices, []); assert.equal(store.notes.map(note => note.content).join(''), before); assert.equal(store.away().length, 0);
});
test('내용이 빠진 노트에 쓴 글은 파일을 받은 뒤 저장되고, 다른 Mac에서 고친 줄과 합쳐진다', async t => {
  const root = tempFolder(t), cloud = iCloud(t), file = put(root, '가.md', '첫 줄\n\n가운데\n\n끝 줄\n'); const { store, note, notices, texts } = await open(t, root, cloud);
  cloud.evict(file, 'slow'); await sleep(200); assert.equal(note('가').content, '첫 줄\n\n가운데\n\n끝 줄\n'); store.edit(note('가'), '첫 줄 내 글\n\n가운데\n\n끝 줄\n'); await store.flush(); assert.equal(get(root, '가.md'), '첫 줄 내 글\n\n가운데\n\n끝 줄\n');
  cloud.remote(file, '첫 줄 내 글\n\n가운데\n\n끝 줄 다른 Mac\n', 'slow'); store.edit(note('가'), '첫 줄 내 글 더\n\n가운데\n\n끝 줄\n'); await store.flush(); await until(() => get(root, '가.md').includes('다른 Mac')); await store.flush();
  assert.equal(get(root, '가.md'), '첫 줄 내 글 더\n\n가운데\n\n끝 줄 다른 Mac\n'); assert.deepEqual(files(root), ['가.md']); assert.deepEqual(notices, []); assert.ok(!texts.some(([, text]) => !text)); noNul(store, root);
});
test('파일을 받지 못하면 쓴 글이 남고, 알리고, 앱을 다시 열어도 합쳐진다', async t => {
  const root = tempFolder(t), cloud = iCloud(t), journal = journalOf(), file = put(root, '가.md', '첫 줄\n'), other = put(root, '나.md', '나\n'); let first = await open(t, root, cloud, { journal, fetching: { limit: 100 } });
  cloud.evict(file, 'empty'); first.store.edit(first.note('가'), '첫 줄\n쓴 글\n'); first.store.edit(first.note('나'), '나의 새 글\n'); await assert.rejects(first.store.flush(), /iCloud에서 “가” 파일을 받지 못해/);
  assert.equal(first.note('가').content, '첫 줄\n쓴 글\n'); assert.equal(fs.readFileSync(other, 'utf8'), '나의 새 글\n'); assert.match(first.notices.join(), /저장을 기다리고 있습니다.*임시로 보관/); assert.deepEqual(files(root).sort(), ['가.md', '나.md']); assert.equal(first.store.record(first.note('가')).lacking, 'failed');
  await first.store.leave({ kept: true }); await assert.rejects(first.store.leave()); first.store.stopTimers(); first.store.schedule = () => {}; await first.vault.close(); // To another folder, or closed.
  const second = await open(t, root, cloud, { journal, fetching: { limit: 100 } }); assert.ok(second.note('가').away); assert.equal(journal.read(root)[0].text, '첫 줄\n쓴 글\n'); assert.deepEqual(files(root).sort(), ['가.md', '나.md']);
  second.vault.fetcher.limit = 10_000; cloud.mode(file); await second.store.bring(second.note('가')); assert.ok(await until(() => second.note('가').content === '첫 줄\n쓴 글\n')); await second.store.flush(); assert.equal(get(root, '가.md'), '첫 줄\n쓴 글\n'); assert.deepEqual(files(root).sort(), ['가.md', '나.md']); assert.deepEqual(journal.read(root), []);
});
test('휴지통으로 옮길 때 내용이 빠져 있으면 먼저 받고, 못 받으면 그대로 둔다', async t => {
  const root = tempFolder(t), cloud = iCloud(t), text = 'AI 글\n', file = put(root, '가.md', text), record = put(root, '.folio/authorship/가.json', recordOf(text)); const { store, note, vault } = await open(t, root, cloud, { fetching: { limit: 100 } });
  cloud.evict(file, 'empty'); await assert.rejects(store.trash(note('가')), /받지 못해 옮기지 않았습니다/); assert.equal(note('가').content, text); assert.ok(cloud.isAway(file)); cloud.mode(file); vault.fetcher.limit = 10_000; cloud.evict(record);
  await store.trash(note('가')); const item = store.notes.find(note => note.deleted); assert.equal(item.content, text); const back = await store.restore(item); assert.deepEqual(kinds(store, back), [[text.length, 'a']]);
});

// ── 4. 모든 노트를 보는 일 ────────────────────────────────────────────────────
test('이름을 바꾸면 받는 중인 노트를 알리고, 그 링크는 받는 대로 바꾼다', async t => {
  const root = tempFolder(t), cloud = iCloud(t); put(root, '회의.md', '글'); put(root, '여기.md', '[[회의]]'); const file = put(root, '링크.md', '앞 [[회의]] 뒤 [[회의#제목|이름]]\n'); cloud.evict(file, 'hang'); const { store, note } = await open(t, root, cloud, { fetching: { limit: 100_000 } }); store.bringing = 100;
  const { changed, away } = await store.move(note('회의'), { title: '새 이름' }); assert.equal(changed, 1); assert.deepEqual(away.map(item => item.title), ['링크']); assert.equal(note('여기').content, '[[새 이름]]');
  store.edit(note('여기'), note('여기').content + '!'); await store.flush(); assert.equal(get(root, '여기.md'), '[[새 이름]]!');
});
test('받는 대로 바꾸는 링크는 이름을 두 번 바꿔도 맞다', async t => {
  const root = tempFolder(t), cloud = iCloud(t); put(root, '회의.md', '글'); const file = put(root, '링크.md', '앞 [[회의]] 뒤 [[회의#제목|이름]]\n'); cloud.evict(file, 'empty'); const { store, note, notices } = await open(t, root, cloud); store.bringing = 100; assert.ok(await until(() => note('링크').away === 'failed'));
  await store.move(note('회의'), { title: '새 이름' }); await store.move(note('새 이름'), { title: '끝 이름' }); cloud.mode(file); await store.bring(note('링크')); assert.ok(await until(() => note('링크').content.includes('끝 이름')));
  assert.equal(note('링크').content, '앞 [[끝 이름]] 뒤 [[끝 이름#제목|이름]]\n'); await store.flush(); assert.equal(get(root, '링크.md'), '앞 [[끝 이름]] 뒤 [[끝 이름#제목|이름]]\n'); assert.deepEqual(notices, []);
});

// ── 5. folio 명령 ─────────────────────────────────────────────────────────────
const command = (root, cloud, args, input = '') => new Promise(done => { const child = spawn(process.execPath, [fileURLToPath(new URL('../cli/folio.js', import.meta.url)), ...args, '--json'], { cwd: root, env: { ...process.env, ...cloud.env, FOLIO_FETCH_MS: '1500', FOLIO_SETTLE_MS: '300' } }); let out = ''; child.stdout.on('data', data => { out += data; }); child.stdin.end(input); child.on('close', code => done({ ...JSON.parse(out), exit: code })); });
test('folio: 받을 수 있으면 받아서 읽고 쓰고, 못 받으면 쓰지 않고 종료 코드 10이다', async t => {
  const root = tempFolder(t), cloud = iCloud(t); put(root, '.folio/opened', ''); const file = put(root, '가.md', '사람의 글\n'); put(root, '나.md', '찾는 글\n'); put(root, '글.txt', '사람의 글'); cloud.evict(file, 'slow');
  assert.equal((await command(root, cloud, ['read', '가'])).text, '사람의 글\n'); cloud.evict(file); const done = await command(root, cloud, ['append', '가', '--agent', 'claude'], 'AI가 더한 글'); assert.equal(done.exit, 0, JSON.stringify(done)); assert.match(get(root, '가.md'), /^(---[\s\S]*---\n)?사람의 글\n[\s\S]*AI가 더한 글/); assert.ok(done.previous); assert.equal(get(root, done.previous), '사람의 글\n');
  const text = get(root, '가.md'); for (const mode of ['hang', 'empty', 'Operation timed out']) { cloud.evict(file, mode, Buffer.from(text)); const [read, append, replace, search] = await Promise.all([command(root, cloud, ['read', '가']), command(root, cloud, ['append', '가', '--agent', 'claude'], '또'), command(root, cloud, ['replace', '가', '--agent', 'claude', '--passage', path.join(root, '글.txt'), '--replace-owner-text'], '다른 글'), command(root, cloud, ['search', '글'])]);
    for (const result of [read, append, replace]) { assert.equal(result.exit, 10, JSON.stringify(result)); assert.match(result.message, /아직 받지 못한/); } assert.ok(cloud.isAway(file)); assert.equal(search.exit, 0); assert.equal(search.away, 1); assert.match(search.warnings.join(), /노트 1개는 iCloud에서/); assert.deepEqual(search.results.map(item => item.path), ['나.md']); }
  assert.deepEqual(files(root).sort(), ['가.md', '나.md']); assert.deepEqual((await command(root, cloud, ['status', '가'])).away, true);
});
test('folio: 출처 기록만 받지 못했으면 사람의 글을 출처 모름으로 보고 바꾸지 않는다', async t => {
  const root = tempFolder(t), cloud = iCloud(t), text = '사람의 글\n'; put(root, '.folio/opened', ''); put(root, '가.md', text); const record = put(root, '.folio/authorship/가.json', recordOf(text, [[text.length, 'me']], {})), bytes = fs.readFileSync(record); cloud.evict(record, 'empty');
  const result = await command(root, cloud, ['append', '가', '--agent', 'claude'], 'AI'); assert.equal(result.exit, 10); assert.equal(get(root, '가.md'), text); cloud.mode(record); assert.deepEqual((await command(root, cloud, ['read', '가'])).kinds, { me: 100 }); assert.deepEqual(fs.readFileSync(record), bytes);
});

test('여러 번 받지 못한 파일도 다시 여기에 있으면 기다리던 글이 저절로 저장된다', async t => {
  const root = tempFolder(t), cloud = iCloud(t), file = put(root, '가.md', '첫 줄\n'), { store, note, vault } = await openStore(t, root, { cloud: cloud.cloud(), fetching: { pauses: [50, 50] } }); await sleep(1200); let skip = 0; const { now } = store; store.now = () => now() + skip;
  cloud.evict(file, 'empty'); store.edit(note('가'), '첫 줄\n쓴 글\n'); for (let i = 0; i < 4; i++) { await store.flush().catch(() => {}); await sleep(300); skip += 61_000; } const record = store.record(note('가')); assert.equal(record.lacking, 'failed'); assert.equal(record.lackTries, 3); assert.ok(cloud.isAway(file));
  cloud.mode(file); spawnSync(path.join(cloud.tools, 'cat'), [file]); assert.ok(!cloud.isAway(file)); // Finder has opened it.
  assert.ok(await until(() => get(root, '가.md') === '첫 줄\n쓴 글\n', 3000)); assert.equal(record.lacking, ''); assert.equal(vault.fetcher.jobs.size, 0); await store.flush();
});

for (const how of ['밖에서 이름을 바꿈', '밖에서 지움']) test(`받지 못한 노트에 임시로 보관한 글은 노트의 이름이 바뀌거나 노트가 없어져도 그 자리에서 돌아온다: ${how}`, async t => {
  const root = tempFolder(t), cloud = iCloud(t), journal = journalOf(), file = put(root, '가.md', '첫 줄\n\n끝 줄\n'), options = { journal, fetching: { limit: 10_000, pauses: [60_000] } };
  { const first = await open(t, root, cloud, options); await sleep(1200); cloud.evict(file, 'empty'); first.store.edit(first.note('가'), '첫 줄\n쓴 글\n\n끝 줄\n', { runs: [[4, 'u'], [4, 'm'], [5, 'u']], origins: {} }); first.store.writeJournal(); first.store.stopTimers(); first.store.schedule = () => {}; first.store.lack = () => {}; await first.vault.close(); }
  const { store, note, notices, vault } = await open(t, root, cloud, options); await sleep(1200); assert.ok(note('가').away); assert.equal(store.kept.length, 1); const item = note('가'), to = path.join(root, '새 이름.md');
  if (how === '밖에서 지움') { fs.unlinkSync(file); assert.ok(await until(() => note('가')?.content.includes('쓴 글'))); assert.match(notices.join(), /되살렸습니다/); assert.equal(get(root, '가.md'), '첫 줄\n쓴 글\n\n끝 줄\n'); assert.deepEqual(journal.read(root), []); return; }
  fs.renameSync(file, to); assert.ok(await until(() => note('새 이름') === item)); assert.equal(journal.read(root)[0].path, '새 이름.md'); // Also if the app ends now.
  cloud.mode(to); await vault.fetch('새 이름.md'); assert.ok(await until(() => !item.away)); await store.flush(); assert.ok(await until(() => get(root, '새 이름.md').includes('쓴 글'))); assert.deepEqual(files(root), ['새 이름.md']); assert.ok(kinds(store, item).some(([length, mark]) => length === 4 && mark === 'm')); assert.equal(store.kept.length, 0); assert.deepEqual(journal.read(root), []);
});

// ── 6. 출처 기록 ──────────────────────────────────────────────────────────────
test('여기에 없거나 읽히지 않는 기록 위에 새 기록을 쓰지 않는다', async t => {
  const root = tempFolder(t), cloud = iCloud(t), text = 'AI 글\n'; put(root, '가.md', text); const record = put(root, '.folio/authorship/가.json', recordOf(text)); cloud.evict(record, 'empty'); const { store, note } = await open(t, root, cloud, { journal: journalOf() }); store.recordRetry = 100;
  assert.equal(note('가').away, ''); assert.ok(store.record(note('가')).waiting); assert.equal(store.confirm([note('가')]).count, 0); store.edit(note('가'), text + '내 글\n', { runs: [[text.length, 'u'], [4, 'm']], origins: {} }); await store.flush().catch(() => {}); assert.equal(get(root, '가.md'), text + '내 글\n'); assert.ok(cloud.isAway(record));
  cloud.mode(record); await store.bridge.fetch('가.md'); assert.ok(await until(() => kinds(store, note('가'))[0][1] === 'a')); await store.flush(); assert.ok(await until(() => { const now = JSON.parse(fs.readFileSync(record, 'utf8')); return now.text === text + '내 글\n' && now.runs[0][1] === 'ai' && now.runs[1][1] === 'me'; }));
});
test('깨진 기록은 새 기록으로 바꾸지 않고 옆에 둔다', async t => {
  const root = tempFolder(t); put(root, '가.md', '글\n'); put(root, '.folio/authorship/가.json', '{"version":1,"te'); const { store, note } = await openStore(t, root); store.edit(note('가'), '글\n내 글\n', { runs: [[2, 'u'], [4, 'm']], origins: {} }); await store.flush();
  const names = fs.readdirSync(path.join(root, '.folio/authorship')); assert.equal(names.length, 2); assert.equal(get(root, '.folio/authorship/' + names.find(name => name !== '가.json')), '{"version":1,"te'); assert.equal(JSON.parse(get(root, '.folio/authorship/가.json')).text, '글\n내 글\n');
});
test('다른 Mac이 쓴 기록 “가 2.json”의 출처도 노트에 붙는다', async t => {
  const root = tempFolder(t), text = 'AI 글\n내 글\n'; put(root, '가.md', text); put(root, '.folio/authorship/가.json', recordOf(text, [[5, 'unknown'], [4, 'me']], {})); const { store, note } = await openStore(t, root); assert.deepEqual(kinds(store, note('가')), [[5, 'u'], [4, 'm']]);
  put(root, '.folio/authorship/가 2.json', recordOf(text, [[5, 'ai', 'x1'], [4, 'unknown']])); assert.ok(await until(() => kinds(store, note('가'))[0][1] === 'a')); assert.deepEqual(kinds(store, note('가')), [[5, 'a'], [4, 'm']]); await store.flush();
  const again = await openStore(t, root); assert.deepEqual(kinds(again.store, again.note('가')), [[5, 'a'], [4, 'm']]);
});
for (const known of ['기록 없음', '출처 모름', '내 글', 'AI', '인용']) for (const late of [false, true]) test(`지운 노트 “회의 2”의 기록은 글이 다른 “회의”의 출처를 바꾸지 않는다: ${known}${late ? ', 열어 둔 동안' : ''}`, async t => {
  const root = tempFolder(t), same = '다음 주 월요일까지 예산안을 다시 검토한다.\n', other = '둘이 함께 쓰는 문장입니다.\n', text = '회의에서 적은 내용\n\n' + same + '\n' + other, left = same + '\n' + other, kind = { '출처 모름': 'unknown', '내 글': 'me', AI: 'ai', 인용: 'quote' }[known], origins = { ...AI, q1: { kind: 'quote', how: 'person' } }; put(root, '.folio/opened', ''); put(root, '회의.md', text);
  if (kind) put(root, '.folio/authorship/회의.json', recordOf(text, [[text.length, kind, ...(kind === 'ai' ? ['x1'] : kind === 'quote' ? ['q1'] : [])]], origins));
  const copy = recordOf(left, [[same.length, known === 'AI' ? 'me' : 'ai', ...(known === 'AI' ? [] : ['x1'])], [1, 'unknown', 'h1'], [other.length, 'me']], { ...AI, h1: { kind: 'unknown', how: 'human' } }), leave = () => put(root, '.folio/authorship/회의 2.json', copy); if (!late) leave();
  const { store, note } = await openStore(t, root); if (late) { await sleep(200); leave(); } await sleep(300); await store.flush();
  assert.deepEqual(kinds(store, note('회의')), [[text.length, { me: 'm', ai: 'a', quote: 'q' }[kind] ?? 'u']]); assert.ok(!store.isClaimed(note('회의'))); assert.equal(get(root, '.folio/authorship/회의 2.json'), copy); // Stays where it is.
});
test('글이 똑같은 “가 2.json”은 출처를 모르는 글자에만 붙는다', async t => {
  const root = tempFolder(t), cloud = iCloud(t), text = '내 글\nAI 글\n인용\n모름\n둘째 모름\n', origins = { ...AI, q1: { kind: 'quote', how: 'person' } }; put(root, '.folio/opened', ''); const own = recordOf(text, [[4, 'me'], [5, 'ai', 'x1'], [3, 'quote', 'q1'], [9, 'unknown']], origins), copy = recordOf(text, [[4, 'ai', 'x1'], [5, 'me'], [3, 'ai', 'x1'], [3, 'me'], [6, 'ai', 'x1']], origins);
  for (const name of ['가', '나', '다']) { put(root, name + '.md', text); put(root, `.folio/authorship/${name}.json`, own); } put(root, '.folio/authorship/가 2.json', copy); put(root, '.folio/authorship/나 2.json', copy); const waiting = path.join(root, '.folio/authorship/나.json'); cloud.evict(waiting, 'empty');
  const { store, note, vault } = await open(t, root, cloud), right = [[4, 'm'], [5, 'a'], [3, 'q'], [3, 'm'], [6, 'a']]; assert.deepEqual(kinds(store, note('가')), right); assert.deepEqual(kinds(store, note('나')), [[text.length, 'u']]); // Its own record has to come first.
  cloud.mode(waiting); await vault.fetch('나.md'); assert.ok(await until(() => !store.record(note('나')).waiting)); assert.deepEqual(kinds(store, note('나'))[0], [4, 'm']);
  put(root, '.folio/authorship/다 2.json', copy); assert.ok(await until(() => kinds(store, note('다')).at(-1)[1] === 'a')); assert.deepEqual(kinds(store, note('다')), right); await store.flush(); assert.equal(get(root, '.folio/authorship/다 2.json'), copy);
  const again = await openStore(t, root); for (const name of ['가', '나', '다']) assert.deepEqual(kinds(again.store, again.note(name)), right, name);
});
test('Obsidian 플러그인과 folio 명령도 지운 노트 “회의 2”의 기록에서 내 글을 받지 않는다', async t => {
  const root = tempFolder(t), cloud = iCloud(t), same = '다음 주 월요일까지 예산안을 다시 검토한다.\n', text = '에이전트가 정리한 내용\n\n' + same; put(root, '.folio/opened', ''); put(root, '회의.md', text); put(root, '.folio/authorship/회의 2.json', recordOf(same, [[same.length, 'me']], {}));
  const notes = new Notes(root, { shows: () => true }); t.after(() => notes.close()); await notes.start(); assert.deepEqual(notes.get('회의.md').marks.runs, [[text.length, 'u']]);
  const read = await command(root, cloud, ['read', '회의']); assert.equal(read.exit, 0); assert.ok(!JSON.stringify(read).includes('"me"'), JSON.stringify(read));
});
test('“가 2.json”의 내 글은 노트의 글이 그 기록의 글과 똑같을 때만 붙고, 기다리는 기록을 대신하지 않는다', async t => {
  const root = tempFolder(t), cloud = iCloud(t), text = '내 글\n'; put(root, '.folio/opened', ''); put(root, '가.md', text); put(root, '나.md', text + '더\n'); for (const name of ['가', '나']) { put(root, `.folio/authorship/${name}.json`, recordOf(get(root, name + '.md'), [[get(root, name + '.md').length, 'unknown']], {})); put(root, `.folio/authorship/${name} 2.json`, recordOf(text, [[text.length, 'me']], {})); }
  put(root, '다.md', text); cloud.evict(put(root, '.folio/authorship/다.json', recordOf(text)), 'empty'); put(root, '.folio/authorship/다 2.json', recordOf('AI 글\n다른 글\n', [[5, 'ai', 'x1'], [5, 'me']]));
  const { store, note } = await open(t, root, cloud); assert.deepEqual(kinds(store, note('가')), [[4, 'm']]); assert.deepEqual(kinds(store, note('나')), [[6, 'u']]); assert.ok(store.record(note('다')).waiting); assert.equal(store.confirm([note('다')]).count, 0);
  fs.writeFileSync(path.join(root, '나.md'), text); assert.ok(await until(() => note('나').content === text)); await store.flush(); const again = await openStore(t, root); assert.deepEqual(kinds(again.store, again.note('나')), [[4, 'm']]); // Now it is that text.
});
test('저장한 바로 뒤에 다른 프로그램이 바꿔 놓은 노트와 기록과 생각 기록을 놓치지 않는다', async t => {
  const root = tempFolder(t), text = 'AI 글\n', note1 = put(root, '가.md', '첫 줄\n'), note2 = put(root, '나.md', text), record = put(root, '.folio/authorship/나.json', recordOf(text, [[text.length, 'unknown']], {})), growth = path.join(root, '.folio/growth/나.json'), { store, note, vault } = await openStore(t, root); await sleep(1200);
  const { renameSync } = fs, theirs = new Map(), place = (file, made) => theirs.set(file, made); t.after(() => { fs.renameSync = renameSync; });
  fs.renameSync = (from, to) => { renameSync(from, to); const make = theirs.get(to); if (make) { theirs.delete(to); fs.writeFileSync(to + '.x', make(fs.readFileSync(to, 'utf8'))); renameSync(to + '.x', to); } };
  place(note1, () => '첫 줄\n내 글\n다른 앱의 글\n'); place(record, now => { const { text: all } = JSON.parse(now); return recordOf(all, [[5, 'ai', 'x1'], [all.length - 5, 'unknown']]); }); place(growth, now => { const value = JSON.parse(now); return JSON.stringify({ ...value, entries: [...value.entries, { ...value.entries[0], id: 'two' }] }); });
  store.edit(note('가'), '첫 줄\n내 글\n'); store.edit(note('나'), text + '더\n'); await store.flush(); await store.addGrowth(note('나'), [{ id: 'one', type: 'thought', time: '2026-12-01T00:00:00.000Z', day: '2026-12-01', sources: [], subject: '나' }]); assert.equal(theirs.size, 0); fs.renameSync = renameSync;
  await sleep(300); await vault.refresh(); assert.ok(await until(() => note('가').content.includes('다른 앱의 글'), 2000), '노트'); assert.ok(await until(() => kinds(store, note('나'))[0][1] === 'a', 2000), '기록'); assert.ok(await until(() => store.growthOf(note('나')).some(({ id }) => id === 'two'), 2000), '생각 기록'); assert.ok(fs.existsSync(note2));
});
test('기록보다 이름이 먼저 바뀐 노트도 기록이 오면 다시 찾는다', async t => {
  const root = tempFolder(t), cloud = iCloud(t), text = 'AI 글\n'; put(root, '새 이름.md', text); cloud.evict(put(root, '.folio/authorship/옛 이름.json', recordOf(text)), 'slow'); const { store, note } = await open(t, root, cloud); assert.ok(await until(() => kinds(store, note('새 이름'))[0][1] === 'a'));
});
test('처음 연 폴더에서 아직 받지 못한 human 노트도 받은 뒤 확정할 수 있고, 그사이 바뀐 노트는 아니다', async t => {
  const root = tempFolder(t), cloud = iCloud(t), human = '---\nauthorship: human\n---\n내가 쓴 글\n', a = put(root, '가.md', human), b = put(root, '나.md', human + '둘\n'); cloud.evict(a, 'hang'); cloud.evict(b, 'hang'); { const first = await open(t, root, cloud); await first.vault.close(); }
  cloud.mode(a); cloud.remote(b, human + '남이 더한 글\n'); const { store, note } = await open(t, root, cloud); assert.ok(await until(() => !store.away().length)); assert.ok(store.isClaimed(note('가'))); assert.ok(!store.isClaimed(note('나')));
});
test('처음 본 노트의 목록이 늦게 와도, 그사이 같은 이름으로 생긴 다른 글은 human으로 보지 않는다', async t => {
  const root = tempFolder(t), cloud = iCloud(t), human = '---\nauthorship: human\n---\n내가 쓴 글\n', made = '---\nauthorship: human\n---\n에이전트가 새로 만든 글\n'; for (const name of ['그대로', '새로 만듦', '바꿔 씀']) put(root, name + '.md', human); { const first = await open(t, root, cloud); await first.vault.close(); }
  const list = path.join(root, '.folio/first-seen.json'); cloud.evict(list, 'empty'); const { store, note, vault } = await open(t, root, cloud); await sleep(1200); assert.ok(!store.isClaimed(note('그대로')));
  fs.writeFileSync(path.join(root, '바꿔 씀.md'), made); fs.unlinkSync(path.join(root, '새로 만듦.md')); assert.ok(await until(() => !note('새로 만듦'))); put(root, '새로 만듦.md', made); assert.ok(await until(() => note('새로 만듦')?.content === made && note('바꿔 씀').content === made));
  cloud.mode(list); await vault.want(list, { first: true }); assert.ok(await until(() => store.isClaimed(note('그대로')))); for (const name of ['새로 만듦', '바꿔 씀']) assert.ok(!store.isClaimed(note(name)), name);
});
test('Obsidian 플러그인: 여기에 없는 노트의 기록이 출처 모름으로 바뀌지 않는다', async t => {
  const root = tempFolder(t), cloud = iCloud(t), text = 'AI 글\n', previous = process.env.FOLIO_CLOUD_TEST; process.env.FOLIO_CLOUD_TEST = cloud.tools; t.after(() => { if (previous === undefined) delete process.env.FOLIO_CLOUD_TEST; else process.env.FOLIO_CLOUD_TEST = previous; });
  put(root, '.folio/opened', ''); const names = ['둘 다 없음', '기록만 없음', '글만 없음']; for (const name of names) { const file = put(root, name + '.md', text), record = put(root, `.folio/authorship/${name}.json`, recordOf(text)); if (name !== '기록만 없음') cloud.evict(file, 'hang'); if (name !== '글만 없음') cloud.evict(record, 'slow'); }
  const notes = new Notes(root, { shows: () => true }); t.after(() => notes.close()); notes.saveDelay = 50; await notes.start();
  for (const name of names) { const note = notes.get(name + '.md'); notes.opened(note, text, { runs: [[text.length, 'u']], origins: {} }); notes.edited(note, text + '내 글', { runs: [...note.marks.runs, [3, 'm']], origins: note.marks.origins }); }
  await sleep(1500); for (const name of names) { const note = notes.get(name + '.md'); assert.deepEqual(note.marks.runs.map(([length, mark]) => [length, mark[0]]), [[text.length, 'a'], [3, 'm']], name); assert.ok(fs.readFileSync(path.join(root, `.folio/authorship/${name}.json`), 'utf8').includes('"ai"'), name); }
});

// ── 7. `.folio`의 나머지 ──────────────────────────────────────────────────────
test('즐겨찾기 목록이 아직 여기에 없으면 새 목록으로 바꾸지 않는다', async t => {
  const root = tempFolder(t), cloud = iCloud(t); put(root, '가.md', '1'); put(root, '나.md', '2'); const state = put(root, '.folio/state.json', JSON.stringify({ version: 1, starred: ['가.md'] })); cloud.evict(state, 'empty'); const { store, note } = await open(t, root, cloud, { fetching: { pauses: [600, 600] } });
  await assert.rejects(store.star(note('나')), /즐겨찾기 목록을 아직/); assert.ok(cloud.isAway(state)); cloud.mode(state); assert.ok(await until(() => note('가').star)); assert.ok(await until(() => { const list = JSON.parse(fs.readFileSync(state, 'utf8')).starred; return list.includes('가.md') && list.includes('나.md'); }));
});
test('읽을 수 없는 즐겨찾기 목록은 옆에 보관하고, 덜 읽힌 목록은 바꾸지 않는다', async t => {
  const root = tempFolder(t), state = path.join(root, '.folio/state.json'); for (const name of ['가', '나']) put(root, name + '.md', name); put(root, '.folio/state.json', '{"version":1,"starred":["가.md"'); const { store, note, notices } = await openStore(t, root); await store.star(note('나'));
  const kept = fs.readdirSync(path.join(root, '.folio')).filter(name => name.startsWith('state (')); assert.equal(kept.length, 1); assert.equal(get(root, '.folio/' + kept[0]), '{"version":1,"starred":["가.md"'); assert.deepEqual(JSON.parse(get(root, '.folio/state.json')).starred, ['나.md']); assert.ok(notices.some(text => text.includes(kept[0])));
  const { readFileSync } = fs; let cut = true; fs.readFileSync = (file, ...rest) => { const bytes = readFileSync(file, ...rest); return cut && file === state ? bytes.subarray(0, 0) : bytes; }; t.after(() => { fs.readFileSync = readFileSync; }); // iCloud has answered with nothing.
  await assert.rejects(store.star(note('가')), /즐겨찾기 목록을 아직/); cut = false; assert.deepEqual(JSON.parse(get(root, '.folio/state.json')).starred, ['나.md']); assert.equal(fs.readdirSync(path.join(root, '.folio')).filter(name => name.startsWith('state')).length, 2);
});
test('기록의 노트를 찾는 동안 다른 앱이 바꾼 노트를 놓치지 않는다', async t => {
  const root = tempFolder(t), old = 'AAAA 1234\n', now = 'BBBB 5678\n'; put(root, '.folio/opened', ''); const file = put(root, '가.md', old), { note, vault } = await openStore(t, root); await sleep(1200); vault.ready = false; await sleep(50);
  fs.writeFileSync(file, now); put(root, '.folio/authorship/딴것.json', recordOf('CCCC 9999\n')); vault.known.get('가.md').stamp = FolderVault.stamp(fs.statSync(file)).replace(/:[^:]*$/, ':1'); await sleep(150); vault.pending.clear(); vault.rescan = false; vault.pendingRecords.add('딴것.json'); vault.ready = true; await vault.check();
  vault.pending.add('가.md'); await vault.check(); assert.ok(await until(() => note('가').content === now, 2000));
});
test('생각 기록이 늦게 와도 덮어쓰지 않고, “가 2.json”도 합친다', async t => {
  const root = tempFolder(t), cloud = iCloud(t), entry = id => ({ id, type: 'thought', time: '2026-12-01T00:00:00.000Z', day: '2026-12-01', sources: [], subject: '가' }), text = '한 노트의 글이 충분히 길어야 합니다. 스물네 글자가 넘는 문장입니다.\n', growth = id => { const about = text; return JSON.stringify({ version: 1, seen: { time: '2026-12-01T00:00:00.000Z', print: '', about }, entries: [entry(id)] }); };
  put(root, '가.md', text); const file = put(root, '.folio/growth/가.json', growth('one')); put(root, '.folio/growth/가 2.json', growth('two')); cloud.evict(file, 'slow'); const { store, note } = await open(t, root, cloud); await store.addGrowth(note('가'), [entry('three')]).catch(() => {});
  assert.ok(await until(() => store.growthOf(note('가')).some(item => item.id === 'one'))); await store.saveAllGrowth(); const ids = () => JSON.parse(fs.readFileSync(file, 'utf8')).entries.map(item => item.id).sort(); assert.ok(await until(() => ids().includes('one') && ids().includes('three')), String(ids())); await store.findGrowth(); assert.deepEqual(ids().filter(id => id === 'two').length + Number(fs.existsSync(path.join(root, '.folio/growth/가 2.json'))), 1);
});

// ── 8. iCloud가 만든 “이름 2.md” ──────────────────────────────────────────────
test('두 Mac이 쓴 노트가 “가 2.md”로 갈라져도 이름 변경으로 보지 않는다', async t => {
  const root = tempFolder(t), file = put(root, '가.md', '내 글\n'); put(root, '링크.md', '[[가]]'); const { store, note } = await openStore(t, root), { id } = note('가'); await store.star(note('가'));
  fs.renameSync(file, path.join(root, '가 2.md')); await sleep(500); put(root, '가.md', '다른 Mac의 글\n'); assert.ok(await until(() => note('가 2') && note('가')?.content === '다른 Mac의 글\n'));
  assert.equal(note('가').id, id); assert.ok(note('가').star); assert.equal(note('가 2').content, '내 글\n'); assert.equal(note('링크').content, '[[가]]'); assert.deepEqual(files(root).sort(), ['가 2.md', '가.md', '링크.md']);
  fs.renameSync(path.join(root, '링크.md'), path.join(root, '링크 2.md')); assert.ok(await until(() => note('링크 2') && !note('링크'), 5000)); // A real rename of this kind is still followed.
});

for (const [to, way] of [['회의 2', '저장이 먼저'], ['회의 2', '계속 입력'], ['새 회의', '저장이 먼저']]) test(`입력하는 동안 다른 프로그램이 이름을 바꿔도 노트가 둘이 되지 않는다: ${to}, ${way}`, async t => {
  const root = tempFolder(t); put(root, '회의.md', '첫 줄\n'); const { store, note, notices } = await openStore(t, root); await sleep(1200); const item = note('회의'); let all = '첫 줄\n';
  store.edit(item, all += '하나 '); await store.flush(); fs.renameSync(path.join(root, '회의.md'), path.join(root, to + '.md'));
  store.edit(item, all += '둘 '); await store.enqueue(() => store.saveDirty()); assert.ok(!fs.existsSync(path.join(root, '회의.md'))); // Before anybody has seen the new name.
  if (way === '계속 입력') for (let i = 0; i < 20; i++) { store.edit(item, all += `낱말${i} `); await sleep(60); await store.enqueue(() => store.saveDirty()); }
  assert.ok(await until(() => note(to) === item)); await store.flush(); assert.deepEqual(files(root), [to + '.md']); assert.equal(get(root, to + '.md'), all); assert.deepEqual(notices, []);
});
test('“이름 2.md”가 이름 변경인지 기다리는 동안에도 다른 노트의 변경은 바로 보인다', async t => {
  const root = tempFolder(t); put(root, '회의.md', '회의 글\n'); put(root, '다른 노트.md', '옛 글\n'); const { note, store } = await openStore(t, root); await sleep(1200);
  fs.unlinkSync(path.join(root, '회의.md')); put(root, '회의 7.md', '새로운 다른 글\n'); put(root, '다른 노트.md', '바뀐 글\n'); assert.ok(await until(() => note('다른 노트').content === '바뀐 글\n', 1000)); assert.ok(note('회의')); // Not known yet.
  assert.ok(await until(() => note('회의 7') && !note('회의'), 5000)); assert.equal(store.notes.length, 2);
});

// ── 10. 폴더 사이를 오갈 때 ───────────────────────────────────────────────────
test('전에 연 폴더의 소식은 지금 폴더의 노트에 들어가지 않는다', async t => {
  const root = tempFolder(t); put(root, '가.md', '1'); let send; const { bridge, vault } = await openStore(t, root); bridge.onChange = fn => { send = fn; }; const { NoteStore } = await import('../store.js'), store = new NoteStore(bridge); t.after(() => store.stopTimers());
  const late = folder => ({ root: folder, late: [{ ...vault.read('가.md'), path: '다른 폴더의 노트.md', title: '다른 폴더의 노트', text: '늦은 글' }] }); send(late('/다른 폴더')); await store.load(); send(late('/다른 폴더')); await store.enqueue(() => {}); assert.deepEqual(files(root), ['가.md']); send(late(root)); await store.enqueue(() => {}); assert.equal(files(root).length, 2);
});
test('폴더 셋을 빠르게 오가도 저장하지 못한 글이 제 폴더에 남는다', async t => {
  const cloud = iCloud(t), journal = journalOf(), roots = [1, 2, 3].map(() => tempFolder(t)); for (const [i, root] of roots.entries()) { put(root, '같은 이름.md', `폴더 ${i}\n`); put(root, '멈춘 노트.md', '글\n'); cloud.evict(path.join(root, '멈춘 노트.md'), 'hang'); }
  for (const i of [0, 1, 2, 0, 1, 0, 2]) { const start = performance.now(), one = await open(t, roots[i], cloud, { journal }); const now = one.note('같은 이름'); one.store.edit(now, now.content + `글 ${i}\n`); if (i === 0) cloud.isAway(path.join(roots[0], '같은 이름.md')) || cloud.evict(path.join(roots[0], '같은 이름.md'), 'empty'); await one.store.leave({ kept: true }); one.store.stopTimers(); await one.vault.close(); assert.ok(performance.now() - start < 12_000); }
  assert.equal(get(roots[1], '같은 이름.md'), '폴더 1\n글 1\n글 1\n'); assert.equal(get(roots[2], '같은 이름.md'), '폴더 2\n글 2\n글 2\n'); cloud.mode(path.join(roots[0], '같은 이름.md')); const last = await open(t, roots[0], cloud, { journal }); assert.ok(await until(() => last.note('같은 이름').content.startsWith('폴더 0\n글 0\n'))); await last.store.flush(); assert.deepEqual(files(roots[0]).sort(), ['같은 이름.md', '멈춘 노트.md']); assert.ok(!allText(roots[0]).includes('글 1'));
});

// ── 9. 방금 쓴 낱말이 다른 낱말 속에 묻힐 때 ──────────────────────────────────
for (const [typed, older, kept] of [['회의 3시', '회의 13시 30분', true], ['3시', '33시', true], ['일', '수요일', true], ['회의 3시', '회의 3시 30분', false], ['3시', '오전 3시', false], ['회의', '회의를 한다', false]]) test(`방금 쓴 낱말을 옛 파일이 바꿀 때: “${typed}” → “${older}”`, async t => {
  const root = tempFolder(t), file = put(root, '가.md', '때: \n'), { store, note } = await openStore(t, root); store.edit(note('가'), `때: ${typed}\n`); await store.flush(); await sleep(50);
  put(root, 'old', `때: ${older}\n`); const then = new Date(Date.now() - 60_000); fs.utimesSync(path.join(root, 'old'), then, then); fs.renameSync(path.join(root, 'old'), file);
  assert.ok(await until(() => note('가').content === `때: ${older}\n`)); await store.flush(); await sleep(50); const copies = files(root).filter(name => name !== '가.md'); assert.equal(copies.length, kept ? 1 : 0, copies.join()); if (kept) assert.equal(get(root, copies[0]), `때: ${typed}\n`);
});
