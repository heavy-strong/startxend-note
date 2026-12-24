import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { allText, files, openStore, sleep, tempFolder, until } from './helpers.mjs';
const put = (root, name, text) => { fs.mkdirSync(path.dirname(path.join(root, name)), { recursive: true }); fs.writeFileSync(path.join(root, name), text); };
const get = (root, name) => fs.readFileSync(path.join(root, name), 'utf8');

test('6,000 notes open and stay byte for byte the same', { timeout: 60_000 }, async t => {
  const root = tempFolder(t), sums = new Map();
  for (let i = 0; i < 6000; i++) {
    const name = `폴더 ${i % 40}/${i % 2 ? '노트' : '노트'.normalize('NFD')} ${i}.md`, eol = i % 7 ? '\n' : '\r\n';
    put(root, name, (i % 11 ? '' : '\ufeff') + ['---', 'tags: [가,  나]', '알 수 없는: { x: 1 }', '---', `# 제목 ${i}`, `[[노트 ${i - 1}]] %%주석%% ^블록`, '<div>x</div>  ', ''].join(eol));
  }
  put(root, '.obsidian/app.json', '{}'); put(root, '.obsidian/숨김.md', 'x'); put(root, '그림.png', 'x');
  const sum = () => new Map(fs.readdirSync(root, { recursive: true }).map(String).filter(f => !f.startsWith('.folio') && fs.statSync(path.join(root, f)).isFile()).map(f => [f, createHash('sha256').update(fs.readFileSync(path.join(root, f))).digest('hex') + fs.statSync(path.join(root, f)).mtimeMs]));
  const before = sum();
  const { store, note } = await openStore(t, root);
  assert.equal(store.notes.length, 6000); assert.ok(!note('숨김'));
  store.edit(note('노트 7'), note('노트 7').content + '추가'); await store.flush();
  const after = sum(); const changed = [...after].filter(([name, value]) => before.get(name) !== value).map(([name]) => name);
  assert.deepEqual(changed, ['폴더 7/노트 7.md']); assert.equal(after.size, before.size);
  assert.match(get(root, '폴더 7/노트 7.md'), /<\/div>  \r\n추가$/); // CRLF kept
});
test('an outside save shows up within 2 seconds, own saves are ignored', async t => {
  const root = tempFolder(t); put(root, '가.md', '처음'); const { store, note, texts } = await openStore(t, root);
  const times = [];
  for (let i = 0; i < 10; i++) { const start = performance.now(); fs.writeFileSync(path.join(root, '가.md'), '외부 ' + i); assert.ok(await until(() => note('가').content === '외부 ' + i)); times.push(performance.now() - start); await sleep(30); }
  t.diagnostic(`outside save visible after ${Math.round(Math.max(...times))} ms at most`); assert.ok(Math.max(...times) < 2000);
  texts.length = 0; store.edit(note('가'), '내 글'); await store.flush(); await sleep(400); assert.deepEqual(texts, []);
});
test('new, renamed, moved and deleted files are followed', async t => {
  const root = tempFolder(t); put(root, '가.md', '1'); put(root, '나.md', '2'); put(root, '하위/다.md', '3');
  const { store, note } = await openStore(t, root); const id = note('가').id;
  store.star(note('가')); await store.flush();
  fs.renameSync(path.join(root, '가.md'), path.join(root, '하위/새 이름.md')); fs.unlinkSync(path.join(root, '나.md')); put(root, '새.md', '4');
  assert.ok(await until(() => note('새 이름') && !note('나') && note('새'))); assert.equal(note('새 이름').id, id); assert.equal(note('새 이름').folder, '하위');
  fs.renameSync(path.join(root, '하위'), path.join(root, '옮김')); assert.ok(await until(() => note('다')?.folder === '옮김')); assert.equal(note('새 이름').id, id); assert.ok(note('새 이름').star);
  assert.ok(await until(() => fs.existsSync(path.join(root, '.folio/state.json')) && get(root, '.folio/state.json').includes('옮김/새 이름.md')));
});
test('an empty file in the middle of a write is not taken as a deletion', async t => {
  const root = tempFolder(t); put(root, '가.md', '내용'); const { note, texts } = await openStore(t, root);
  fs.writeFileSync(path.join(root, '가.md'), ''); await sleep(60); fs.writeFileSync(path.join(root, '가.md'), '새 내용');
  assert.ok(await until(() => note('가').content === '새 내용')); assert.ok(!texts.some(([, text]) => text === ''));
});
test('a note deleted outside comes back if it has unsaved text here', async t => {
  const root = tempFolder(t); put(root, '가.md', '1'); const { store, note } = await openStore(t, root);
  store.edit(note('가'), '저장 전'); fs.unlinkSync(path.join(root, '가.md')); await sleep(300); await store.flush(); assert.equal(get(root, '가.md'), '저장 전');
});
test('rename and create never replace another file; case-only rename works', async t => {
  const root = tempFolder(t); put(root, 'a.md', '1'); put(root, 'b.md', '2'); const { store, note } = await openStore(t, root);
  await assert.rejects(store.move(note('a'), { title: 'b' }), /이미/); await assert.rejects(store.move(note('a'), { title: 'x/y' }), /제목/); assert.equal(get(root, 'b.md'), '2');
  await store.move(note('a'), { title: 'A' }); assert.deepEqual(files(root).sort(), ['A.md', 'b.md']);
  assert.equal((await store.create('', 'b', '3')).title, 'b 1'); assert.equal(get(root, 'b.md'), '2');
  await store.move(note('b'), { folder: '새 폴더' }); assert.equal(get(root, '새 폴더/b.md'), '2');
});
test('trash, restore and purge', async t => {
  const root = tempFolder(t); put(root, '하위/가.md', '본문'); const { store, note } = await openStore(t, root);
  await store.trash(note('가')); assert.deepEqual(files(root), []); put(root, '하위/가.md', '다른 글'); await until(() => note('가'));
  const back = await store.restore(store.notes.find(n => n.deleted)); assert.equal(back.title, '가 1'); assert.equal(get(root, '하위/가 1.md'), '본문');
  await store.trash(back); await store.purge(store.notes.find(n => n.deleted)); assert.ok(!store.notes.some(n => n.deleted));
});
test('hidden folders, other file types and paths outside the vault are refused', async t => {
  const root = tempFolder(t), outside = tempFolder(t); put(outside, 'x.md', '비밀'); fs.symlinkSync(outside, path.join(root, '링크')); fs.symlinkSync(path.join(outside, 'x.md'), path.join(root, 'y.md'));
  const { vault, store } = await openStore(t, root); assert.equal(store.notes.length, 0);
  for (const bad of ['../x.md', '/etc/x.md', '.obsidian/a.md', 'a/../../x.md', '링크/x.md', 'y.md', 'a.txt', 'a\0.md', './a.md', 5]) assert.throws(() => vault.save(bad, 'x', ''), undefined, String(bad));
  assert.throws(() => vault.create('../밖', 'a', '')); assert.throws(() => vault.mkdir('.obsidian/x')); assert.throws(() => vault.restore('../x')); assert.equal(get(outside, 'x.md'), '비밀');
});
test('files that are not UTF-8 stay read-only', async t => {
  const root = tempFolder(t); fs.writeFileSync(path.join(root, '옛글.md'), Buffer.from([0xc7, 0xd1])); const { store, note } = await openStore(t, root);
  assert.ok(note('옛글').readonly); store.edit(note('옛글'), 'x'); await store.flush(); assert.deepEqual([...fs.readFileSync(path.join(root, '옛글.md'))], [0xc7, 0xd1]);
});
test('the version before the first change of a day is kept, with file dates and mode', async t => {
  const root = tempFolder(t); put(root, '가.md', '원본'); const full = path.join(root, '가.md'); fs.chmodSync(full, 0o640); const born = fs.statSync(full).birthtimeMs; await sleep(20);
  const { store, note } = await openStore(t, root); for (const text of ['1', '2']) { store.edit(note('가'), text); await store.flush(); }
  const day = fs.readdirSync(path.join(root, '.folio/history'))[0]; assert.equal(get(root, `.folio/history/${day}/가.md`), '원본'); assert.equal(fs.statSync(full).mode & 0o777, 0o640);
  if (process.platform === 'darwin') assert.ok(Math.abs(fs.statSync(full).birthtimeMs - born) < 5);
});
test('unsaved text from a failed save is restored at the next start', async t => {
  const root = tempFolder(t); put(root, '가.md', '1\n2\n3'); const saved = new Map(); const journal = { read: key => saved.get(key) ?? [], write: (key, value) => saved.set(key, structuredClone(value)), clear: key => saved.delete(key) };
  const first = await openStore(t, root, { journal }); first.bridge.save = async () => { throw new Error('disk full'); };
  first.store.edit(first.note('가'), '1\n2\n3 고침'); await assert.rejects(first.store.flush(), /disk full/); assert.ok(first.store.hasUnsaved()); first.store.stopTimers(); await first.vault.close();
  put(root, '가.md', '1 외부\n2\n3'); const second = await openStore(t, root, { journal }); assert.equal(second.recovered, 1); assert.equal(get(root, '가.md'), '1 외부\n2\n3 고침'); assert.equal(saved.size, 0);
});
test('a forced quit in the middle of saving leaves a complete note', { timeout: 60_000 }, async t => {
  const root = tempFolder(t); const body = i => `시작 ${i}\n${'가나다라'.repeat(20_000)}\n끝 ${i}`; put(root, '가.md', body(0));
  const script = fileURLToPath(new URL('./save-loop.mjs', import.meta.url));
  await Promise.all(Array.from({ length: 4 }, async (_, k) => { const dir = path.join(root, 'v' + k); fs.mkdirSync(dir); fs.writeFileSync(path.join(dir, '가.md'), body(0));
    for (let round = 0; round < 5; round++) { const child = spawn(process.execPath, [script, dir]); await new Promise(resolve => child.stdout.once('data', resolve)); await sleep(20 + Math.random() * 120); child.kill('SIGKILL'); await new Promise(resolve => child.once('exit', resolve));
      const match = get(dir, '가.md').match(/^시작 (\d+)\n(가나다라){20000}\n끝 (\d+)$/); assert.ok(match && match[1] === match[3]); assert.deepEqual(files(dir), ['가.md']); } }));
});
test('saving while another app has emptied the file to rewrite it keeps both texts and makes no copy', async t => {
  const root = tempFolder(t); put(root, '가.md', '하나\n둘\n셋'); const { store, note } = await openStore(t, root);
  const writer = spawn(process.execPath, ['-e', "const fs=require('fs'),f=process.argv[1];fs.truncateSync(f);process.stdout.write('.');setTimeout(()=>fs.writeFileSync(f,'하나\\n둘\\n셋 밖'),70)", path.join(root, '가.md')], { stdio: ['ignore', 'pipe', 'inherit'] });
  const ended = new Promise(done => writer.on('close', done));
  await new Promise(done => writer.stdout.once('data', done));
  store.edit(note('가'), '하나 안\n둘\n셋'); await store.flush(); await ended;
  assert.ok(await until(() => get(root, '가.md') === '하나 안\n둘\n셋 밖')); assert.deepEqual(files(root), ['가.md']);
});
