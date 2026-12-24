// The `folio` command as an agent runs it: a process of its own on a real folder.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { declared, each, fromRecord, kindOf, originOf } from '../authorship/core.js';
import { textHash } from '../desktop/folder-vault.mjs';
import { Notes } from '../obsidian-plugin/src/notes.js';
import { files, openStore, sleep, tempFolder, until } from './helpers.mjs';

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
