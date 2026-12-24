import test from 'node:test';
import assert from 'node:assert/strict';
import { decodeText } from '../text.js';
test('imports UTF-8, UTF-16 and older Korean encodings without damage', () => {
  assert.equal(decodeText(Buffer.from('\ufeff한글')), '한글');
  assert.equal(decodeText(Buffer.from('\ufeff한글', 'utf16le')), '한글');
  assert.equal(decodeText(Uint8Array.from([0xc7, 0xd1, 0xb1, 0xdb])), '한글');
  assert.throws(() => decodeText(Uint8Array.from([0xff, 0xff, 0x00])), /인코딩/);
});
