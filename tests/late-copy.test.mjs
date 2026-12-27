// Text that another program writes into the file Folio has just replaced: a complete copy or a clear message, never an empty file.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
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
