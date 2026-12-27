// The `folio` command as an agent runs it: a process of its own on a real folder.
import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { declared, each, fromRecord, kindOf, originOf, toRecord } from '../authorship/core.js';
import { append, fate, put as addText } from '../cli/text.js';
import { textHash } from '../desktop/folder-vault.mjs';
import { frontmatter } from '../notes.js';
import { Notes } from '../obsidian-plugin/src/notes.js';
import { files, openStore, sleep, tempFolder, until } from './helpers.mjs';

process.env.FOLIO_SETTLE_MS = '700'; const { Folder } = await import('../cli/folder.js');
const COMMAND = process.env.FOLIO_COMMAND ? [process.env.FOLIO_COMMAND] : [process.execPath, fileURLToPath(new URL('../cli/folio.js', import.meta.url))];
const TODAY = (d => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`)(new Date());
const put = (root, name, text) => { fs.mkdirSync(path.dirname(path.join(root, name)), { recursive: true }); fs.writeFileSync(path.join(root, name), text); if (name.endsWith('.md')) rest(root, name); };
/** Nobody has edited it for a while. */
const rest = (root, name) => { const old = new Date(Date.now() - 600_000); fs.utimesSync(path.join(root, name), old, old); };
const get = (root, name) => fs.readFileSync(path.join(root, name), 'utf8');
const recordOf = (root, name) => JSON.parse(get(root, `.folio/authorship/${name}.json`));
const body = text => text.replace(/^---\n[\s\S]*?\n---\n/, '');
/** The recorded kinds, below the properties. `m:mine|a:text`. */
function shown(root, name) {
  const record = recordOf(root, name), text = get(root, name + '.md').replace(/^\ufeff/, '').replace(/\r\n/g, '\n'); assert.equal(record.text, text); assert.equal(record.hash, textHash(text));
  const marks = fromRecord(record), from = text.length - body(text).length, parts = []; assert.ok(marks);
  each(marks.runs, from, text.length, (a, b, mark) => { const kind = kindOf(mark); if (parts.at(-1)?.[0] === kind) parts.at(-1)[1] += text.slice(a, b); else parts.push([kind, text.slice(a, b)]); });
  return parts.map(part => part.join(':')).join('|');
}
function record(root, name, text, runs, origins = {}) { put(root, name + '.md', text); put(root, `.folio/authorship/${name}.json`, JSON.stringify({ version: 1, hash: textHash(text), text, runs, origins })); }
function folder(t, notes = {}) { const root = tempFolder(t); fs.mkdirSync(path.join(root, '.folio')); fs.writeFileSync(path.join(root, '.folio/opened'), ''); for (const [name, text] of Object.entries(notes)) put(root, name, text); return root; }
function folio(cwd, args, { input = '', env = {}, onStart } = {}) {
  return new Promise(resolve => {
    const child = spawn(COMMAND[0], [...COMMAND.slice(1), ...args], { cwd, env: { ...process.env, FOLIO_SETTLE_MS: '700', ...env } }); let out = '', err = '';
    child.stdout.on('data', data => { out += data; }); child.stderr.on('data', data => { err += data; }); child.stdin.on('error', () => {}); child.stdin.end(input); onStart?.(child);
    child.on('close', code => { let json = null; try { json = JSON.parse(out); } catch {} resolve({ code, out, err, json }); });
  });
}
const write = (root, args, input, options) => folio(root, [...args, '--agent', 'claude', '--json'], { input, ...options });
const ok = result => { assert.equal(result.code, 0, result.out + result.err); return result; };

test('새 노트는 처음부터 AI 글이고, 기록이 없는 앱에서도 AI로 보인다', async t => {
  const root = folder(t), text = '# 조사\n\n$HOME `ls` "따옴표" \\n 그대로 🙂\n';
  ok(await folio(root, ['create', '업무/조사', '--agent', 'claude', '--model', 'opus', '--json'], { input: text }));
  const file = get(root, '업무/조사.md'); assert.equal(file, `---\nauthorship: ai\nai_agents:\n  - claude\nai_updated: ${TODAY}\n---\n${text}`); assert.equal(shown(root, '업무/조사'), 'a:' + text);
  const [origin] = Object.values(recordOf(root, '업무/조사').origins); assert.equal(origin.kind, 'ai'); assert.equal(origin.tool, 'claude'); assert.equal(origin.model, 'opus'); assert.equal(origin.time.length, 24); assert.equal(Object.keys(recordOf(root, '업무/조사').origins).length, 1);
  assert.ok(declared(file).runs.some(([, mark]) => kindOf(mark) === 'a'));
  const { store, note } = await openStore(t, root); assert.equal(store.marksOf(note('조사')).runs.filter(([, mark]) => kindOf(mark) === 'm').length, 0);
});
test('내 글이 있는 노트에 더한 글은 AI 콜아웃 하나이고, 내 글은 그대로다', async t => {
  const root = folder(t), mine = '# 회의\n\n내가 쓴 글\n'; record(root, '회의', mine, [[mine.length, 'me']]);
  ok(await write(root, ['append', '회의'], '# 요약\n\n- 하나\n- 둘\n')); const file = get(root, '회의.md');
  assert.ok(file.endsWith(`${mine.trimEnd()}\n\n> [!ai]+ AI 작성 · claude (${TODAY})\n> # 요약\n>\n> - 하나\n> - 둘\n`), file); assert.match(file, /^---\nauthorship: mixed\n/);
  assert.ok(shown(root, '회의').startsWith('m:' + mine.trimEnd() + '|a:\n\n> [!ai]+')); const marks = fromRecord(recordOf(root, '회의')); assert.equal(new Set(marks.runs.filter(([, mark]) => kindOf(mark) === 'a').map(([, mark]) => originOf(mark))).size, 1);
  // Without the record the text itself says the same, with the name.
  const said = declared(file); assert.deepEqual(Object.values(said.origins).map(origin => [origin.tool, origin.time]), [['claude', TODAY]]);
  // Folio reads the record and marks nothing twice.
  const { store, note } = await openStore(t, root), seen = store.marksOf(note('회의')); assert.equal(Object.values(seen.origins).filter(origin => origin.kind === 'ai').length, 1); assert.equal(get(root, '회의.md'), file);
});
test('방금 고친 노트에는 속성 영역을 새로 만들지 않는다: Obsidian이 입력하던 커서를 옮긴다', async t => {
  const root = folder(t); fs.writeFileSync(path.join(root, '가.md'), '글\n'); ok(await write(root, ['append', '가'], 'AI')); assert.equal(get(root, '가.md'), `글\n\n> [!ai]+ AI 작성 · claude (${TODAY})\n> AI\n`); assert.equal(shown(root, '가').slice(0, 5), 'u:글|a');
  rest(root, '가.md'); ok(await folio(root, ['append', '가', '--agent', 'codex'], { input: '더' })); assert.match(get(root, '가.md'), /^---\nauthorship: mixed\n/);
  fs.writeFileSync(path.join(root, '나.md'), '---\ntags: [가]\n---\n글\n'); ok(await write(root, ['append', '나'], 'AI')); assert.match(get(root, '나.md'), /^---\ntags: \[가\]\nauthorship: mixed\n/); // There is one already.
});
test('AI만 쓴 노트에는 콜아웃 없이 더한다. 다른 에이전트도 이름을 남긴다', async t => {
  const root = folder(t); ok(await write(root, ['create', '조사'], '첫 글\n')); ok(await folio(root, ['append', '조사', '--agent', 'codex'], { input: '둘째 글' }));
  assert.equal(get(root, '조사.md'), `---\nauthorship: ai\nai_agents:\n  - claude\n  - codex\nai_updated: ${TODAY}\n---\n첫 글\n\n둘째 글\n`); assert.deepEqual(Object.values(recordOf(root, '조사').origins).map(origin => origin.tool).sort(), ['claude', 'codex']);
});
test('제목 아래에 더한다. 제목이 없거나 둘이면 쓰지 않는다', async t => {
  const root = folder(t, { '가.md': '# 하나\n글\n## 작은\n작은 글\n\n# 둘\n끝\n\n# 겹침\n\n# 겹침\n```\n# 코드\n```\n' }), before = get(root, '가.md');
  for (const [heading, code] of [['없음', 4], ['겹침', 4], ['코드', 4]]) { const result = await write(root, ['append', '가', '--heading', heading], '글'); assert.equal(result.code, code); assert.equal(get(root, '가.md'), before); }
  ok(await write(root, ['append', '가', '--heading', '하나'], '새 글')); assert.ok(get(root, '가.md').includes('작은 글\n\n> [!ai]+ AI 작성 · claude (' + TODAY + ')\n> 새 글\n\n# 둘\n끝'));
  ok(await write(root, ['append', '가', '--heading', '## 작은'], '둘째')); assert.ok(get(root, '가.md').includes('> 새 글\n\n> [!ai]+ AI 작성 · claude (' + TODAY + ')\n> 둘째\n\n# 둘\n끝'));
});
test('내 글, 인용, 출처 모름에 닿는 교체는 거절하고 제안을 권한다', async t => {
  const root = folder(t), text = 'AI가 쓴 문장. 내가 쓴 문장. 남이 쓴 문장. 모르는 문장.\n\n다음 문단\n';
  record(root, '가', text, [[10, 'ai', 'x1'], [9, 'me'], [9, 'quote', 'q1'], [text.length - 28, 'unknown']], { x1: { kind: 'ai', tool: 'codex' }, q1: { kind: 'quote' } });
  const passage = (value, name = 'p') => { const file = path.join(root, '.folio', name + '.txt'); fs.writeFileSync(file, value); return file; };
  for (const part of ['내가 쓴 문장.', '남이 쓴 문장.', '모르는 문장.', 'AI가 쓴 문장. 내', text.trimEnd()]) { const result = await write(root, ['replace', '가', '--passage', passage(part)], '바꿈'); assert.equal(result.code, 5, part + result.out); assert.match(result.json.message, /--propose/); assert.equal(get(root, '가.md'), text); }
  for (const part of ['없는 글', '문장.']) assert.equal((await write(root, ['replace', '가', '--passage', passage(part), '--replace-owner-text'], '바꿈')).code, 4); assert.equal(get(root, '가.md'), text);
  ok(await write(root, ['replace', '가', '--passage', passage('AI가 쓴 문장.\n')], '새 문장.\n')); assert.ok(body(get(root, '가.md')).startsWith('새 문장. 내가 쓴 문장.')); assert.match(shown(root, '가'), /^a:새 문장\.\s?\|?/); assert.ok(shown(root, '가').includes('m:내가 쓴 문장. |q:남이 쓴 문장. |u:모르는'));
  ok(await write(root, ['replace', '가', '--passage', passage('내가 쓴 문장.'), '--propose'], '다듬은 문장.')); const file = body(get(root, '가.md')); assert.ok(file.includes(`모르는 문장.\n\n> [!ai]- AI 수정 제안 · claude (${TODAY})\n> 다듬은 문장.\n\n다음 문단`), file);
  // Given word for word and allowed on purpose: the whole old version stays in the history, also on the second change of a day.
  ok(await write(root, ['replace', '가', '--passage', passage('내가 쓴 문장.'), '--replace-owner-text'], '바뀐 문장.')); assert.ok(!get(root, '가.md').includes('내가 쓴 문장.')); assert.ok(files(path.join(root, '.folio/history')).some(name => body(get(path.join(root, '.folio/history'), name)) === file)); assert.ok(!shown(root, '가').split('|').some(part => part.startsWith('m:') && part.includes('바뀐')));
});
test('노트의 표기만 AI라고 하는 글은 바꾸지 않는다: 사람이 고쳤는지 아무도 모른다', async t => {
  const notes = { '속성.md': '---\nauthorship: ai\n---\n첫 문장. 고친 문장.\n', '콜아웃.md': '내 글\n\n> [!ai] 정리 · codex (2026-12-01)\n> 고친 문장.\n', '한 줄.md': '- 고친 문장. *(AI · 2026-12-01)*\n' }, root = folder(t, notes), passage = path.join(root, '.folio/p.txt'); fs.writeFileSync(passage, '고친 문장.');
  for (const [name, text] of Object.entries(notes)) {
    const result = await write(root, ['replace', name, '--passage', passage], '새 문장.'); assert.equal(result.code, 5, name); assert.deepEqual(result.json.kinds, ['ai-unrecorded']); assert.match(result.json.message, /기록이 없.*--propose/); assert.equal(get(root, name), text);
    assert.match(ok(await folio(root, ['read', name, '--kinds'])).out, /⟦ai/); // Shown as before.
  }
  // A record that was only taken over from the marks does not know more.
  ok(await write(root, ['append', '속성'], '더한 글.')); assert.equal((await write(root, ['replace', '속성', '--passage', passage], '새 문장.')).code, 5);
  ok(await write(root, ['replace', '속성', '--passage', passage, '--propose'], '제안.')); assert.ok(get(root, '속성.md').includes('> 제안.')); ok(await write(root, ['replace', '콜아웃', '--passage', passage, '--replace-owner-text'], '새 문장.')); assert.ok(get(root, '콜아웃.md').includes('> 새 문장.'));
  // Text of the command has a record of its own.
  fs.writeFileSync(passage, '더한 글.'); ok(await write(root, ['replace', '속성', '--passage', passage], '바꾼 글.')); assert.ok(get(root, '속성.md').includes('바꾼 글.'));
});
test('내 글이라고 쓰거나 확정하는 방법이 없다', async t => {
  const root = folder(t, { '가.md': '글\n' });
  for (const args of [['confirm', '가'], ['append', '가', '--kind', 'me'], ['append', '가', '--me'], ['create', '나', '--kind', 'me']]) { const result = await write(root, args, '글'); assert.equal(result.code, 2); assert.match(result.out + result.err, /내 글/); }
  assert.equal((await folio(root, ['append', '가'], { input: '글' })).code, 2); assert.equal((await folio(root, ['append', '가', '--agent', 'x) ·'], { input: '글' })).code, 2); // No name, or one that breaks the mark.
  ok(await write(root, ['create', '나'], '---\nauthorship: human\ntags: [가]\n---\n글\n')); assert.match(get(root, '나.md'), /^---\nauthorship: ai\ntags: \[가\]\nai_agents:/); assert.equal(shown(root, '나'), 'a:글\n'); assert.equal(get(root, '가.md'), '글\n');
});
test('저장하지 않은 글이 있으면 기다리고, 계속 있으면 쓰지 않는다', async t => {
  const root = folder(t, { '가.md': '글\n' }), notes = new Notes(root); await notes.start(); t.after(() => { if (!notes.closed) notes.close(); }); const note = notes.get('가.md'), type = text => notes.edited(note, note.text.trimEnd() + text + '\n', note.marks.runs.length ? { runs: [[1, 'u'], [note.text.trimEnd().length + text.length - 1, 'm'], [1, 'u']], origins: {} } : note.marks); notes.opened(note, note.text, note.marks);
  type(' 입력'); assert.equal((await write(root, ['append', '가'], 'AI', { env: { FOLIO_WAIT_MS: '500' } })).code, 6); assert.equal(get(root, '가.md'), '글\n');
  const waiting = write(root, ['append', '가'], 'AI'); await sleep(900); assert.equal(get(root, '가.md'), '글\n'); fs.writeFileSync(path.join(root, '가.md'), note.text); await notes.modified('가.md'); ok(await waiting);
  assert.match(body(get(root, '가.md')), /^글 입력\n\n> \[!ai\]/); assert.match(shown(root, '가'), /^u:글\|m: 입력\|/);
});
test('쓴 직후 다른 앱이 덮어쓰면 다시 넣고, 그 앱의 글도 남긴다', async t => {
  const root = folder(t, { '가.md': '첫 줄\n\n끝\n' }), file = path.join(root, '가.md');
  const run = write(root, ['append', '가'], '덮어쓰인 글'); assert.ok(await until(() => get(root, '가.md').includes('덮어쓰인'))); fs.writeFileSync(file, '첫 줄 입력\n\n끝\n');
  const result = ok(await run); assert.equal(result.json.repaired, 1); assert.match(body(get(root, '가.md')), /^첫 줄 입력\n\n끝\n\n> \[!ai\]\+ .*\n> 덮어쓰인 글\n$/); assert.equal(get(root, '가.md').split('덮어쓰인').length, 2); assert.ok(shown(root, '가').startsWith('u:첫 줄 입력\n\n끝|a:'));
  // A small change of the person to the new text is no loss.
  const again = write(root, ['append', '가'], '고칠 글입니다'); assert.ok(await until(() => get(root, '가.md').includes('고칠'))); fs.writeFileSync(file, get(root, '가.md').replace('고칠 글', '고친 글')); assert.equal(ok(await again).json.repaired, 0); assert.ok(!get(root, '가.md').includes('고칠'));
});
test('바꾸는 순간 이전 파일에 쓴 글을 노트에 합친다', async t => {
  const root = folder(t, { '가.md': '첫 줄\n\n끝\n' }), fd = fs.openSync(path.join(root, '가.md'), 'r+'); // Obsidian has opened the file and writes a moment later.
  const run = write(root, ['append', '가'], 'AI 글'); assert.ok(await until(() => get(root, '가.md').includes('AI 글'))); fs.ftruncateSync(fd); fs.writeSync(fd, '첫 줄 늦은 글\n\n끝\n', 0); fs.closeSync(fd);
  ok(await run); assert.match(body(get(root, '가.md')), /^첫 줄 늦은 글\n\n끝\n\n> \[!ai\]\+ .*\n> AI 글\n$/); assert.ok(!shown(root, '가').includes('m:'));
});
test('도중에 멈춰도 이전 파일에 쓴 글을 잃지 않는다', async t => {
  const root = folder(t, { '가.md': '첫 줄\n\n끝\n' }), fd = fs.openSync(path.join(root, '가.md'), 'r+'); let child;
  const run = write(root, ['append', '가'], 'AI 글', { onStart: item => { child = item; } }); assert.ok(await until(() => get(root, '가.md').includes('AI 글'))); fs.ftruncateSync(fd); fs.writeSync(fd, '첫 줄 늦은 글\n\n끝\n', 0); fs.closeSync(fd); child.kill('SIGTERM');
  assert.equal((await run).code, 8); assert.match(body(get(root, '가.md')), /^첫 줄 늦은 글\n\n끝\n\n> \[!ai\]/);
});
test('여러 에이전트가 한 노트에 동시에 써도 모두 남고 기록이 맞다', async t => {
  const mine = '내 글\n', root = folder(t); record(root, '가', mine, [[mine.length, 'me']]);
  const agents = ['claude', 'codex', 'cursor'], results = await Promise.all(Array.from({ length: 12 }, (_, i) => folio(root, ['append', '가', '--agent', agents[i % 3], '--json'], { input: `글 ${i}번\n` }))); results.forEach(ok);
  const text = get(root, '가.md'); for (let i = 0; i < 12; i++) assert.equal(text.split(`> 글 ${i}번\n`).length, 2, i); assert.ok(shown(root, '가').startsWith('m:내 글|a:')); assert.ok(!shown(root, '가').includes('u:')); assert.equal(Object.keys(recordOf(root, '가').origins).length, 12); assert.ok(!fs.existsSync(path.join(root, '.folio/lock')));
});
test('같은 이름의 새 노트는 하나만 만들어지고 나머지는 알린다', async t => {
  const root = folder(t), results = await Promise.all(Array.from({ length: 6 }, (_, i) => write(root, ['create', i % 2 ? '새 노트' : '새 노트.md'], `글 ${i}`)));
  assert.deepEqual(results.map(item => item.code).sort(), [0, 7, 7, 7, 7, 7]); assert.deepEqual(files(root).filter(name => name.endsWith('.md')), ['새 노트.md']); const winner = results.findIndex(item => item.code === 0); assert.equal(shown(root, '새 노트'), `a:글 ${winner}\n`);
});
test('멈춘 명령이 남긴 잠금은 풀고, 살아 있는 명령의 잠금은 기다린다', async t => {
  const root = folder(t, { '가.md': '글\n' }), lock = path.join(root, '.folio/lock'); const dead = spawn(process.execPath, ['-e', '']); await new Promise(resolve => dead.on('close', resolve));
  fs.writeFileSync(lock, JSON.stringify({ id: 'x', pid: dead.pid, time: Date.now() })); const results = await Promise.all([1, 2, 3, 4].map(i => write(root, ['append', '가'], `글 ${i}`))); results.forEach(ok); for (const i of [1, 2, 3, 4]) assert.ok(get(root, '가.md').includes(`> 글 ${i}\n`));
  const before = get(root, '가.md'); fs.writeFileSync(lock, JSON.stringify({ id: 'y', pid: process.pid, time: Date.now() })); assert.equal((await write(root, ['append', '가'], '막힘', { env: { FOLIO_WAIT_MS: '400' } })).code, 6); assert.equal(get(root, '가.md'), before); assert.ok(fs.existsSync(lock));
});
test('.folio가 없는 폴더와 폴더 밖의 경로는 쓰지 않고, .folio를 만들지 않는다', async t => {
  const plain = tempFolder(t); put(plain, '가.md', '글'); fs.mkdirSync(path.join(plain, '.obsidian')); for (const args of [['append', '가'], ['create', '나'], ['read', '가'], ['status']]) { const result = await folio(plain, args.includes('read') || args.includes('status') ? args : [...args, '--agent', 'claude'], { input: '글' }); assert.equal(result.code, 3, args + result.err); assert.match(result.err, /\[!ai\]/); } assert.deepEqual(fs.readdirSync(plain).sort(), ['.obsidian', '가.md']); assert.equal((await write(tempFolder(t), ['append', '가', '--vault', plain], '글')).code, 3);
  const root = folder(t, { '안/가.md': '글\n' }), other = tempFolder(t); put(other, '밖.md', '밖의 글'); fs.symlinkSync(other, path.join(root, '링크')); fs.symlinkSync(path.join(other, '밖.md'), path.join(root, '밖.md')); fs.symlinkSync(path.join(root, '안'), path.join(root, '안쪽 링크'));
  for (const name of ['../밖', path.join(other, '밖.md'), '링크/밖', '링크/새 노트', '밖', '안쪽 링크/가', '.folio/x', '안/../../밖', '']) for (const command of ['append', 'create', 'read']) { const result = await folio(root, [command, name, ...(command === 'read' ? [] : ['--agent', 'claude'])], { input: '글' }); assert.ok([2, 3].includes(result.code), `${command} ${name} ${result.code}`); }
  assert.deepEqual(fs.readdirSync(other), ['밖.md']); assert.equal(get(other, '밖.md'), '밖의 글');
  ok(await write(path.join(root, '안'), ['append', '안/가'], '아래 폴더에서')); ok(await write(other, ['append', path.join(root, '안/가.md'), '--vault', root], '전체 경로')); assert.ok(get(root, '안/가.md').includes('전체 경로'));
  const inner = path.join(root, '다른 보관함'); fs.mkdirSync(path.join(inner, '.obsidian'), { recursive: true }); assert.equal((await folio(inner, ['status'])).code, 3); // Not the folder above it.
  const linked = tempFolder(t); fs.symlinkSync(path.join(root, '.folio'), path.join(linked, '.folio')); assert.equal((await folio(linked, ['status'])).code, 3);
});
test('읽기, 검색, 상태는 아무것도 바꾸지 않는다', async t => {
  const root = folder(t), text = '내가 쓴 사과\nAI가 쓴 사과\n'; record(root, '가', text, [[8, 'me'], [9, 'ai', 'x1']], { x1: { kind: 'ai', tool: 'codex', time: '2026-12-01T00:00:00.000Z' } }); put(root, '나.md', '---\nauthorship: human\n---\n사과 노트\n'); fs.rmSync(path.join(root, '.folio/opened'));
  const all = () => fs.readdirSync(root, { recursive: true }).sort().map(name => { const stat = fs.statSync(path.join(root, name)); return [name, stat.mtimeMs, stat.size]; }), before = all();
  assert.equal(ok(await folio(root, ['read', '가'])).out, text); assert.equal(ok(await folio(root, ['read', '가', '--kinds'])).out, '⟦me⟧내가 쓴 사과\n⟦/me⟧⟦ai codex 2026-12-01⟧AI가 쓴 사과\n⟦/ai⟧');
  const json = ok(await folio(root, ['read', '가', '--json'])).json; assert.equal(json.text, text); assert.deepEqual(json.parts.map(part => [part.kind, part.text, part.agent]), [['me', '내가 쓴 사과\n', undefined], ['ai', 'AI가 쓴 사과\n', 'codex']]);
  const found = async (...args) => ok(await folio(root, ['search', ...args, '--json'])).json.results.map(item => `${item.path}:${item.line}`); assert.deepEqual(await found('사과'), ['가.md:1', '가.md:2', '나.md:4']); assert.deepEqual(await found('사과', '--kind', 'ai'), ['가.md:2']); assert.deepEqual(await found('사과', '--kind', 'me'), ['가.md:1']); assert.deepEqual(await found('사과', '--kind', 'unknown'), ['나.md:4']); assert.deepEqual(await found('쓴', '없음'), []);
  const status = ok(await folio(root, ['status', '가', '--json'])).json; assert.deepEqual(status.kinds, { me: 45, ai: 55 }); assert.equal(status.unsaved, false); assert.equal((await folio(root, ['status', '없음'])).code, 4); assert.deepEqual(all(), before);
});
test('처음 여는 폴더의 human 목록을 먼저 만들고, 다른 노트의 기록을 잃지 않는다', async t => {
  const root = folder(t, { '옛글.md': '---\nauthorship: human\n---\n옛 글\n', '가.md': '글\n' }); fs.rmSync(path.join(root, '.folio/opened')); ok(await write(root, ['append', '가'], 'AI')); assert.equal(JSON.parse(get(root, '.folio/first-seen.json')).hashes.length, 1);
  ok(await write(root, ['append', '옛글'], 'AI')); assert.ok(Object.values(recordOf(root, '옛글').origins).some(origin => origin.how === 'human')); assert.match(get(root, '옛글.md'), /^---\nauthorship: mixed\n/);
  // Renamed while no app was open: the record is found by its text, and a new note with the old name does not replace it.
  const text = '내 글\n'; record(root, '이전', text, [[text.length, 'me']]); fs.renameSync(path.join(root, '이전.md'), path.join(root, '이후.md')); ok(await write(root, ['create', '이전'], '새 글')); ok(await write(root, ['append', '이후'], 'AI')); assert.match(shown(root, '이후'), /^m:내 글\|a:/); assert.equal(shown(root, '이전'), 'a:새 글\n');
  // A copy says nothing about who wrote it.
  record(root, '원본', text, [[text.length, 'me']]); put(root, '사본.md', text); ok(await write(root, ['append', '사본'], 'AI')); assert.match(shown(root, '사본'), /^u:내 글\|a:/); assert.equal(shown(root, '원본'), 'm:' + text);
});
test('줄바꿈, BOM, 글자 형식을 지키고, 읽을 수 없는 파일이나 기록은 건드리지 않는다', async t => {
  const root = folder(t, { '가.md': '\ufeff첫 줄\r\n둘째 줄\r\n' }); ok(await write(root, ['append', '가'], '새 글\r\n둘째\r\n')); const raw = get(root, '가.md'); assert.ok(raw.startsWith('\ufeff---\r\n')); assert.ok(raw.includes('첫 줄\r\n둘째 줄\r\n\r\n> [!ai]')); assert.ok(!/[^\r]\n/.test(raw)); assert.ok(shown(root, '가').startsWith('u:'));
  fs.writeFileSync(path.join(root, '나.md'), Buffer.from([0xff, 0xfe, 1])); assert.notEqual((await write(root, ['append', '나'], '글')).code, 0); assert.deepEqual([...fs.readFileSync(path.join(root, '나.md'))], [0xff, 0xfe, 1]);
  put(root, '다.md', '글\n'); put(root, '.folio/authorship/다.json', '{"version":2,"새":"형식"}'); assert.notEqual((await write(root, ['append', '다'], '글')).code, 0); assert.equal(get(root, '다.md'), '글\n'); assert.equal(get(root, '.folio/authorship/다.json'), '{"version":2,"새":"형식"}');
  for (const text of ['', '  \n', '```\n열린 코드', Buffer.from([0xff, 0x41])]) assert.equal((await write(root, ['append', '가'], text)).code, 2); assert.equal(get(root, '가.md'), raw);
});
test('잠깐 비어 있는 파일을 빈 노트로 보지 않는다', async t => {
  const root = folder(t), text = '내가 쓴 긴 글\n'; record(root, '가', text, [[text.length, 'me']]); const file = path.join(root, '가.md'); fs.writeFileSync(file, ''); const run = write(root, ['append', '가'], 'AI'); await sleep(900); fs.writeFileSync(file, text); ok(await run); assert.match(shown(root, '가'), /^m:내가 쓴 긴 글\|a:/);
});
test('콜아웃 안의 AI 글은 여러 줄로 바꿔도 콜아웃 안에 남는다', async t => {
  const root = folder(t, { '가.md': '내 글\n' }); ok(await write(root, ['append', '가'], '한 줄')); const file = path.join(root, '.folio/p.txt'); fs.writeFileSync(file, '한 줄'); ok(await write(root, ['replace', '가', '--passage', file], '첫 줄\n\n셋째 줄')); assert.ok(get(root, '가.md').endsWith('\n> 첫 줄\n>\n> 셋째 줄\n'), get(root, '가.md'));
});
test('Folio가 열려 있을 때 쓴 글은 AI 글로 들어가고, 입력하던 글도 남는다', async t => {
  const root = folder(t, { '가.md': '첫 줄\n\n끝\n' }), { store, note } = await openStore(t, root); const typed = '첫 줄 입력\n\n끝\n';
  const run = write(root, ['append', '가'], 'AI 글', { env: { FOLIO_SETTLE_MS: '2500' } }); await sleep(30); store.edit(note('가'), typed, { runs: [[3, 'u'], [3, 'm'], [4, 'u']], origins: {} }); ok(await run); await store.flush();
  assert.ok(await until(() => note('가').content === get(root, '가.md') && note('가').content.includes('AI 글'))); assert.ok(note('가').content.includes('첫 줄 입력')); let marks = store.marksOf(note('가')), text = note('가').content, seen = {}; each(marks.runs, 0, text.length, (from, to, mark) => { (seen[kindOf(mark)] ??= []).push(text.slice(from, to)); }); assert.deepEqual(seen.m, [' 입력']); assert.ok(seen.a.join('').includes('AI 글'));
});
test('속성이 있는 노트에 쓸 때 주인이 쓴 속성은 그대로다: 끝 줄바꿈, CRLF, 빈 본문, 빈칸만 있는 본문', async t => {
  const root = folder(t), OURS = /^(authorship|ai_agents|ai_updated)$/, plain = text => text.replace(/^\ufeff/, '').replace(/\r\n/g, '\n'), owned = text => frontmatter(plain(text)).props.filter(([key]) => !OURS.test(key));
  const fronts = ['---\ntags: a\n---', '---\ntags:\n  - a\n  - b\n제목: "가: 나"\n---', '---\n---', '---\nauthorship: ai\ntags: a\n---', '---\n{a: 1}\n---', '---\n  a: 1\n---', '---\n# 설명\na: |\n  긴 글\n  둘째\n---'], bodies = ['', '\n', '\n\n', '\n  \n', '\n   ', '\n본문', '\n본문\n', '\n\n# 제목\n\n본문\n'];
  const cases = fronts.flatMap((front, f) => bodies.flatMap((text, b) => [false, true].map(crlf => ({ name: `노트 ${f} ${b} ${crlf ? 'crlf' : 'lf'}`, front, text: crlf ? (front + text).replace(/\n/g, '\r\n') : front + text, crlf }))));
  const check = (item, before, how, after = get(root, item.name + '.md')) => {
    const text = plain(after), head = text.slice(0, frontmatter(text).length), said = `${how} ${JSON.stringify([before, after])}`;
    assert.ok(head.endsWith('\n---\n'), said); assert.deepEqual(owned(after), owned(before), said); if (item.crlf) assert.ok(!/[^\r]\n/.test(after), said); assert.ok(text.slice(head.length).includes('에이전트 글'), said); assert.ok(!/^---$/m.test(text.slice(head.length)), said);
    for (const line of item.front.split('\n')) if (!/^authorship/.test(line)) assert.ok(head.split('\n').includes(line), said);
    if (/^---\n(\{|  a)/.test(item.front)) assert.equal(head, item.front + '\n', said); // A form to which no line can be added.
    for (const line of plain(before).slice(frontmatter(plain(before)).length).split('\n')) if (line.trim()) assert.ok(text.slice(head.length).split('\n').includes(line), said);
    return after;
  };
  const each10 = async (list, work) => { for (let i = 0; i < list.length; i += 6) await Promise.all(list.slice(i, i + 6).map(work)); };
  // Every form in memory, and a part of them as real files.
  const who = { id: 'x1', agent: 'claude', time: '2026-12-01T00:00:00.000Z', day: '2026-12-01' };
  for (const item of cases) for (const heading of item.text.includes('# 제목') ? [null, '제목'] : [null]) { const text = plain(item.text), note = { text, marks: declared(text) }; check({ ...item, crlf: false }, text, 'text', addText(note, append(note, '에이전트 글', heading, who), who).text); }
  const real = cases.filter((_, i) => i % 7 === i / 7 % 7 || i < 4); for (const item of real) put(root, item.name + '.md', item.text); const fast = { env: { FOLIO_SETTLE_MS: '60', FOLIO_WAIT_MS: '60000' } };
  await each10(real, async item => { ok(await write(root, ['append', item.name], '에이전트 글', fast)); check(item, item.text, 'append'); });
  const some = cases.filter((_, i) => i % 11 === 5), passage = path.join(root, '.folio/p.txt'); fs.writeFileSync(passage, '에이전트 글');
  for (const args of [['append'], ['replace', '--passage', passage, '--propose']]) await each10(some, async item => { put(root, item.name + '.md', item.text.replace(/본문/g, '본문 에이전트 글')); if (args[0] === 'replace' && !item.text.includes('본문')) return; const before = get(root, item.name + '.md'); ok(await write(root, [args[0], item.name, ...args.slice(1)], '에이전트 글 둘', fast)); check(item, before, args.join()); });
  put(root, '바꿀 노트.md', '---\ntags: a\n---'); ok(await write(root, ['append', '바꿀 노트'], '에이전트 글', fast)); ok(await write(root, ['replace', '바꿀 노트', '--passage', passage], '에이전트 글 둘', fast)); check({ name: '바꿀 노트', front: '---\ntags: a\n---' }, '---\ntags: a\n---', 'replace');
});
test('방금 쓴 글을 사람이 고치거나 되돌리면 다시 넣지 않는다', async t => {
  const root = folder(t), passage = path.join(root, '.folio/p.txt'), now = name => get(root, name + '.md'), slow = { env: { FOLIO_SETTLE_MS: '1200' } };
  const during = async (args, input, change) => { const name = args[1], before = now(name), run = write(root, args, input, slow); assert.ok(await until(() => now(name) !== before)); await sleep(150); const text = change(now(name), before); fs.writeFileSync(path.join(root, name + '.md'), text); return { result: await run, text, left: now(name) }; };
  // A correction in a note that says AI without a callout.
  put(root, '빈.md', ''); let done = await during(['append', '빈'], '회의는 화요일에 한다', text => text.replace('화요일에', '수요일 오후에')); ok(done.result); assert.equal(done.left, done.text); assert.equal(done.result.json.repaired, 0);
  put(root, '빈 노트.md', ''); done = await during(['append', '빈 노트'], '다음 회의 장소는 삼층', text => text.replace('다음 회의 장소는 삼층', '전혀 다른 말')); assert.equal(done.left, done.text); assert.equal(done.result.code, 8); // Nobody knows whether this was a correction.
  // The passage of a replace.
  fs.writeFileSync(passage, '회의는 수요일 오후에 한다'); record(root, '교체', '앞 문장. 회의는 수요일 오후에 한다. 뒤 문장.\n', [[6, 'me'], [14, 'ai', 'x1'], [8, 'me']], { x1: { kind: 'ai', tool: 'codex' } });
  done = await during(['replace', '교체', '--passage', passage], '회의는 목요일에 한다', text => text.replace('목요일에', '금요일에')); ok(done.result); assert.equal(done.left, done.text);
  // Taken back: the person wins, and what was the person's own text still is.
  const old = '앞 문장. 회의는 수요일 오후에 한다. 뒤 문장.\n'; record(root, '되돌림', old, [[6, 'me'], [14, 'ai', 'x1'], [8, 'me']], { x1: { kind: 'ai', tool: 'codex' } }); const kinds = shown(root, '되돌림');
  done = await during(['replace', '되돌림', '--passage', passage], '회의는 목요일에 한다', (_text, before) => before); assert.equal(done.result.code, 8); assert.match(done.result.json.message, /되돌/); assert.equal(done.left, old); assert.equal(shown(root, '되돌림'), kinds);
  done = await during(['append', '되돌림'], '더한 글', text => text.replace(/\n+> \[!ai\][^]*$/, '\n')); assert.equal(done.result.code, 8); assert.equal(done.left, done.text);
  // Two commands that take each other back end soon.
  record(root, '둘', '하나\n', [[3, 'ai', 'x1']], { x1: { kind: 'ai', tool: 'codex' } }); const a = path.join(root, '.folio/a.txt'), b = path.join(root, '.folio/b.txt'); fs.writeFileSync(a, '하나'); fs.writeFileSync(b, '다른 것'); const first = write(root, ['replace', '둘', '--passage', a], '다른 것', slow); assert.ok(await until(() => now('둘').includes('다른'))); await write(root, ['replace', '둘', '--passage', b], '하나', slow); assert.equal((await first).code, 8); assert.ok(now('둘').includes('하나')); assert.ok(fs.readdirSync(path.join(root, '.folio/history'), { recursive: true }).filter(name => /둘.*\.md$/.test(name)).length <= 3);
});
test('쓴 직후 다른 노트가 같은 이름을 쓰면 그 노트에는 쓰지 않는다', async t => {
  const root = folder(t, { '가.md': '# 원래 노트\n\n첫 문단\n둘째 문단\n' }), run = write(root, ['append', '가'], 'AI 글', { env: { FOLIO_SETTLE_MS: '1200' } }); assert.ok(await until(() => get(root, '가.md').includes('AI 글')));
  fs.renameSync(path.join(root, '가.md'), path.join(root, '옮김.md')); fs.writeFileSync(path.join(root, '가.md'), '새로 쓰는 노트\n'); assert.equal((await run).code, 8); assert.equal(get(root, '가.md'), '새로 쓰는 노트\n'); assert.ok(get(root, '옮김.md').includes('AI 글'));
});
test('마지막 줄을 입력하는 동안 더해도 충돌 노트가 없고, 같은 자리의 충돌은 명령 하나에 노트 하나다', async t => {
  const root = folder(t, { '가.md': '첫 줄\n\n끝' }), { store, note } = await openStore(t, root); let typed = '끝', going = true;
  const typing = (async () => { for (let i = 0; going; i++) { const now = note('가').content, next = typed + '가나다라마바사'[i % 7], at = now.indexOf(typed), text = now.slice(0, at) + next + now.slice(at + typed.length); store.edit(note('가'), text, { runs: [[text.length, 'u']], origins: {} }); typed = next; await sleep(90); } })();
  await sleep(400); ok(await write(root, ['append', '가'], 'AI 글', { env: { FOLIO_SETTLE_MS: '2000' } })); going = false; await typing; await store.flush(); assert.deepEqual(files(root), ['가.md']); assert.ok(get(root, '가.md').includes(typed + '\n')); assert.equal(get(root, '가.md').split('AI 글').length, 2);
  // An old program writes again and again into the replaced files, each time something else at the same place.
  const other = folder(t); record(other, '나', '첫 문장\n', [[5, 'ai', 'x1']], { x1: { kind: 'ai', tool: 'codex' } }); const passage = path.join(other, '.folio/p.txt'); fs.writeFileSync(passage, '첫 문장'); const own = path.join(other, '나.md');
  const f = new Folder(other), change = to => now => ({ ...now, text: now.text.replace(/문장.*/, to), marks: { runs: [[now.text.replace(/문장.*/, to).length, 'u']], origins: {} } }), last = await f.commit('나.md', change('문장 하나'));
  for (const text of ['문장 둘', '문장 셋', '문장 넷']) await f.takeLate('나.md', last.note.text, { text: `첫 ${text}\n` }); await f.close(); const copies = files(other).filter(name => name.includes('충돌')); assert.equal(copies.length, 1); assert.ok(get(other, copies[0]).includes('넷')); assert.ok(fs.readdirSync(path.join(other, '.folio/history'), { recursive: true }).some(name => name.includes('충돌'))); assert.ok(get(other, '나.md').includes('하나')); assert.ok(own);
});
test('바꿀 글의 앞뒤 빈 줄과 노트의 구조는 그대로 둔다', async t => {
  const root = folder(t), file = path.join(root, '.folio/p.txt'), swap = (name, passage, text) => { fs.writeFileSync(file, passage); return write(root, ['replace', name, '--passage', file], text); }, ai = { x1: { kind: 'ai', tool: 'codex' } };
  const text = '내 글\n\nAI 문장\n\n## 내 제목\n'; record(root, '가', text, [[5, 'me'], [7, 'ai', 'x1'], [8, 'me']], ai);
  ok(await swap('가', 'AI 문장\n\n', 'x')); assert.ok(get(root, '가.md').includes('내 글\n\nx\n\n## 내 제목\n')); ok(await swap('가', '\n\nx\n\n', 'y\n\n\n')); assert.ok(get(root, '가.md').includes('내 글\n\ny\n\n## 내 제목\n'));
  // A new first line that would turn the text below it into properties, or hide it.
  const line = 'AI 첫 줄\n내 글\n\n---\n\n끝\n'; record(root, '나', line, [[7, 'ai', 'x1'], [line.length - 7, 'me']], ai);
  for (const bad of ['---', '글 %% 주석', '글 <!-- 주석']) { const result = await swap('나', 'AI 첫 줄', bad); assert.equal(result.code, 2, bad); assert.equal(get(root, '나.md'), line); assert.equal((await write(root, ['append', '나'], bad === '---' ? '```\n열림' : bad)).code, 2, bad); }
  ok(await swap('나', 'AI 첫 줄', '`%%` 두 개와 %% 닫힌 주석 %%')); assert.ok(get(root, '나.md').includes('내 글\n\n---\n\n끝\n'));
  assert.equal((await write(root, ['append', '가'.repeat(300)], '글')).code, 2); assert.equal((await write(root, ['create', '나'.repeat(300)], '글')).code, 2);
});
test('있는 노트를 바꾸면 더할 때도 이전 버전을 남긴다. 자주 더해도 하루에 정한 수만 남는다', async t => {
  const root = folder(t, { '가.md': '내 글\n' }), day = path.join(root, '.folio/history', TODAY); const first = ok(await write(root, ['append', '가'], '글 1')); assert.equal(get(root, first.json.previous), '내 글\n');
  const f = new Folder(root), before = get(root, '가.md'); for (let i = 0; i < 40; i++) f.files.keepVersion('가.md', f.files.read('가.md').hash, '추가 전', 20);
  const names = fs.readdirSync(day).filter(name => /^가 \(추가 전 .*\.md$/.test(name)); assert.equal(names.length, 20); assert.ok(fs.existsSync(path.join(root, first.json.previous))); assert.equal(fs.readdirSync(day).filter(name => /^가 \(추가 전 .*\.json$/.test(name)).length <= 20, true); assert.equal(get(root, '가.md'), before); await f.close();
});
test('이전 버전의 번호가 겹쳐도 명령이 실패하지 않고, 이미 있는 버전을 덮어쓰지 않는다', async t => {
  // Every number begins with the same four digits, as when two commands happen to draw the same one.
  const real = crypto.randomUUID, same = digits => { crypto.randomUUID = () => digits + real().slice(4); syncBuiltinESMExports(); }; t.after(() => { crypto.randomUUID = real; syncBuiltinESMExports(); });
  const root = folder(t, { '가.md': '내 글\n' }), day = path.join(root, '.folio/history', TODAY), f = new Folder(root), who = f.who({ agent: 'claude' }), kept = []; same('fffe');
  for (let i = 0; i < 4; i++) { const before = get(root, '가.md'), done = await f.commit('가.md', note => addText(note, append(note, `글 ${i}`, null, who), who), { version: '추가 전' }); kept.push([done.kept, before]); }
  assert.deepEqual(kept.map(([file]) => path.basename(file)), ['fffe', 'ffff', '0000', '0001'].map(number => `가 (추가 전 ${number}).md`)); for (const [file, before] of kept) assert.equal(get(root, file), before);
  // The record beside each version belongs to that version.
  for (const [file, before] of kept.slice(1)) assert.equal(JSON.parse(get(root, file.replace(/\.md$/, '.json'))).text, before);
  // Somebody else's file with that name stays, too.
  fs.writeFileSync(path.join(day, '가 (교체 전 abcd).md'), '남의 파일'); same('abcd'); const other = f.files.keepVersion('가.md', f.files.read('가.md').hash, '교체 전');
  assert.equal(path.basename(other), '가 (교체 전 abce).md'); assert.equal(get(root, path.relative(root, path.join(day, '가 (교체 전 abcd).md'))), '남의 파일'); assert.deepEqual(f.warnings, []); await f.close();
});
test('그날의 첫 버전을 다른 프로그램이 같은 순간에 남겨도 오류로 알리지 않고 덮어쓰지 않는다', async t => {
  const root = folder(t, { '가.md': '내 글\n' }), f = new Folder(root), { ownFolder } = f.files; let once = true;
  f.files.ownFolder = function (...parts) { const dir = ownFolder.apply(this, parts); if (once && parts[0] === 'history') { once = false; fs.writeFileSync(path.join(dir, '가.md'), '먼저'); } return dir; };
  f.files.keepHistory('가.md', Buffer.from('내 글\n')); assert.equal(once, false); assert.equal(get(root, `.folio/history/${TODAY}/가.md`), '먼저'); assert.deepEqual(f.warnings, []); await f.close();
});
test('덮어쓰인 글과 비슷한 글을 다른 에이전트가 더해도 내 글이 남았다고 하지 않는다', async t => {
  const root = folder(t, { '가.md': '첫 줄\n\n끝\n' }), file = path.join(root, '가.md'), run = write(root, ['append', '가'], '에이전트 글 3번'); assert.ok(await until(() => get(root, '가.md').includes('3번')));
  fs.writeFileSync(file, '첫 줄 입력\n\n끝\n'); const f = new Folder(root), who = f.who({ agent: 'claude' }); await f.commit('가.md', note => addText(note, append(note, '에이전트 글 4번', null, who), who)); await f.close();
  ok(await run); for (const text of ['> 에이전트 글 3번\n', '> 에이전트 글 4번\n', '첫 줄 입력\n']) assert.equal(get(root, '가.md').split(text).length, 2, text);
});
/** Two commands in one process, so that each step has its place. The first has written, then its text was written over. */
async function pair(t, over = '첫 줄 입력\n\n끝\n', before = null) {
  const root = folder(t, { '가.md': '첫 줄\n\n끝\n' }), file = path.join(root, '가.md'), a = new Folder(root), b = new Folder(root), who = a.who({ agent: 'claude' }), other = b.who({ agent: 'claude' }); t.after(async () => { await a.close(); await b.close(); });
  const theirs = note => addText(note, append(note, '에이전트 글 4번', null, other), other), count = text => get(root, '가.md').split(text).length - 1;
  await before?.(b, theirs);
  const change = note => addText(note, append(note, '에이전트 글 3번', null, who), who), first = await a.commit('가.md', change); if (over !== null) fs.writeFileSync(file, over);
  return { root, file, a, b, theirs, count, keep: () => a.keep('가.md', first, change, '에이전트 글 3번') };
}
/** Runs `work` right after the note was read, but not for a read that is about to write. */
const afterRead = (a, work) => { const load = a.load.bind(a); a.load = (...args) => { const note = load(...args); if (!args[1]?.claim) work(note); return note; }; };
/** All that another command does to file and record, without the lock and without a pause. */
const writeAll = (b, theirs) => { const next = theirs(b.load('가.md', { claim: true })), { hash } = b.files.read('가.md'); b.settleRecord('가.md', next, b.files.save('가.md', next.text, hash, toRecord(next.marks, next.text))); };
test('노트를 읽은 직후 다른 명령이 파일을 바꿔도 사람이 되돌렸다고 보지 않는다', async t => {
  const { a, b, theirs, count, keep } = await pair(t); let once = true; afterRead(a, () => { if (once) { once = false; writeAll(b, theirs); } });
  assert.equal((await keep()).repaired, 1); for (const text of ['> 에이전트 글 3번\n', '> 에이전트 글 4번\n', '첫 줄 입력\n']) assert.equal(count(text), 1, text);
});
test('다른 명령이 파일은 바꾸고 기록은 아직 쓰지 않았을 때 비슷한 글을 내 글로 보지 않는다', async t => {
  for (const locked of [true, false]) { // Folio writes in the same order, and without the lock of the commands.
    const { a, b, theirs, count, keep } = await pair(t), release = locked ? await b.lock(Date.now() + 1000) : () => {}, note = b.load('가.md', { claim: true }), next = theirs(note);
    b.files.save('가.md', next.text, note.hash); const kept = keep(); await sleep(400); b.settleRecord('가.md', next, b.files.saveRecord('가.md', toRecord(next.marks, next.text))); release();
    assert.equal((await kept).repaired, 1); for (const text of ['> 에이전트 글 3번\n', '> 에이전트 글 4번\n', '첫 줄 입력\n']) assert.equal(count(text), 1, text); a.stop();
  }
});
test('먼저 쓴 다른 명령이 글을 다시 넣거나 편집기가 그 글을 되살려도 내 글로 보거나 되돌렸다고 보지 않는다', async t => {
  for (const back of ['command', 'editor']) {
    const { file, b, theirs, count, keep } = await pair(t, null, async (other, change) => { await other.commit('가.md', change); }); const typed = '첫 줄 입력\n\n끝\n', callout = get(path.dirname(file), '가.md').match(/> \[!ai\].*\n> 에이전트 글 4번\n/)[0]; fs.writeFileSync(file, typed);
    if (back === 'command') await b.commit('가.md', theirs); else { const { marks } = b.load('가.md'); b.files.saveRecord('가.md', toRecord(marks, typed)); fs.writeFileSync(file, typed.replace('입력', '입력 둘') + '\n' + callout); }
    assert.equal((await keep()).repaired, 1, back); for (const text of ['> 에이전트 글 3번\n', '> 에이전트 글 4번\n', '첫 줄 입력']) assert.equal(count(text), 1, back + text);
  }
});
test('이전 파일에 쓴 옛 글이 늦게 도착해도 그 뒤에 쓴 새 글을 되돌리지 않는다', async t => {
  const { root, file, a, count, keep } = await pair(t, null); fs.writeFileSync([...a.files.late.keys()][0], '첫 줄 옛 입력\n\n끝\n'); fs.writeFileSync(file, '첫 줄 새 입력\n\n끝\n'); await keep();
  for (const text of ['첫 줄 새 입력\n', '> 에이전트 글 3번\n']) assert.equal(count(text), 1, text); const copies = files(root).filter(name => name.includes('충돌')); assert.equal(copies.length, 1); assert.ok(get(root, copies[0]).includes('첫 줄 옛 입력'));
});
// base, note, text written late, and whether that text needs a note of its own.
for (const [name, base, now, late, copy] of [
  ['한 줄을 이어 쓰는 동안 그 앞의 내용이 늦게 오면', '내 줄 1m', '내 줄 1m 1n 2a', '내 줄 1m 1n', false],
  ['한 글자라도 노트에 없으면', '내 줄 1m', '내 줄 1m 1n 2a', '내 줄 1m 1k', true],
  ['바뀐 여러 줄이 순서대로 다 있으면', '첫 줄 1m\n\n둘째 줄 1m\n\n끝', '첫 줄 1m 1n 2a\n\n둘째 줄 1m 1n 2a\n새 줄입니다 더\n\n끝', '첫 줄 1m 1n\n\n둘째 줄 1m 1n\n새 줄입니다\n\n끝', false],
  ['바뀐 여러 줄 가운데 하나가 없으면', '첫 줄 1m\n\n둘째 줄 1m\n\n끝', '첫 줄 1m 1n 2a\n\n둘째 줄 1m 3c\n\n끝', '첫 줄 1m 1n\n\n둘째 줄 1m 1n\n\n끝', true],
  ['바뀐 여러 줄의 순서가 다르면', '하나 1m\n\n끝', '둘이라는 줄\n하나 1m 1n 2a\n\n끝', '하나 1m 1n\n둘이라는 줄\n\n끝', true],
  ['같은 글이 노트의 다른 자리에 전부터 있었으면', '할 일 하나\n\n할 일 하나 끝냄', '할 일 하나 미룸\n\n할 일 하나 끝냄', '할 일 하나 끝냄\n\n할 일 하나 끝냄', true],
  ['짧은 줄이 다른 줄의 앞부분과 우연히 같으면', '값 4', '값 50', '값 5', true],
  ['늦은 글이 줄을 줄이기만 했으면', '내 줄 1m 1n', '내 줄 1m 1n 2a', '내 줄 1m', false],
]) test(`${name} 충돌 노트를 ${copy ? '만든다' : '만들지 않는다'}`, async t => {
  const root = folder(t, { '가.md': now + '\n' }), f = new Folder(root), result = await f.takeLate('가.md', base + '\n', { text: late + '\n' }); await f.close();
  const copies = files(root).filter(name => name.includes('충돌')); assert.equal(copies.length, copy ? 1 : 0); assert.equal(f.warnings.length, copy ? 1 : 0); assert.ok(result.same); assert.equal(get(root, '가.md'), now + '\n'); if (copy) assert.ok(get(root, copies[0]).includes(late));
});
test('덮어쓰인 노트에 늦은 글을 합쳐도 빠진 에이전트 글을 다시 넣는다', async t => {
  const { file, a, count, keep } = await pair(t, null); fs.writeFileSync([...a.files.late.keys()][0], '첫 줄\n\n끝 늦은 입력\n'); await sleep(0); fs.writeFileSync(file, '첫 줄 새 입력\n\n끝\n'); await until(() => a.late.length || !a.files.late.size); await keep();
  for (const text of ['첫 줄 새 입력\n', '끝 늦은 입력\n', '> 에이전트 글 3번\n']) assert.equal(count(text), 1, text);
});
/** Commands that write `texts` one after the other. `edit(change)`: an editor saves in place; `wait(i)`: how the command of that text ends. */
async function several(t, ...texts) {
  const root = folder(t, { '가.md': '첫 줄\n\n끝\n' }), file = path.join(root, '가.md'), stale = [get(root, '가.md')], all = [];
  const add = async text => { const f = new Folder(root), who = f.who({ agent: 'claude' }), change = note => addText(note, append(note, text, null, who), who), first = await f.commit('가.md', change); t.after(() => f.close()); all.push({ f, first, change, text }); stale.push(get(root, '가.md')); }; for (const text of texts) await add(text);
  const count = text => get(root, '가.md').split(text).length - 1, run = i => { const { f, first, change, text } = all[i]; return f.keep('가.md', first, change, text).then(() => 'kept', error => error.message.match(/되돌|남지 않았/)?.[0] ?? error.message); };
  return { add, count, run, stale, edit: change => fs.writeFileSync(file, change(get(root, '가.md'))), without: text => now => now.replace(new RegExp(`\\n> \\[!ai\\].*\\n> ${text}\\n`), '') };
}
test('비슷한 글 가운데 하나를 사람이 지워도 남은 글은 그 명령의 글이다', async t => {
  for (const [one, two] of [['점검 완료: 이상 없음', '점검 완료: 이상 있음'], ['에이전트 글 1번', '에이전트 글 2번'], ['회의록을 정리했습니다', '빌드가 실패했어요'], ['요약\n> 끝났습니다', '검토\n> 끝났습니다']]) for (const removed of [0, 1]) {
    const [gone, left] = removed ? [two, one] : [one, two], { add, count, run, edit, without } = await several(t, ...[one, two].map(text => text.replace('\n> ', '\n'))), ends = [run(0), run(1)]; await sleep(100); edit(without(gone)); assert.equal(count(`> ${gone}\n`), 0);
    // Another command, and then the person types elsewhere.
    await sleep(200); await add('전혀 다른 글'); await sleep(200); edit(now => now.replace('첫 줄', '첫 줄 입력')); assert.deepEqual(await Promise.all(ends), removed ? ['kept', '되돌'] : ['되돌', 'kept'], one); assert.equal(count(`> ${left}\n`), 1); assert.equal(count(`> ${gone}\n`), 0); assert.equal(count('첫 줄 입력\n'), 1);
  }
});
test('옛 글을 연 편집기가 먼저 쓴 AI 글만 고쳐 저장해도 나중 글을 다시 넣는다', async t => {
  for (const [one, two] of [['먼저 쓴 에이전트 문장입니다', '나중 글입니다'], ['점검 완료: 이상 없음', '점검 완료: 이상 있음']]) {
    const { count, run, edit, stale } = await several(t, one, two); edit(() => stale[1].replace(one, one + ' 입력')); assert.equal(await run(1), 'kept'); for (const text of [`> ${one} 입력\n`, `> ${two}\n`]) assert.equal(count(text), 1, text);
  }
});
test('덮어쓰였다가 다시 들어온 다른 명령의 비슷한 글을 내 글로 보지 않는다', async t => {
  const { count, run, edit, stale, without } = await several(t, '에이전트 글 1번', '에이전트 글 2번'), back = text => until(() => count(`> ${text}\n`) === 1); edit(() => stale[0].replace('첫 줄', '첫 줄 입력'));
  const second = run(1); assert.ok(await back('에이전트 글 2번')); const first = run(0); assert.ok(await back('에이전트 글 1번')); await sleep(150);
  edit(now => without('에이전트 글 2번')(now).replace('첫 줄 입력', '첫 줄 입력 더')); assert.deepEqual(await Promise.all([first, second]), ['kept', 'kept']); for (const text of ['첫 줄 입력 더\n', '> 에이전트 글 1번\n', '> 에이전트 글 2번\n']) assert.equal(count(text), 1, text);
});
test('읽을 때마다 노트가 바뀌면 글이 빠졌을 수 있다고 알린다', async t => {
  const { file, a, keep } = await pair(t); let i = 0; afterRead(a, () => fs.writeFileSync(file, `첫 줄 입력 ${++i}\n\n끝\n`)); await assert.rejects(keep(), error => error.code === 'not-kept' && /빠졌을 수/.test(error.message)); assert.ok(get(path.dirname(file), '가.md').startsWith('첫 줄 입력 '));
});
test('마지막 확인 직전에 덮어쓰이거나 비워져도 글이 없는데 성공이라고 하지 않는다', async t => {
  // The last thing before the end is the look at the note for its record.
  const one = await pair(t, null), { alone } = one.a; let once = true; one.a.alone = work => { if (once) { once = false; fs.writeFileSync(one.file, '첫 줄 입력\n\n끝\n'); } return alone.call(one.a, work); }; await one.keep(); assert.equal(one.count('> 에이전트 글 3번\n'), 1); assert.equal(one.count('첫 줄 입력\n'), 1);
  const two = await pair(t, ''); await assert.rejects(two.keep(), { code: 'not-kept' }); assert.equal(get(two.root, '가.md'), '');
});
test('Folio에서 글을 지우고 다른 곳도 고치면 기록이 조금 늦어도 다시 넣지 않는다', async t => {
  const { root, a, b, keep } = await pair(t, null), note = b.load('가.md', { claim: true }), text = '첫 줄 입력\n\n끝\n'; b.files.save('가.md', text, note.hash); const kept = keep(); await sleep(150);
  b.files.saveRecord('가.md', toRecord({ runs: [[text.length, 'm']], origins: {} }, text)); await assert.rejects(kept, error => error.code === 'not-kept' && /되돌/.test(error.message)); assert.equal(get(root, '가.md'), text); a.stop();
});
test('무슨 일이 있었는지: 덮어썼을 때만 다시 넣는다', () => {
  const mine = '내 글 앞. 내 문장 뒤.\n', callout = '\n\n> [!ai]+ AI 작성 · claude (2026-12-01)\n> 새로 쓴 문장.\n', written = mine.trimEnd() + callout, is = (now, state, before = mine, after = written, body = '새로 쓴 문장.', passage) => assert.equal(fate(before, after, now, body, passage), state, now);
  is(written, 'kept'); is(mine, 'undone'); is(mine.trimEnd() + '\n\n', 'undone'); is('---\na: 1\n---\n' + mine, 'undone'); is('내 글 앞. 내 문장 뒤. 더 쓴 문장\n', 'lost'); is(mine + '문장 새 줄\n', 'lost'); is(mine + '\n새로 고친 문장.\n', 'kept'); is('전혀 다른 노트\n둘째\n', 'unsure');
  is('하나 둘 셋', 'kept', '', '하나 둘', '하나 둘'); is('하나 덜', 'unsure', '', '하나 둘', '하나 둘'); is('관계없는 글', 'unsure', '', '하나 둘', '하나 둘');
  // A passage that stands inside the new text says nothing.
  is('앞 AI 문장 덤 뒤', 'unsure', '앞 AI 문장 뒤', '앞 AI 문장 더 뒤', 'AI 문장 더', 'AI 문장'); is('앞 AI 문장 뒤\n새 줄', 'lost', '앞 AI 문장 뒤', '앞 AI 문장 더 뒤', 'AI 문장 더', 'AI 문장'); is('앞 AI 문장 뒤 입력', 'lost', '앞 AI 문장 뒤', '앞 새 글 뒤', '새 글', 'AI 문장'); is('다른 노트', 'unsure', '앞 AI 문장 뒤', '앞 새 글 뒤', '새 글', 'AI 문장');
  // The person has edited the old text, so the new one is not there. An edit of the new text is one.
  is('회의에서 예산을 꼭 정한다', 'unsure', '회의에서 예산을 정한다', '회의에서 인원과 장소를 정한다', '회의에서 인원과 장소를 정한다', '회의에서 예산을 정한다'); is('회의에서 인원과 장소를 꼭 정한다', 'kept', '회의에서 예산을 정한다', '회의에서 인원과 장소를 정한다', '회의에서 인원과 장소를 정한다', '회의에서 예산을 정한다');
  // The properties that the command added say nothing about whose text won.
  const front = '---\nauthorship: mixed\nai_agents:\n  - claude\nai_updated: 2026-12-25\n---\n'; for (const [now, state] of [['예산은 내가 고친 구십만 원입니다.', 'unsure'], ['예산은 꼭 이백만 원입니다.', 'kept']]) for (const old of ['', front]) is(front + now, state, old + '예산은 백만 원입니다.', front + '예산은 이백만 원입니다.', '예산은 이백만 원입니다.', '예산은 백만 원입니다.');
});
test('바꾼 글보다 사람의 수정이 이겨서 새 글이 노트에 없으면 성공이라고 하지 않는다', async t => {
  const root = folder(t), passage = path.join(root, '.folio/p.txt'), text = '내 글 앞.\n\n회의에서 예산을 정한다.\n'; fs.writeFileSync(passage, '회의에서 예산을 정한다.'); record(root, '가', text, [[8, 'me'], [text.length - 9, 'ai', 'x1'], [1, 'me']], { x1: { kind: 'ai', tool: 'codex' } });
  const run = write(root, ['replace', '가', '--passage', passage], '회의에서 인원과 장소를 정한다.'); assert.ok(await until(() => get(root, '가.md').includes('장소를')));
  fs.writeFileSync(path.join(root, '가.md'), text.replace('예산을', '예산을 꼭')); const result = await run; assert.equal(result.code, 8, result.out); assert.match(result.json.message, /남지 않았습니다/); assert.equal(get(root, '가.md'), text.replace('예산을', '예산을 꼭'));
  // Folio merges the edit into the file as the command left it, with the properties that are new there.
  record(root, '나', text, [[8, 'me'], [text.length - 9, 'ai', 'x1'], [1, 'me']], { x1: { kind: 'ai', tool: 'codex' } }); const second = write(root, ['replace', '나', '--passage', passage], '회의에서 인원을 정한다.'); assert.ok(await until(() => get(root, '나.md').includes('인원을')));
  const written = get(root, '나.md'); assert.match(written, /^---\n/); fs.writeFileSync(path.join(root, '나.md'), written.replace('인원을', '예산을 꼭')); assert.equal((await second).code, 8);
});
// Two commands, one right after the other, and Folio saves in between: the second one has kept the text of the first as 추가 전, but has not written yet.
const commandAdds = (command, rel, text) => command.commit(rel, note => { const who = command.who({ agent: 'claude' }); return addText(note, append(note, text, null, who), who); }, { version: '추가 전' });
test('다음 명령이 방금 보관한 지금 글을 Folio가 읽어도 되돌린 것으로 보지 않는다', async t => {
  const root = folder(t, { '회의.md': '# 회의\n\n내 줄\n\n끝 줄\n' }), { store, vault, note, notices } = await openStore(t, root), command = new Folder(root); t.after(() => command.close()); vault.ready = false; // No report from the watcher comes first.
  store.edit(note('회의'), note('회의').content.replace('내 줄', '내 줄 하나')); await store.flush();
  await commandAdds(command, '회의.md', '첫째 점검'); await sleep(20); store.edit(note('회의'), note('회의').content.replace('하나', '하나 둘'));
  command.files.keepVersion('회의.md', command.load('회의.md').hash, '추가 전', 20); await store.flush(); await commandAdds(command, '회의.md', '둘째 점검');
  const text = get(root, '회의.md'); for (const part of ['내 줄 하나 둘\n', '첫째 점검', '둘째 점검']) assert.equal(text.split(part).length, 2, part);
  assert.deepEqual(files(root), ['회의.md']); assert.deepEqual(notices, []);
});
for (const [how, back] of [['복사하면', (from, to) => fs.copyFileSync(from, to)], ['바꿔 놓으면', (from, to) => { fs.copyFileSync(from, to + '.x'); fs.utimesSync(to + '.x', 1e9, 1e9); fs.renameSync(to + '.x', to); }]]) test(`Folio가 본 적 없는 버전을 이력에서 ${how}, 다음 명령이 그 글을 다시 보관해도 되돌린 것이다`, async t => {
  const root = folder(t, { '회의.md': '# 회의\n\n내 줄\n\n끝 줄\n' }), { store, vault, note, notices } = await openStore(t, root), command = new Folder(root); t.after(() => command.close()); vault.ready = false;
  await commandAdds(command, '회의.md', '첫째 점검'); const kept = (await commandAdds(command, '회의.md', '둘째 점검')).kept, old = get(root, kept); await store.external({ changed: [vault.read('회의.md')] });
  const mine = note('회의').content.replace('내 줄', '내 줄 하나'); store.edit(note('회의'), mine); await store.flush(); await sleep(20);
  back(path.join(root, kept), path.join(root, '회의.md')); await sleep(20); command.files.keepVersion('회의.md', command.load('회의.md').hash, '추가 전', 20);
  await store.external({ changed: [vault.outside('회의.md', vault.describe('회의.md', ...Object.values(vault.readBytes(path.join(root, '회의.md')))), vault.readBytes(path.join(root, '회의.md')))] }); await store.flush();
  assert.equal(note('회의').content, old); assert.match(notices.join(), /이전 내용으로 되돌렸습니다/); const copy = files(root).find(name => name.includes('충돌')); assert.equal(get(root, copy), mine);
});
for (const next of [false, true]) test(`Folio가 본 적 없는 옛 버전을 이력에서 옮겨 와서 방금 쓴 줄이 빠지면, 그 글을 따로 남긴다: 다음 명령 ${next ? '있음' : '없음'}`, async t => {
  const old = '# 회의\n\n' + '같은 문단입니다. '.repeat(20) + '\n\n끝 줄\n', mine = old.replace('\n\n끝', '\n\n방금 쓴 줄\n\n끝'), root = folder(t, { '회의.md': '짧은 글\n' }), { store, vault, note, notices } = await openStore(t, root), command = new Folder(root); t.after(() => command.close()); vault.ready = false;
  const kept = path.join(root, '.folio/history/2026-01-01/회의.md'), file = path.join(root, '회의.md'); fs.mkdirSync(path.dirname(kept), { recursive: true }); fs.writeFileSync(kept, old); await sleep(20); store.edit(note('회의'), mine); await store.flush(); await sleep(20); fs.renameSync(kept, file); await sleep(20);
  if (next) command.files.keepVersion('회의.md', command.load('회의.md').hash, '추가 전', 20); const found = vault.readBytes(file); await store.external({ changed: [vault.outside('회의.md', vault.describe('회의.md', found.bytes, found.stat), found)] }); await store.flush();
  assert.equal(note('회의').content, old); assert.match(notices.join(), /되돌리기 전 내용을/); assert.deepEqual(files(root).filter(name => name.includes('충돌')).map(name => get(root, name)), [mine]);
});
test('다른 앱에서 방금 쓴 줄을 지우는 것은 되돌리기가 아니다', async t => {
  const old = '# 회의\n\n' + '같은 문단입니다. '.repeat(20) + '\n\n끝 줄\n', root = folder(t, { '회의.md': '짧은 글\n' }), { store, note, notices } = await openStore(t, root); store.edit(note('회의'), old.replace('\n\n끝', '\n\n방금 쓴 줄\n\n끝')); await store.flush(); await sleep(20);
  fs.writeFileSync(path.join(root, '회의.md'), old); assert.ok(await until(() => note('회의').content === old)); await store.flush(); assert.deepEqual(files(root), ['회의.md']); assert.deepEqual(notices, []);
});
for (const [name, change, copies] of [['줄 끝 공백만', text => text.replace(/ +$/gm, ''), 0], ['빈 줄만', text => text.replace('\n\n끝', '\n끝'), 0], ['공백과 글이 함께', text => text.replace(/ +$/gm, '').replace('방금 ', ''), 1]]) test(`수정 시각을 옛것으로 돌리는 도구 때문에 ${name} 빠지면 충돌 노트는 ${copies}개다`, async t => {
  const mine = '# 회의\n\n' + '같은 문단입니다. '.repeat(20) + '\n\n방금 쓴 줄  \n\n끝 줄\n', root = folder(t, { '회의.md': '짧은 글\n' }), { store, vault, note, notices } = await openStore(t, root), file = path.join(root, '회의.md'); vault.ready = false;
  store.edit(note('회의'), mine); await store.flush(); fs.writeFileSync(file, change(mine)); fs.utimesSync(file, 1.7e9, 1.7e9); const found = vault.readBytes(file); await store.external({ changed: [vault.outside('회의.md', vault.describe('회의.md', found.bytes, found.stat), found)] }); await store.flush();
  assert.equal(note('회의').content, change(mine)); assert.equal(files(root).length, 1 + copies); assert.equal(notices.length, copies);
});
