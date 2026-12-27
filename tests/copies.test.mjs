// `fs.copyFileSync` never ends when another program makes the file shorter meanwhile. Each place that copies runs in a process of its own, which is killed.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { FolderVault, textHash } from '../desktop/folder-vault.mjs';
import copies from '../desktop/fs.mjs';
import { sleep, tempFolder } from './helpers.mjs';

const LONG = '가'.repeat(100_000), SHORT = '나\n', RUN = 1500, LIMIT = 1500; // The process works for RUN ms and is killed after LIMIT ms without a step.
const SOURCE = { save: '가.md', late: '가.md', history: '.folio/authorship/가.json', version: '.folio/authorship/가.json' };
/** What the process does again and again with a file that gets shorter all the time. */
const WORK = {
  save: vault => { const { hash } = vault.read('가.md'); vault.save('가.md', '다\n', hash); },
  late: vault => { fs.rmSync(path.join(vault.own, 'history'), { recursive: true, force: true }); const old = path.join(vault.temp, 'late.old'); fs.linkSync(vault.file('가.md'), old); vault.watchLateWrite('가.md', old, ''); vault.late.get(old).finish(); },
  history: vault => { fs.rmSync(path.join(vault.own, 'history'), { recursive: true, force: true }); vault.keepHistory('가.md', Buffer.from('글')); },
  version: vault => { fs.rmSync(path.join(vault.own, 'history'), { recursive: true, force: true }); vault.keepVersion('가.md', vault.read('가.md').hash, '시험'); },
};
if (process.argv[2] === 'work') {
  const vault = new FolderVault(process.argv[4]); vault.ownFolder('tmp'); process.send('ready'); let count = 0;
  for (const end = Date.now() + RUN; Date.now() < end; fs.writeFileSync(path.join(vault.temp, 'steps'), String(++count))) WORK[process.argv[3]](vault);
  process.exit();
} else {
  for (const [name, source] of Object.entries(SOURCE)) test(`다른 앱이 복사하는 동안 파일을 줄여도 멈추지 않는다: ${name}`, async t => {
    const root = tempFolder(t), file = path.join(root, source); fs.mkdirSync(path.join(root, '.folio/authorship'), { recursive: true }); fs.writeFileSync(path.join(root, '가.md'), SHORT); fs.writeFileSync(file, LONG);
    const child = spawn(process.execPath, [fileURLToPath(import.meta.url), 'work', name, root], { stdio: ['ignore', 'inherit', 'inherit', 'ipc'] }), closed = new Promise(resolve => child.on('close', resolve)); let open = true; void closed.then(() => { open = false; }); t.after(() => child.kill('SIGKILL'));
    const steps = () => { try { return Number(fs.readFileSync(path.join(root, '.folio/tmp/steps'), 'utf8')); } catch { return 0; } }; await new Promise(resolve => child.once('message', resolve));
    // Short until the next steps are done: a copy that waits for the rest would go on when the file is long again.
    for (let shrinks = 0; open; shrinks++) {
      fs.writeFileSync(file, LONG); await sleep(Math.random() * 3); fs.writeFileSync(file, SHORT); const from = steps(), end = Date.now() + LIMIT;
      while (open && steps() < from + 2) { if (Date.now() > end) { child.kill('SIGKILL'); assert.fail(`${name} does not end, after ${from} steps and ${shrinks} shrinks`); } await sleep(1); }
    }
    assert.equal(await closed, 0); assert.ok(steps() > 10, String(steps()));
  });
  test('읽는 동안 바뀐 파일은 다시 읽고, 계속 바뀌면 복사하지 않는다', t => {
    const root = tempFolder(t), from = path.join(root, 'a'), to = path.join(root, 'b'), read = fs.readFileSync; let changes = 1; fs.writeFileSync(from, LONG);
    // Another program writes right after each reading: what was read is no longer the file.
    const mock = t.mock.method(fs, 'readFileSync', (...args) => { const bytes = read(...args); if (args[0] === from && changes-- > 0) fs.writeFileSync(from, SHORT.repeat(changes + 2)); return bytes; });
    copies.copyFileSync(from, to); assert.equal(mock.mock.callCount(), 2); assert.equal(read(to, 'utf8'), SHORT.repeat(2));
    fs.rmSync(to); changes = 100; assert.throws(() => copies.copyFileSync(from, to), { code: 'EBUSY' }); assert.ok(!fs.existsSync(to));
    changes = 0; fs.writeFileSync(to, '있던 글'); assert.throws(() => copies.copyFileSync(from, to, fs.constants.COPYFILE_EXCL), { code: 'EEXIST' }); assert.equal(read(to, 'utf8'), '있던 글');
  });
  test('권한과 만든 날짜는 저장한 뒤에도 같고, 기록 사본도 권한을 지킨다', async t => {
    const root = tempFolder(t), file = path.join(root, '가.md'), born = new Date('2020-01-02T03:04:05Z'); fs.writeFileSync(file, '하나\n'); fs.utimesSync(file, born, born); fs.chmodSync(file, 0o664);
    const vault = new FolderVault(root), mode = name => fs.statSync(name).mode & 0o777, before = fs.statSync(file), { hash } = vault.read('가.md'); vault.ownFolder('authorship'); const record = vault.recordFile('가.md'), text = JSON.stringify({ version: 1, hash: textHash('하나\n'), text: '하나\n', runs: [[3, 'me']], origins: {} }); fs.writeFileSync(record, text); fs.chmodSync(record, 0o640);
    const kept = path.join(root, vault.keepVersion('가.md', hash, '시험')); assert.ok(vault.save('가.md', '둘\n', hash).hash); assert.equal(mode(file), 0o664); if (process.platform === 'darwin') assert.equal(fs.statSync(file).birthtimeMs, before.birthtimeMs); assert.equal(fs.readFileSync(file, 'utf8'), '둘\n');
    const day = fs.readdirSync(path.join(root, '.folio/history'))[0]; for (const copy of [kept.replace(/\.md$/, '.json'), path.join(root, '.folio/history', day, '가.json')]) { assert.equal(fs.readFileSync(copy, 'utf8'), text); assert.equal(mode(copy), 0o640); }
    // Text that arrives in the replaced file.
    fs.writeFileSync([...vault.late.keys()][0], '늦은 글\n'); await vault.close(); const late = fs.readdirSync(path.join(root, '.folio/history', day)).find(name => name.startsWith('늦은 쓰기')); assert.equal(fs.readFileSync(path.join(root, '.folio/history', day, late), 'utf8'), '늦은 글\n'); assert.equal(mode(path.join(root, '.folio/history', day, late)), 0o664);
    // A note that must not be written stays as it is.
    fs.chmodSync(file, 0o444); if (process.getuid?.() !== 0) assert.throws(() => vault.save('가.md', '셋\n', vault.read('가.md').hash), { code: 'EACCES' }); assert.equal(fs.readFileSync(file, 'utf8'), '둘\n'); await vault.close();
  });
}
