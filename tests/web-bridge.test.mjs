import test from 'node:test';
import assert from 'node:assert/strict';
import { NoteStore } from '../store.js';
import { webBridge } from '../web-bridge.js';

/** Two tabs over one storage; the browser tells the other tab about each change. */
function browser(initial = {}) {
  const data = new Map(Object.entries(initial)), tabs = [];
  const tab = () => { const own = { listeners: [], addEventListener(_name, callback) { this.listeners.push(callback); } }; tabs.push(own); return { target: own, storage: { getItem: key => data.get(key) ?? null, setItem(key, value) { data.set(key, value); for (const other of tabs) if (other !== own) other.listeners.forEach(callback => callback({ key })); } } }; };
  return { data, open: async welcome => { const { target, storage } = tab(), store = new NoteStore(webBridge(storage, target, welcome)); await store.load(); return store; } };
}
let ids = 0;
const note = (title, content, extra = {}) => ({ id: 'n' + ++ids, title, content, folder: '', tags: [], star: false, created: 1, updated: 2, deleted: false, ...extra });

test('이전 브라우저 저장 형식을 한 번 옮기고 원본은 남긴다', async () => {
  const legacy = JSON.stringify({ folders: ['빈 폴더'], notes: [note('가', '본문', { folder: '업무', star: true }), note('나', '삭제됨', { deleted: true })] });
  const { data, open } = browser({ 'folio-vault-v1': legacy }), store = await open();
  assert.equal(store.byPath('업무/가.md').content, '본문'); assert.ok(store.byPath('업무/가.md').star);
  assert.equal(store.notes.filter(item => item.deleted).length, 1); assert.ok(store.folders.includes('빈 폴더'));
  store.edit(store.byPath('업무/가.md'), '고침'); await store.flush();
  assert.equal((await open()).byPath('업무/가.md').content, '고침'); assert.equal(data.get('folio-vault-v1'), legacy);
});

test('두 탭에서 고친 내용이 모두 남고, 이동·휴지통·복원이 동작한다', async () => {
  const { open } = browser(), a = await open(() => ({ folders: [], notes: [note('글', '하나\n둘\n셋')] })), b = await open();
  a.edit(a.byPath('글.md'), '하나 A\n둘\n셋'); b.edit(b.byPath('글.md'), '하나\n둘\n셋 B');
  await a.flush(); await b.flush(); await a.queue;
  for (const store of [a, b]) assert.equal(store.byPath('글.md').content, '하나 A\n둘\n셋 B');
  const made = await a.create('', '새 글', '내용');
  await a.move(made, { title: '바꾼 글', folder: '폴더' });
  await assert.rejects(a.move(made, { title: '글', folder: '' }), /이미 있습니다/);
  await a.trash(made); await a.restore(a.notes.find(item => item.deleted));
  assert.equal(a.byPath('폴더/바꾼 글.md').content, '내용'); a.stopTimers(); b.stopTimers();
});

test('저장 공간이 모자라면 기록 없이 본문을 저장한다', async () => {
  const { data, open } = browser(), store = await open(() => ({ folders: [], notes: [note('글', '처음')] })), size = data.get('folio-files-v1').length, notices = []; store.on.notice = text => notices.push(text);
  const set = data.set.bind(data); data.set = (key, value) => { if (value.length > size + 60) throw new Error('QuotaExceededError'); return set(key, value); };
  const item = store.byPath('글.md'); store.edit(item, '처음 더 씀', { runs: [[2, 'u'], [4, 'm']], origins: {} }); await store.flush(); assert.equal(JSON.parse(data.get('folio-files-v1')).files['글.md'].text, '처음 더 씀'); assert.equal(notices.length, 1); store.stopTimers(); clearTimeout(store.recordTimer);
});
