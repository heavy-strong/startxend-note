import test from 'node:test';
import assert from 'node:assert/strict';
import { decodeFile, encodeText } from '../shared/filetext.js';
const cases = ['', '\n', '글', '글\n', '\ufeff글\r\n둘\r\n', 'a\r\nb\nc\rd', '\r\n\r\n', '---\r\na: b\r\n---\r\n본문', '끝 공백  \n\t탭\u2028\u0000'];
test('unchanged text returns the exact bytes', () => { for (const raw of cases) { const file = decodeFile(Buffer.from(raw)); assert.equal(encodeText(file.raw, file.text), raw, JSON.stringify(raw)); } });
test('an edit changes only its own line', () => {
  assert.equal(encodeText('\ufeffa\r\nb\nc\rd', 'a\nB\nc\nd'), '\ufeffa\r\nB\nc\rd'); assert.equal(encodeText('a\r\nb\r\n', 'a\nx\nb\n'), 'a\r\nx\r\nb\r\n');
  assert.equal(encodeText('a\r\nb', 'a\nb\nc'), 'a\r\nb\r\nc'); assert.equal(encodeText('a\r\nb', 'a'), 'a');
});
test('files that are not UTF-8 are refused', () => assert.equal(decodeFile(Uint8Array.from([0xc7, 0xd1])), null));
test('a line that only gets other text keeps its line end, also in a file with mixed ones', () => {
  assert.equal(encodeText('a\r\nb\nc\nd\n', 'A\nb\nC\nd\n'), 'A\r\nb\nC\nd\n'); assert.equal(encodeText('[[옛]]\r\nb\n[[옛]]\rc\n', '[[새 이름]]\nb\n[[새 이름]]\nc\n'), '[[새 이름]]\r\nb\n[[새 이름]]\rc\n');
});
