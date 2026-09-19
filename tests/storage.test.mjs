import test from 'node:test';
import assert from 'node:assert/strict';

const sample = title => ({ notes: [{ id: 'one', title, content: '', folder: '', tags: [], created: 1, updated: 2 }], folders: [] });
async function setup(options = {}) {
  const values = new Map(); const writes = []; let close;
  let revision = null; let saved = null; let closed = false; let cancelled = false;
  globalThis.localStorage = {
    getItem: key => values.get(key) ?? null,
    setItem: (key, value) => { if (options.quota) throw Error('quota'); values.set(key, value); },
    removeItem: key => values.delete(key),
  };
  globalThis.CustomEvent ??= class CustomEvent { constructor(type, options) { this.type = type; this.detail = options.detail; } };
  globalThis.window = {
    dispatchEvent() {},
    folioDesktop: {
      loadVault: async () => ({ vault: saved, revision, path: '/test/folio-vault.json' }),
      saveVault: async (vault, expected) => {
        if (options.gate) await options.gate;
        if (options.fail) throw Error('disk failure');
        assert.equal(expected, revision);
        writes.push(vault); saved = vault; revision = String(writes.length);
        return { revision };
      },
      onCloseRequested: callback => { close = callback; },
      readyToClose: () => { closed = true; },
      cancelClose: () => { cancelled = true; },
    },
  };
  const adapter = await import(`../storage.js?test=${crypto.randomUUID()}`);
  return { adapter, writes, values, close: () => close(), get closed() { return closed; }, get cancelled() { return cancelled; } };
}
test('desktop saves are serialized with the newest revision and recovery is cleared', async () => {
  const state = await setup(); await state.adapter.loadVault();
  await Promise.all([state.adapter.saveVault(sample('first')), state.adapter.saveVault(sample('second'))]);
  assert.deepEqual(state.writes.map(v => v.notes[0].title), ['first', 'second']);
  assert.equal(state.values.size, 0);
});
test('close acknowledgement waits for pending file writes', async () => {
  let release; const gate = new Promise(resolve => { release = resolve; });
  const state = await setup({ gate }); await state.adapter.loadVault();
  const save = state.adapter.saveVault(sample('pending')); const close = state.close();
  await Promise.resolve(); assert.equal(state.closed, false);
  release(); await save; await close;
  assert.equal(state.closed, true);
});
test('failed save preserves recovery, rejects later writes and prevents closing', async () => {
  const state = await setup({ fail: true }); await state.adapter.loadVault();
  await assert.rejects(state.adapter.saveVault(sample('recover me')), /disk failure/);
  assert.throws(() => state.adapter.saveVault(sample('later')), /disk failure/);
  assert.equal(JSON.parse(state.adapter.recoveryJSON()).notes[0].title, 'recover me');
  await state.close(); assert.equal(state.closed, false); assert.equal(state.cancelled, true);
});
test('recovery storage quota failure also prevents unsafe close', async () => {
  const state = await setup({ quota: true }); await state.adapter.loadVault();
  assert.throws(() => state.adapter.saveVault(sample('unsaved')), /quota/);
  await state.close(); assert.equal(state.closed, false); assert.equal(state.cancelled, true);
});
