import { validateVault } from './core.js';

const KEY = 'folio-vault-v1';
const RECOVERY = 'folio-desktop-recovery-v1';
const bridge = window.folioDesktop;
let revision = null;
let lastSaved = null;
let chain = Promise.resolve();
let failure = null;
export const desktop = Boolean(bridge);
export let vaultPath = '';

export async function loadVault() {
  if (desktop) {
    await chain;
    const result = await bridge.loadVault();
    revision = result.revision;
    vaultPath = result.path;
    const recovery = localStorage.getItem(RECOVERY);
    if (recovery) {
      // Preserve an interrupted write instead of silently replacing disk data.
      const pending = JSON.parse(recovery);
      if (JSON.stringify(result.vault) !== pending.serialized) {
        throw new Error('미완료 저장 사본이 있습니다. 설정에서 복구 사본을 내려받은 뒤 앱을 다시 열어 주세요.');
      }
      localStorage.removeItem(RECOVERY);
    }
    failure = null;
    return result.vault === null ? null : validateVault(result.vault);
  }
  const raw = localStorage.getItem(KEY);
  lastSaved = raw;
  return raw ? validateVault(JSON.parse(raw)) : null;
}

export function saveVault(vault) {
  const serialized = JSON.stringify(vault);
  if (!desktop) {
    if (localStorage.getItem(KEY) !== lastSaved) throw new Error('다른 창에서 변경되었습니다. 현재 내용을 백업한 뒤 새로고침하세요.');
    localStorage.setItem(KEY, serialized);
    lastSaved = serialized;
    return Promise.resolve();
  }
  if (failure) throw failure;
  try { localStorage.setItem(RECOVERY, JSON.stringify({ serialized })); }
  catch (error) { failure = error; throw error; }
  const data = JSON.parse(serialized);
  const operation = chain.then(async () => {
    if (failure) throw failure;
    try {
      const result = await bridge.saveVault(data, revision);
      revision = result.revision;
      if (localStorage.getItem(RECOVERY) === JSON.stringify({ serialized })) localStorage.removeItem(RECOVERY);
    } catch (error) { failure = error; throw error; }
  });
  // A failed save stops later writes, but keep the queue itself awaitable.
  chain = operation.catch(() => {});
  return operation;
}

export async function flushVault() { await chain; if (failure) throw failure; }
export function recoveryJSON() { const data = localStorage.getItem(RECOVERY); return data ? JSON.parse(data).serialized : null; }
export function acknowledgeRecovery() { localStorage.removeItem(RECOVERY); }
export function showVault() { return bridge?.showVault(); }

const removeCloseListener = bridge?.onCloseRequested(async () => {
  try { await flushVault(); bridge.readyToClose(); }
  catch (error) { bridge.cancelClose(); window.dispatchEvent(new CustomEvent('folio:save-error', { detail: error.message })); }
});
if (import.meta.hot) import.meta.hot.dispose(() => removeCloseListener?.());
