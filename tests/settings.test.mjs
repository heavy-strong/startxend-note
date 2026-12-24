import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { checkVaultFolder, Settings } from '../desktop/settings.mjs';

const temp = t => { const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'folio-settings-'))); t.after(() => fs.rmSync(dir, { recursive: true, force: true })); return dir; };

test('열었던 폴더를 최근 순으로 기억하고, 깨진 설정 파일은 비어 있는 것으로 본다', t => {
  const file = path.join(temp(t), 'settings.json');
  for (const root of ['/가', '/나', '/가']) new Settings(file).use(root);
  assert.deepEqual([new Settings(file).vault, new Settings(file).recent], ['/가', ['/가', '/나']]);
  fs.writeFileSync(file, '{');
  assert.deepEqual([new Settings(file).vault, new Settings(file).recent], [null, []]);
});

test('홈 전체, 숨김 폴더, 앱 데이터 폴더는 보관함으로 열지 않는다', t => {
  const home = temp(t), appData = path.join(home, 'Library', 'Folio'), notes = path.join(home, 'Documents', '노트');
  for (const dir of [appData, notes, path.join(home, '.config')]) fs.mkdirSync(dir, { recursive: true });
  fs.symlinkSync(home, path.join(home, 'Documents', '홈 링크'));
  const check = root => checkVaultFolder(root, { home, appData });
  assert.equal(check(notes), notes);
  for (const root of ['/', path.dirname(home), home, appData, path.join(home, '.config'), path.join(home, 'Documents', '홈 링크')]) assert.throws(() => check(root), /열 수 없습니다/, root);
});
