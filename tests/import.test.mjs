import test from 'node:test';
import assert from 'node:assert/strict';
import { importFolder } from '../import.js';
const file = (path, body, extra = {}) => { const data = Buffer.from(body); return { webkitRelativePath: path, name: path.split('/').at(-1), size: data.length, lastModified: 123, arrayBuffer: async () => data.buffer.slice(data.byteOffset, data.byteOffset + data.length), ...extra }; };
test('keeps folders, NFC names and dates, skips settings, reports attachments', async () => {
  const files = [file('보관함/업무/회의록.md'.normalize('NFD'), 'a\r\nb'), file('보관함/.obsidian/x.md', 'x'), file('보관함/.trash/y.md', 'y'), file('보관함/사진.png', ''), file('보관함/v1.2 메모.md', 'z')];
  const r = await importFolder(files, []);
  assert.deepEqual(r.notes.map(n => [n.folder, n.title, n.content, n.updated]), [['업무', '회의록', 'a\nb', 123], ['', 'v1.2 메모', 'z', 123]]);
  assert.deepEqual([...r.folders], ['업무']); assert.equal(r.attachments, 1);
  assert.deepEqual([(await importFolder(files, r.notes)).notes.length, (await importFolder(files, r.notes)).duplicates], [0, 2]);
});
test('one bad file does not stop the import', async () => {
  const r = await importFolder([file('v/bad.md', '', { arrayBuffer: async () => Uint8Array.from([0xff, 0xff]).buffer }), file('v/ok.md', 'ok')], []);
  assert.equal(r.notes.length, 1); assert.match(r.failed[0], /^bad\.md: /);
});
test('imports 3,000 files', async () => assert.equal((await importFolder(Array.from({ length: 3000 }, (_, i) => file(`v/f${i % 30}/노트 ${i}.md`, '본문 ' + i)), [])).notes.length, 3000));
