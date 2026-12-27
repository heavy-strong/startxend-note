// Saving replaces the file. What the Finder keeps with it has to come along. macOS only.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { FolderVault } from '../desktop/folder-vault.mjs';
import { copyToReplace } from '../desktop/fs.mjs';
import { openStore, tempFolder } from './helpers.mjs';

process.env.FOLIO_SETTLE_MS = '300'; const { Folder } = await import('../cli/folder.js'), { append, put } = await import('../cli/text.js');
const skip = process.platform !== 'darwin' && 'macOS only', run = (command, ...args) => execFileSync(command, args).toString().trim(), TAG = 'com.apple.metadata:_kMDItemUserTags';
function tagged(t) {
  const root = tempFolder(t), file = path.join(root, '가.md'); fs.mkdirSync(path.join(root, '.folio')); fs.writeFileSync(path.join(root, '.folio/opened'), ''); fs.writeFileSync(file, '첫 줄\n'); fs.utimesSync(file, 1.6e9, 1.6e9); fs.utimesSync(file, 1.7e9, 1.7e9); fs.chmodSync(file, 0o640);
  run('/usr/bin/xattr', '-w', TAG, '("빨강\\n6")', file); run('/usr/bin/xattr', '-w', 'com.example.note', '값', file); run('/usr/bin/chflags', 'hidden', file); return { root, file };
}
const kept = file => { const stat = fs.statSync(file); return { tag: run('/usr/bin/xattr', '-p', TAG, file), other: run('/usr/bin/xattr', '-p', 'com.example.note', file), flags: run('/usr/bin/stat', '-f', '%Sf', file), mode: stat.mode & 0o777, born: stat.birthtimeMs }; };
const left = root => fs.readdirSync(path.join(root, '.folio/tmp')).filter(name => !name.endsWith('.old'));

test('Folio에서 저장해도 Finder 태그, 다른 확장 속성, 숨김 표시, 권한, 만든 날짜가 남는다', { skip }, async t => {
  const { root, file } = tagged(t), before = kept(file), { store, note, errors } = await openStore(t, root);
  for (const text of ['첫 줄\n둘째\n', '짧음', '긴 글\n'.repeat(50_000)]) { store.edit(note('가'), text); await store.flush(); assert.deepEqual(kept(file), before); assert.equal(fs.readFileSync(file, 'utf8'), text); }
  assert.ok(Date.now() - fs.statSync(file).mtimeMs < 60_000); assert.deepEqual(errors, []); assert.deepEqual(left(root), []);
});
test('folio 명령으로 써도 Finder 태그가 남는다', { skip }, async t => {
  const { root, file } = tagged(t), before = kept(file), command = new Folder(root), who = command.who({ agent: 'claude' }); t.after(() => command.close());
  await command.commit('가.md', note => put(note, append(note, '에이전트 글', null, who), who)); assert.match(fs.readFileSync(file, 'utf8'), /에이전트 글/); assert.deepEqual(kept(file), before); assert.deepEqual(command.warnings, []);
});
test('잠긴 노트는 전처럼 저장하지 않고, 지울 수 없는 임시 파일도 남기지 않는다', { skip }, async t => {
  const { root, file } = tagged(t), vault = new FolderVault(root), { hash } = vault.read('가.md'); run('/usr/bin/chflags', 'uchg', file);
  try { assert.throws(() => vault.save('가.md', '새 글\n', hash)); } finally { run('/usr/bin/chflags', 'nouchg', file); }
  assert.equal(fs.readFileSync(file, 'utf8'), '첫 줄\n'); assert.deepEqual(left(root), []); await vault.close();
});
test('복사 명령이 끝나지 않거나 실패하면 정한 시간 안에 태그 없이 복사한다', { skip }, t => {
  const root = tempFolder(t), from = path.join(root, 'a'), slow = path.join(root, 'slow'); fs.writeFileSync(from, '글'); fs.writeFileSync(slow, '#!/bin/sh\nprintf half > "$3"\nexec sleep 60\n', { mode: 0o755 });
  const start = Date.now(); assert.equal(copyToReplace(from, path.join(root, 'b'), { cp: slow, limit: 300 }), false); assert.ok(Date.now() - start < 3000); assert.equal(fs.readFileSync(path.join(root, 'b'), 'utf8'), '글');
  assert.equal(copyToReplace(from, path.join(root, 'c'), { cp: '/usr/bin/false' }), false); assert.equal(fs.readFileSync(path.join(root, 'c'), 'utf8'), '글');
});
test('저장하지 못했으면 Finder 태그 알림은 하지 않는다', { skip }, async t => {
  const { root, file } = tagged(t), errors = [], vault = new FolderVault(root, { onError: error => errors.push(error.message) }), { hash } = vault.read('가.md'); run('/usr/bin/chflags', 'uchg', file);
  try { assert.throws(() => vault.save('가.md', '새 글\n', hash)); } finally { run('/usr/bin/chflags', 'nouchg', file); } assert.deepEqual(errors, []); await vault.close();
});
test('복제가 안 되는 디스크처럼 권한이 줄어든 사본도 원래 권한으로 맞춘다', { skip }, t => {
  const root = tempFolder(t), from = path.join(root, 'a'), cp = path.join(root, 'cp'); fs.writeFileSync(from, '글'); fs.writeFileSync(cp, '#!/bin/sh\n/bin/cp "$2" "$3" && /bin/chmod go-w "$3"\n', { mode: 0o755 });
  for (const mode of [0o600, 0o660, 0o664, 0o666, 0o775]) { fs.chmodSync(from, mode); const to = path.join(root, 'b' + mode); assert.equal(copyToReplace(from, to, { cp, limit: 30_000 }), true); assert.equal(fs.statSync(to).mode & 0o777, mode); }
});
