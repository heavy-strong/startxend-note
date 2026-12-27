// Text that another program writes into the file Folio has just replaced: a complete copy or a clear message, never an empty file.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { FolderVault } from '../desktop/folder-vault.mjs';
import { allText, openStore, sleep, tempFolder, until } from './helpers.mjs';

const history = root => fs.readdirSync(path.join(root, '.folio/history'), { recursive: true, withFileTypes: true }).filter(item => item.isFile()).map(item => ({ name: item.name.normalize('NFC'), text: fs.readFileSync(path.join(item.parentPath, item.name), 'utf8') }));
const lateCopies = root => history(root).filter(({ name }) => name.startsWith('늦은 쓰기')).map(({ text }) => text);
/** The other program has the file open while Folio replaces it. */
function writer(t, file) { const fd = fs.openSync(file, 'r+'); let open = true; t.after(() => open && fs.closeSync(fd)); return { write(text) { fs.ftruncateSync(fd); fs.writeSync(fd, text, 0, 'utf8'); }, close() { open = false; fs.closeSync(fd); } }; }
/** From now on each new file in the history stays empty: the disk is full. */
function fullDisk(t) { const { writeFileSync } = fs; fs.writeFileSync = (file, bytes, options) => { if (!String(file).includes('/history/')) return writeFileSync(file, bytes, options); writeFileSync(file, '', options); throw Object.assign(new Error('ENOSPC: no space left on device'), { code: 'ENOSPC' }); }; const end = () => { fs.writeFileSync = writeFileSync; }; t.after(end); return end; }

