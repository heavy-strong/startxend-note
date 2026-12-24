// Folio and a second program editing the same folder. Every word typed on either side must survive.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { merge3 } from '../shared/merge.js';
import { allText, openStore, sleep, tempFolder, until } from './helpers.mjs';

/**
 * Behaves like Obsidian 1.16 in docs/obsidian-coexistence.md: saves 2 s after the first
 * unsaved key without looking at the file, writes in place, merges when it notices a change.
 * Times are divided by `speed`.
 */
class OtherApp {
  constructor(file, { delay = 2000, notice = 40 } = {}) { this.file = file; this.delay = delay; this.text = this.saved = fs.readFileSync(file, 'utf8'); this.dirty = false; this.poll = setInterval(() => this.look(), notice); }
  look() { let disk; try { disk = fs.readFileSync(this.file, 'utf8'); } catch { return; } if (disk === this.saved || !disk) return; const base = this.saved; this.saved = disk; this.text = this.dirty ? merge3(base, this.text, disk).text : disk; }
  type(change) { this.text = change(this.text); this.dirty = true; this.timer ??= setTimeout(() => this.save(), this.delay); }
  save() { clearTimeout(this.timer); this.timer = null; if (!this.dirty) return; this.dirty = false; fs.writeFileSync(this.file, this.text); this.saved = this.text; }
  close() { this.save(); clearInterval(this.poll); }
}
const start = Array.from({ length: 40 }, (_, i) => `줄 ${i}`).join('\n');
const addTo = (line, word) => text => text.split('\n').map(item => item === `줄 ${line}` || item.startsWith(`줄 ${line} `) ? `${item} ${word}` : item).join('\n');
const lost = (root, words) => { const text = allText(root); return words.filter(word => !text.includes(word)); };

test('taking turns on one note loses nothing and makes no copies', { timeout: 60_000 }, async t => {
  const root = tempFolder(t), file = path.join(root, '함께.md'); fs.writeFileSync(file, start); const { store, note, notices } = await openStore(t, root), other = new OtherApp(file, { delay: 60 }); t.after(() => other.close());
  const words = [];
  for (let i = 0; i < 40; i++) {
    const word = `단어${i}끝`; words.push(word);
    if (i % 2) { store.edit(note('함께'), addTo(5, word)(note('함께').content)); await store.flush(); assert.ok(await until(() => other.text.includes(word))); }
    else { other.type(addTo(5, word)); assert.ok(await until(() => note('함께').content.includes(word))); }
  }
  assert.deepEqual(lost(root, words), []); assert.deepEqual(notices, []); assert.equal(store.notes.length, 1);
});
test('typing at the same time on different lines loses nothing', { timeout: 60_000 }, async t => {
  const results = await Promise.all(Array.from({ length: 6 }, async (_, k) => {
    const root = tempFolder(t), file = path.join(root, '함께.md'); fs.writeFileSync(file, start); const { store, note, notices } = await openStore(t, root), other = new OtherApp(file, { delay: 90 + k * 7, notice: 35 });
    const words = [];
    for (let i = 0; i < 60; i++) { const a = `앱${i}끝`, b = `옵${i}끝`; words.push(a, b); store.edit(note('함께'), addTo(3, a)(note('함께').content)); other.type(addTo(33, b)); if (i % 3 === 0) void store.flush(); await sleep(15 + (i * 13) % 40); }
    await store.flush(); await sleep(300); other.save(); await sleep(2200); await store.flush(); await sleep(200); other.close(); // 2,200: late writes are looked at after 1.5 s
    await store.flush(); return { lost: lost(root, words), words: words.length, notices: notices.length, same: fs.readFileSync(file, 'utf8') === note('함께').content };
  }));
  t.diagnostic(`${results.reduce((n, r) => n + r.words, 0)} words typed, ${results.reduce((n, r) => n + r.lost.length, 0)} lost`);
  for (const result of results) { assert.deepEqual(result.lost, []); assert.ok(result.same); }
});
test('the same line changed on both sides keeps both and says so', async t => {
  const root = tempFolder(t), file = path.join(root, '함께.md'); fs.writeFileSync(file, start); const { store, note, notices } = await openStore(t, root);
  store.edit(note('함께'), start.replace('줄 5', '내가 바꾼 줄')); fs.writeFileSync(file, start.replace('줄 5', '밖에서 바꾼 줄').replace('줄 20', '밖에서 바꾼 다른 줄'));
  await store.flush(); const text = allText(root); for (const part of ['내가 바꾼 줄', '밖에서 바꾼 줄', '밖에서 바꾼 다른 줄']) assert.ok(text.includes(part));
  assert.match(fs.readFileSync(file, 'utf8'), /내가 바꾼 줄[^]*밖에서 바꾼 다른 줄/); assert.equal(store.notes.length, 2); assert.match(notices[0], /충돌/);
});
test('a save that overwrites ours without looking is noticed and merged', async t => {
  const root = tempFolder(t), file = path.join(root, '함께.md'); fs.writeFileSync(file, start); const { store, note, notices } = await openStore(t, root);
  store.edit(note('함께'), addTo(5, '내글')(start)); await store.flush(); fs.writeFileSync(file, addTo(30, '남글')(start)); // based on the text before our save
  assert.ok(await until(() => note('함께').content.includes('남글'))); await store.flush(); const text = fs.readFileSync(file, 'utf8'); assert.ok(text.includes('내글') && text.includes('남글')); assert.deepEqual(notices, []);
});
test('text written into the file we just replaced is recovered', async t => {
  const root = tempFolder(t), file = path.join(root, '함께.md'); fs.writeFileSync(file, start); const { store, note } = await openStore(t, root);
  const fd = fs.openSync(file, 'r+'); store.edit(note('함께'), addTo(5, '내글')(start)); await store.flush(); const bytes = Buffer.from(addTo(30, '늦은글')(start)); fs.writeSync(fd, bytes, 0, bytes.length, 0); fs.closeSync(fd);
  assert.ok(await until(() => note('함께').content.includes('늦은글'))); await store.flush(); const text = fs.readFileSync(file, 'utf8'); assert.ok(text.includes('내글') && text.includes('늦은글'));
});
test('a note being typed in elsewhere cannot be renamed, moved or deleted here', async t => {
  const root = tempFolder(t), file = path.join(root, '함께.md'); fs.writeFileSync(file, start); const { store, note } = await openStore(t, root); assert.equal(store.busyFor(note('함께')), 0);
  fs.writeFileSync(file, start + '\n밖'); assert.ok(await until(() => store.busyFor(note('함께')) > 0));
  for (const act of [() => store.move(note('함께'), { title: '새' }), () => store.move(note('함께'), { folder: 'x' }), () => store.trash(note('함께'))]) await assert.rejects(act(), /다른 앱에서 편집 중/);
  store.now = () => Date.now() + 7000; await store.move(note('함께'), { title: '새' }); assert.ok(note('새'));
});
