import test from 'node:test';
import assert from 'node:assert/strict';
import { validateVault, localDay } from '../core.js';
test('rejects invalid backup before importing', () => {
  assert.throws(() => validateVault({ notes: [{}], folders: [] })); assert.throws(() => validateVault({ notes: [], folders: [5] }));
  assert.deepEqual(validateVault({ notes: [], folders: [] }), { notes: [], folders: [] });
});
test('daily note uses local calendar', () => assert.equal(localDay(new Date(2026, 8, 19, 0, 1)), '2026-09-19'));