test('이전 파일에 계속 쓰는 앱의 마지막 글까지 보관하고, 노트에 없을 수 있다고 알린다', async t => {
  const root = tempFolder(t), file = path.join(root, '가.md'); fs.writeFileSync(file, '첫 줄\n\n끝\n'); const { store, note, notices } = await openStore(t, root), other = writer(t, file); store.edit(note('가'), '첫 줄 폴리오\n\n끝\n'); await store.flush();
  let last = ''; for (let i = 0; i < 100; i++) { other.write(last = `첫 줄\n\n끝 v${i}\n`); await sleep(30); } other.close();
  assert.deepEqual(lateCopies(root), [last]); assert.match(notices.join('\n'), /계속 쓰고 있어서.*\.folio\/history\//); assert.match(allText(root), /폴리오/);
});
test('잠시 뒤에 멈춘 앱의 글은 다 쓴 뒤에 합치고, 따로 알리지 않는다', async t => {
  const root = tempFolder(t), file = path.join(root, '가.md'); fs.writeFileSync(file, '첫 줄\n\n끝\n'); const { store, note, notices } = await openStore(t, root), other = writer(t, file); store.edit(note('가'), '첫 줄 폴리오\n\n끝\n'); await store.flush();
  await sleep(1350); for (const text of ['', '첫 줄\n\n끝 하', '첫 줄\n\n끝 하나', '첫 줄\n\n끝 하나 둘\n']) { other.write(text); await sleep(70); } other.close();
  assert.ok(await until(() => note('가').content.includes('하나 둘'))); assert.equal(note('가').content, '첫 줄 폴리오\n\n끝 하나 둘\n'); assert.deepEqual(lateCopies(root), ['첫 줄\n\n끝 하나 둘\n']); assert.deepEqual(notices, []);
});
test('디스크가 가득 차도 늦게 쓴 글은 온전히 보관한다', async t => {
  const root = tempFolder(t), file = path.join(root, '가.md'), text = '늦게 쓴 글\n'.repeat(500); fs.writeFileSync(file, '첫 줄\n'); const late = [], vault = new FolderVault(root, { onChange: change => late.push(...change.late ?? []) }), other = writer(t, file);
  vault.save('가.md', '폴리오\n', vault.read('가.md').hash); other.write(text); other.close(); fullDisk(t); await vault.close(); assert.deepEqual(lateCopies(root), [text]); assert.deepEqual(late.map(item => [item.text, item.told]), [[text, undefined]]);
});
test('늦게 쓴 글을 보관할 수 없으면 그렇다고 알리고, 글은 노트로 전한다', async t => {
  const root = tempFolder(t), file = path.join(root, '가.md'); fs.writeFileSync(file, '첫 줄\n\n끝\n'); const { store, vault, note, notices } = await openStore(t, root), other = writer(t, file); store.edit(note('가'), '첫 줄 폴리오\n\n끝\n'); await store.flush();
  other.write('첫 줄\n\n끝 늦은 글\n'); other.close(); const { ownFolder } = vault; vault.ownFolder = function (name, ...rest) { if (name === 'history') throw new Error('disk full'); return ownFolder.call(this, name, ...rest); };
  assert.ok(await until(() => note('가').content === '첫 줄 폴리오\n\n끝 늦은 글\n')); await store.enqueue(() => {}); assert.match(notices.join('\n'), /“가” 노트에 늦게 쓴 글을 .*보관하지 못했습니다.*disk full/); assert.deepEqual(lateCopies(root), []);
});
test('디스크가 가득 차서 버전을 남기지 못하면 빈 파일도 남기지 않고, 자리가 나면 다시 남긴다', t => {
  const root = tempFolder(t); fs.writeFileSync(path.join(root, '가.md'), '원래 글\n'); const errors = [], vault = new FolderVault(root, { onError: error => errors.push(error.code) }), { hash } = vault.read('가.md'), end = fullDisk(t);
  vault.keepHistory('가.md', Buffer.from('원래 글\n')); assert.throws(() => vault.keepVersion('가.md', hash, '추가 전'), { code: 'ENOSPC' }); assert.deepEqual(history(root), []); assert.deepEqual(errors, ['ENOSPC']);
  end(); vault.keepHistory('가.md', Buffer.from('원래 글\n')); assert.deepEqual(history(root), [{ name: '가.md', text: '원래 글\n' }]); return vault.close();
});

// ── What is no text ────────────────────────────────────────────────────────
const KOREAN = Buffer.from([0xc7, 0xd1, 0xb1, 0xdb]), OURS = '내 글 하나\n\n내 글 둘\n', NO_TEXT = [['UTF-8이 아닌 글', KOREAN], ['BOM뿐인 빈 글', Buffer.from('\ufeff')], ['NUL뿐인 내용', Buffer.alloc(200)], ['BOM 없는 UTF-16 글', Buffer.from('my text one\nx', 'utf16le')], ['20MB가 넘는 글', Buffer.alloc(20 * 1024 * 1024 + 1, 97)]];
const lateFiles = root => fs.readdirSync(path.join(root, '.folio/history'), { recursive: true }).map(String).filter(name => path.basename(name).normalize('NFC').startsWith('늦은 쓰기')).map(name => fs.readFileSync(path.join(root, '.folio/history', name)));
const bytesInto = (fd, bytes) => { fs.ftruncateSync(fd); fs.writeSync(fd, bytes, 0, bytes.length, 0); };
/** Each reading of the replaced file goes wrong; every other file is read as usual. */
function badReads(t, answer) { const { readFileSync } = fs; fs.readFileSync = (file, ...rest) => String(file).endsWith('.old') ? answer() : readFileSync(file, ...rest); t.after(() => { fs.readFileSync = readFileSync; }); }

for (const [name, bytes] of NO_TEXT) test(`folio 명령이 지켜보는 동안 이전 파일에 ${name}이 와도 노트의 글은 그대로다`, async t => {
  const root = tempFolder(t), file = path.join(root, '가.md'); fs.mkdirSync(path.join(root, '.folio')); fs.writeFileSync(path.join(root, '.folio/opened'), ''); fs.writeFileSync(file, OURS); const fd = fs.openSync(file, 'r+'); t.after(() => fs.closeSync(fd));
  const child = spawn(process.execPath, [fileURLToPath(new URL('../cli/folio.js', import.meta.url)), 'append', '가', '--agent', 'claude', '--json'], { cwd: root, env: { ...process.env, FOLIO_SETTLE_MS: '700' } }); let out = ''; child.stdout.on('data', data => { out += data; }); child.stdin.end('에이전트 글');
  const ended = new Promise(done => child.on('close', done)); assert.ok(await until(() => fs.readFileSync(file, 'utf8').includes('에이전트 글'))); bytesInto(fd, bytes); const code = await ended, text = fs.readFileSync(file, 'utf8');
  for (const part of ['내 글 하나\n', '내 글 둘\n', '> 에이전트 글\n']) assert.equal(text.split(part).length, 2, part); assert.equal(code, 0, out); assert.match(JSON.parse(out).warnings.join('\n'), /읽을 수 없는 내용을 썼습니다.*\.folio\/history\//);
  assert.deepEqual(lateFiles(root).map(late => late.equals(bytes)), [true]); assert.deepEqual(fs.readdirSync(root).filter(item => item.endsWith('.md')).map(item => item.normalize('NFC')), ['가.md']);
});
for (const [name, bytes] of NO_TEXT) test(`Folio가 저장한 직후 이전 파일에 ${name}이 와도 노트의 글은 그대로이고, 어디에 있는지 알린다`, async t => {
  const root = tempFolder(t), file = path.join(root, '가.md'); fs.writeFileSync(file, OURS); const { store, note, notices } = await openStore(t, root), fd = fs.openSync(file, 'r+'); t.after(() => fs.closeSync(fd)); store.edit(note('가'), OURS + '더한 줄\n'); await store.flush();
  bytesInto(fd, bytes); assert.ok(await until(() => notices.length)); await store.flush(); assert.match(notices.join('\n'), /읽을 수 없는 내용을 썼습니다.*\.folio\/history\//); assert.equal(fs.readFileSync(file, 'utf8'), OURS + '더한 줄\n'); assert.equal(store.notes.length, 1); assert.deepEqual(lateFiles(root).map(late => late.equals(bytes)), [true]);
});
for (const [name, answer] of [['읽기 오류', () => { throw Object.assign(new Error('EIO: i/o error, read'), { code: 'EIO' }); }], ['크기는 있는데 0바이트', () => Buffer.alloc(0)], ['앞부분만 읽힘', () => Buffer.from('내 글 하나\n')]]) test(`이전 파일을 다 읽지 못하면 합치지 않고 파일째 보관한다: ${name}`, async t => {
  const root = tempFolder(t), file = path.join(root, '가.md'), text = OURS + '늦은 글\n'; fs.writeFileSync(file, OURS); const { store, note, notices } = await openStore(t, root), other = writer(t, file); store.edit(note('가'), '첫 줄\n' + OURS); await store.flush();
  other.write(text); other.close(); badReads(t, answer); assert.ok(await until(() => notices.length)); await store.flush(); assert.match(notices.join('\n'), /읽을 수 없는 내용/); assert.equal(note('가').content, '첫 줄\n' + OURS); assert.deepEqual(lateCopies(root), [text]);
});
test('노트가 그사이 없어졌으면 읽을 수 없는 늦은 글로 빈 노트를 만들지 않는다', async t => {
  const root = tempFolder(t); fs.writeFileSync(path.join(root, '가.md'), OURS); const { store, vault } = await openStore(t, root);
  await store.external({ late: [{ ...vault.describe('나.md', KOREAN, fs.statSync(root)), base: '', told: '알림' }] }); assert.deepEqual(store.notes.map(note => note.title), ['가']); assert.ok(!fs.existsSync(path.join(root, '나.md')));
});
test('folio 명령이 오류로 끝나도 읽을 수 없는 늦은 글이 어디에 있는지 알린다', async t => {
  const root = tempFolder(t), file = path.join(root, '가.md'); fs.mkdirSync(path.join(root, '.folio')); fs.writeFileSync(path.join(root, '.folio/opened'), ''); fs.writeFileSync(file, OURS); const fd = fs.openSync(file, 'r+'); t.after(() => fs.closeSync(fd));
  const child = spawn(process.execPath, [fileURLToPath(new URL('../cli/folio.js', import.meta.url)), 'append', '가', '--agent', 'claude', '--json'], { cwd: root, env: { ...process.env, FOLIO_SETTLE_MS: '700' } }); let out = ''; child.stdout.on('data', data => { out += data; }); child.stdin.end('에이전트 글');
  const ended = new Promise(done => child.on('close', done)); assert.ok(await until(() => fs.readFileSync(file, 'utf8').includes('에이전트 글'))); bytesInto(fd, KOREAN); fs.unlinkSync(file); const code = await ended;
  assert.equal(code, 8, out); assert.match(JSON.parse(out).warnings.join('\n'), /읽을 수 없는 내용을 썼습니다/); assert.deepEqual(lateFiles(root).map(late => late.equals(KOREAN)), [true]);
});
for (const [name, part] of [['0바이트', 0], ['앞부분', Buffer.byteLength('내 글 하나\n')]]) test(`노트가 크기보다 적게 읽히면(${name}) 그 파일을 바꾸지 않는다`, t => {
  const root = tempFolder(t), file = path.join(root, '가.md'); fs.writeFileSync(file, OURS); const { ino } = fs.statSync(file), vault = new FolderVault(root), { hash } = vault.read('가.md'), { readFileSync } = fs; t.after(() => vault.close());
  fs.readFileSync = (name, ...rest) => { const found = readFileSync(name, ...rest); return Buffer.isBuffer(found) && fs.statSync(name).ino === ino ? found.subarray(0, part) : found; }; t.after(() => { fs.readFileSync = readFileSync; }); // As iCloud has done.
  assert.throws(() => vault.read('가.md'), { code: 'EAWAY' }); assert.throws(() => vault.save('가.md', '새 글\n', hash)); fs.readFileSync = readFileSync;
  assert.equal(fs.readFileSync(file, 'utf8'), OURS); assert.equal(fs.statSync(file).ino, ino); assert.ok(!fs.existsSync(path.join(root, '.folio/tmp')) || !fs.readdirSync(path.join(root, '.folio/tmp')).length);
});
test('folio 명령이 쓴 직후 노트가 옮겨지면, 합치지 못한 늦은 글이 어디에 있는지 알린다', async t => {
  const root = tempFolder(t), file = path.join(root, '가.md'), late = '늦은 글\n' + OURS; fs.mkdirSync(path.join(root, '.folio')); fs.writeFileSync(path.join(root, '.folio/opened'), ''); fs.writeFileSync(file, OURS); const fd = fs.openSync(file, 'r+'); t.after(() => fs.closeSync(fd));
  const child = spawn(process.execPath, [fileURLToPath(new URL('../cli/folio.js', import.meta.url)), 'append', '가', '--agent', 'claude', '--json'], { cwd: root, env: { ...process.env, FOLIO_SETTLE_MS: '700' } }); let out = ''; child.stdout.on('data', data => { out += data; }); child.stdin.end('에이전트 글');
  const ended = new Promise(done => child.on('close', done)); assert.ok(await until(() => fs.readFileSync(file, 'utf8').includes('에이전트 글'))); bytesInto(fd, Buffer.from(late)); fs.renameSync(file, path.join(root, '나.md')); assert.equal(await ended, 8, out);
  const { warnings } = JSON.parse(out); assert.equal(warnings.length, 1); const place = warnings[0].match(/\.folio\/history\/.*?\.md/)[0]; assert.equal(fs.readFileSync(path.join(root, place), 'utf8'), late);
});
test('저장하는 순간 다른 앱이 파일을 줄여 한 번 크기와 다르게 읽혀도 저장한다', t => {
  const root = tempFolder(t), file = path.join(root, '가.md'); fs.writeFileSync(file, OURS); const vault = new FolderVault(root), { hash } = vault.read('가.md'), { statSync } = fs; t.after(() => vault.close()); let reads = 0;
  fs.statSync = (name, ...rest) => { const stat = statSync(name, ...rest); if (String(name) === file && ++reads === 2) stat.size += 100; return stat; }; t.after(() => { fs.statSync = statSync; }); // The second look is the one before the file is replaced: the size is still the old one.
  const saved = vault.save('가.md', '새 글\n', hash); fs.statSync = statSync; assert.ok(saved.hash); assert.ok(reads > 2); assert.equal(fs.readFileSync(file, 'utf8'), '새 글\n');
});
for (const [when, from] of [['처음 읽을 때부터', true], ['바꾸기 직전 확인에서', false]]) for (const [name, part] of [['0바이트', 0], ['앞부분', Buffer.byteLength('내 글 하나\n')]]) test(`저장할 때 ${when} 노트가 계속 적게 읽히면(${name}) 잘린 글을 다른 앱의 글로 보지 않고 저장을 미룬다`, async t => {
  const root = tempFolder(t), file = path.join(root, '가.md'), mine = OURS + '내가 쓴 줄\n'; fs.writeFileSync(file, OURS); const { store, vault, note, notices } = await openStore(t, root), { readFileSync } = fs, { fill } = vault; let cut = from; store.edit(note('가'), mine);
  vault.fill = (...args) => { fill.apply(vault, args); cut = true; }; // The new file is ready: only the look before the replacement is left. How often the copy reads the note depends on the system.
  fs.readFileSync = (name, ...rest) => { const bytes = readFileSync(name, ...rest); return String(name) === file && cut ? bytes.subarray(0, part) : bytes; }; t.after(() => { fs.readFileSync = readFileSync; });
  await assert.rejects(store.flush(), /끝까지 읽지 못해서/); fs.readFileSync = readFileSync; vault.fill = fill; assert.equal(note('가').content, mine); assert.equal(fs.readFileSync(file, 'utf8'), OURS);
  await store.flush(); assert.equal(fs.readFileSync(file, 'utf8'), mine); assert.equal(store.notes.length, 1); assert.deepEqual(notices, []);
});
