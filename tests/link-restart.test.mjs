// An app that is stopped during a rename, what other programs do meanwhile, and the next start (docs/graph.md).
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { buildIndex } from '../notes.js';
import { leadsTo, linksOf } from '../links.js';
import { files, openStore, sleep, tempFolder, until } from './helpers.mjs';

let clock = 1.7e9;
/** Each file has a time of its own, also on a disk that gives one time to all files of some milliseconds. */
const put = (root, name, text) => { const file = path.join(root, name); fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, text); fs.utimesSync(file, ++clock, clock); };
const get = (root, name) => fs.readFileSync(path.join(root, name), 'utf8');
const mv = (root, from, to) => { fs.mkdirSync(path.dirname(path.join(root, to)), { recursive: true }); fs.renameSync(path.join(root, from), path.join(root, to)); };
const listed = root => fs.existsSync(path.join(root, '.folio/links.json'));
const folder = (t, texts) => { const root = tempFolder(t); for (const [name, text] of Object.entries(texts)) put(root, name, text); return root; };
/** What the page keeps outside the files. */
const drafts = () => { let kept = []; return { read: () => structuredClone(kept), write: (_root, entries) => { kept = structuredClone(entries); }, clear: () => { kept = []; } }; };
/** Renames and moves, `[title, place]` each, while only the first `saves` texts reach the disk; then the app is gone. */
async function stop(t, root, steps, { journal, saves = 0, typed = null } = {}) {
  const app = await openStore(t, root, { journal }), { save } = app.bridge; let count = 0, last = Promise.resolve();
  app.bridge.save = (...args) => ++count > saves ? new Promise(() => {}) : save(...args); app.store.saveDirty = (real => options => { app.store.writeJournal(); return last = real.call(app.store, options); })(app.store.saveDirty);
  for (const [title, place] of steps) await app.store.moveNow(app.note(title), place); typed?.(app); void app.store.saveDirty().catch(() => {}); await until(() => count > saves || !app.store.hasUnsaved(), 2000);
  for (const name of ['save', 'saveRecord', 'saveGrowth', 'linked', 'move']) app.bridge[name] = () => new Promise(() => {}); app.store.stopTimers(); app.store.schedule = () => {}; app.store.writeJournal = app.store.settleJournal = () => {}; await app.vault.close(); return app;
}
async function start(t, root, journal) { const app = await openStore(t, root, { journal }); await app.store.flush(); assert.ok(!listed(root), 'no list stays'); return app; }
const told = app => app.notices.filter(text => text.includes('바꾸지 못했습니다'));

// Everything twice: with the drafts that the page keeps, and without.
for (const kept of [false, true]) {
  const name = text => `${text}${kept ? ', with drafts' : ''}`, one = { 'A.md': '목표', 'n.md': '[[A]] 글\n' }, twice = [['A', { title: 'B' }], ['B', { title: 'C' }]];
  test(name('a note that got its old name back keeps its right links'), async t => {
    const root = folder(t, one), journal = kept ? drafts() : null; await stop(t, root, twice, { journal }); assert.ok(listed(root)); mv(root, 'C.md', 'A.md');
    const app = await start(t, root, journal); assert.equal(get(root, 'n.md'), '[[A]] 글\n'); assert.deepEqual(told(app), []); assert.deepEqual(files(root).sort(), ['A.md', 'n.md']);
  });
  test(name('the old name back, and another note under the last one'), async t => {
    const root = folder(t, one), journal = kept ? drafts() : null; await stop(t, root, twice, { journal }); mv(root, 'C.md', 'A.md'); await sleep(5); put(root, 'C.md', '남'); await start(t, root, journal); assert.equal(get(root, 'n.md'), '[[A]] 글\n');
  });
  test(name('another name, and an unrelated note under a name in between'), async t => {
    const root = folder(t, one), journal = kept ? drafts() : null; await stop(t, root, twice, { journal }); mv(root, 'C.md', 'D.md'); put(root, 'B.md', '남');
    const app = await start(t, root, journal); assert.equal(get(root, 'n.md'), '[[A]] 글\n'); assert.equal(told(app).length, 1); assert.match(told(app)[0], /링크 1개.*“n”/); assert.deepEqual(files(root).sort(), ['B.md', 'D.md', 'n.md']);
  });
  test(name('links that were typed over stay with the text that was typed'), async t => {
    const root = folder(t, { 'A.md': '', 'n.md': '[[A]] 글\n\n둘째\n' }), journal = kept ? drafts() : null; await stop(t, root, twice, { journal, typed: ({ store, note }) => store.edit(note('n'), '[[C]] 글\n\n둘째 친 글\n') }); mv(root, 'C.md', 'A.md');
    await start(t, root, journal); assert.equal(get(root, 'n.md'), kept ? '[[A]] 글\n\n둘째 친 글\n' : '[[A]] 글\n\n둘째\n');
  });
  test(name('a list that stays because one note cannot be written harms no other note'), async t => {
    const root = folder(t, { ...one, 'z.md': '[[A]] 잠김\n' }), journal = kept ? drafts() : null, app = await openStore(t, root, { journal }), { save } = app.bridge; app.bridge.save = async (...args) => { if (args[0] === 'z.md') throw new Error('EPERM'); return save(...args); };
    for (const title of ['B', 'C']) { await app.store.move(app.note(title === 'B' ? 'A' : 'B'), { title }); await app.store.flush().catch(() => {}); }
    assert.equal(get(root, 'n.md'), '[[C]] 글\n'); assert.deepEqual(JSON.parse(get(root, '.folio/links.json')).map(item => item.path), ['z.md']); app.store.stopTimers(); app.store.schedule = () => {}; await app.vault.close();
    mv(root, 'C.md', 'A.md'); put(root, 'n.md', '[[A]] 글\n'); await start(t, root, journal); assert.equal(get(root, 'n.md'), '[[A]] 글\n'); assert.equal(get(root, 'z.md'), '[[A]] 잠김\n');
  });
  test(name('a note whose file name is NFD follows into another folder'), async t => {
    const root = folder(t, { ['a/한글.md'.normalize('NFD')]: '[x](../x.md)', 'x.md': '', 'b/y.md': '', 'n.md': '[[a/한글]]\n', ['c/묶음.md'.normalize('NFD')]: '[[a/한글]]\n' }), journal = kept ? drafts() : null; await stop(t, root, [['한글', { folder: 'b/c' }]], { journal });
    const app = await start(t, root, journal); assert.equal(get(root, 'n.md'), '[[b/c/한글]]\n'); assert.equal(get(root, 'c/묶음.md'.normalize('NFD')), '[[b/c/한글]]\n'); assert.equal(get(root, 'b/c/한글.md'.normalize('NFD')), '[x](../../x.md)'); assert.deepEqual(told(app), []);
  });
  test(name('what could not be finished is told once, with the notes'), async t => {
    const root = folder(t, { 'A.md': '', 'n.md': '[[A]] [[A|a]] 글\n', '둘.md': '[m](A.md) 둘\n', '셋.md': '[[A]]\n', '넷.md': '[[A]]\n' }), journal = kept ? drafts() : null; await stop(t, root, [['A', { title: 'B' }]], { journal });
    put(root, 'n.md', '[[A]] [[A|a]] 글 더\n'); mv(root, '둘.md', '새 둘.md'); fs.rmSync(path.join(root, '셋.md')); const app = await start(t, root, journal);
    // With a draft the change can be merged into the new text; the draft of a note that is gone does not bring it back.
    assert.equal(get(root, 'n.md'), kept ? '[[B]] [[B|a]] 글 더\n' : '[[A]] [[A|a]] 글 더\n'); assert.equal(get(root, '새 둘.md'), '[m](A.md) 둘\n'); assert.equal(get(root, '넷.md'), '[[B]]\n'); assert.deepEqual(files(root).sort(), ['B.md', 'n.md', '넷.md', '새 둘.md'].sort());
    assert.equal(told(app).length, 1); assert.match(told(app)[0], kept ? /링크 2개/ : /링크 4개/); for (const title of kept ? ['새 둘', '셋'] : ['n', '새 둘', '셋']) assert.ok(told(app)[0].includes(`“${title}”`), title);
    assert.deepEqual(told(await start(t, root, journal)), []);
  });
}
test('without a list, as in the browser, the drafts tell which links are left', async t => {
  const root = folder(t, { 'A.md': '', 'n.md': '[[A]] 글\n', '둘.md': '[[A]]\n' }), journal = drafts(); await stop(t, root, [['A', { title: 'B' }]], { journal }); fs.rmSync(path.join(root, '.folio/links.json')); put(root, 'n.md', '[[A]] 다른 글\n'); mv(root, '둘.md', '셋.md');
  const app = await start(t, root, journal); assert.equal(get(root, 'n.md'), '[[B]] 다른 글\n'); assert.equal(get(root, '셋.md'), '[[A]]\n'); assert.deepEqual(files(root).length, 3); assert.match(told(app)[0], /링크 1개.*“셋”/);
});
test('two notes that changed names are finished and nothing is told', async t => {
  const root = folder(t, { 'A.md': '가', 'B.md': '나', 'n.md': '[[A]] [[B]]\n' }); await stop(t, root, [['A', { title: 'T' }], ['B', { title: 'A' }], ['T', { title: 'B' }]]); const app = await start(t, root); assert.equal(get(root, 'n.md'), '[[B]] [[A]]\n'); assert.deepEqual(told(app), []);
});
test('links to files are left and told: whether they are still right is not known at the start', async t => {
  const root = folder(t, { 'a/글.md': '![](그림.png) [[둘]]', 'a/그림.png': 'a', 'b/그림.png': 'b', 'a/둘.md': '' }); await stop(t, root, [['글', { folder: 'b' }]]); const app = await start(t, root); assert.equal(get(root, 'b/글.md'), '![](그림.png) [[둘]]'); assert.match(told(app)[0], /링크 1개.*“글”/);
});
/** A start in which these calls are refused, as in a folder without the right to write; then the app is gone again. */
async function refused(t, root, journal, refuse) { const app = await openStore(t, root, { journal, refuse }); app.store.stopTimers(); app.store.schedule = () => {}; app.store.writeJournal = app.store.settleJournal = () => {}; await app.vault.close(); return app; }
for (const call of ['create', 'save']) test(`typed text stays whole when a start cannot write it: ${call}`, async t => {
  const root = folder(t, { 'A.md': '', 's/n.md': '[[A]] 끝\n' }), journal = drafts(); await stop(t, root, [['A', { title: '회의록 2026' }]], { journal, typed: ({ store, note }) => store.edit(note('n'), '[[회의록 2026]] 오늘 결정한 내용 끝\n') });
  mv(root, '회의록 2026.md', 'A.md'); if (call === 'create') mv(root, 's/n.md', 'm.md'); for (let i = 0; i < 2; i++) await refused(t, root, journal, name => name === call); await start(t, root, journal); assert.equal(get(root, 's/n.md'), '[[A]] 오늘 결정한 내용 끝\n');
});
test('positions that do not fit the text of a draft take nothing out of it', async t => {
  for (const [from, to, insert] of [[2, 10, '회의록 2026'], [2, 10, undefined], [4, 2, ''], [-3, 4, 'x'], [2, 500, '회의록 2026'], [2, 3, 'B']]) {
    const root = folder(t, { 'B.md': '', 'n.md': '[[A]] 끝\n' }), journal = drafts(), text = '[[A]] 오늘 결정한 내용 끝\n'; journal.write('', [{ path: 'n.md', base: '[[A]] 끝\n', text, links: [{ from, to, insert, was: 'A', goal: { path: 'B.md', created: 1 } }], at: Date.now() }]); await start(t, root, journal); assert.equal(get(root, 'n.md'), text);
  }
});
test('a note that could not be read for a while has no old positions', async t => {
  const root = folder(t, { 'A.md': '', 'n.md': '[[A]] 처음\n' }), journal = drafts(), app = await openStore(t, root, { journal, refuse: (name, args) => name === 'save' && args[0] === 'n.md' }), { store, note } = app; await store.move(note('A'), { title: '긴 새 이름입니다' }); await sleep(30);
  fs.writeFileSync(path.join(root, 'n.md'), Buffer.from([0xff, 0xfe, 0xfd, 0x41])); await until(() => note('n').readonly); const text = '처음부터 다시 쓴 글입니다 아주 길게\n'; fs.writeFileSync(path.join(root, 'n.md'), text); await until(() => note('n').content === text);
  assert.deepEqual(store.record(note('n')).links, []); store.edit(note('n'), text + '친 글\n'); store.writeJournal(); store.stopTimers(); store.schedule = () => {}; store.writeJournal = store.settleJournal = () => {}; await app.vault.close(); await start(t, root, journal); assert.equal(get(root, 'n.md'), text + '친 글\n');
});
for (const all of [true, false]) test(`notes made at the same moment cannot be told apart: ${all ? 'all notes' : 'only some'}`, async t => {
  for (const kept of [false, true]) {
    const root = folder(t, { 'A.md': '목표', 'X.md': '남의 글', 'Y.md': '다른 글', 'n.md': '[[A]] 글\n' }), journal = kept ? drafts() : null; for (const name of ['A.md', 'X.md', 'Y.md', ...all ? ['n.md'] : []]) fs.utimesSync(path.join(root, name), 1.6e9, 1.6e9);
    await stop(t, root, [['A', { title: 'B' }]], { journal }); fs.rmSync(path.join(root, 'B.md')); mv(root, 'X.md', 'B.md'); const app = await start(t, root, journal); assert.equal(get(root, 'n.md'), '[[A]] 글\n'); assert.match(told(app)[0] ?? '', /링크 1개.*“n”/);
  }
});
test('a link that is left because its line was changed by others is told, too', async t => {
  const root = folder(t, { 'A.md': '', 'n.md': '[[A]] 끝\n' }), journal = drafts(); await stop(t, root, [['A', { title: 'B' }]], { journal, typed: ({ store, note }) => store.edit(note('n'), '[[B]] 친 글 끝\n') }); put(root, 'n.md', '[[A]] 밖에서 끝\n'); fs.utimesSync(path.join(root, 'n.md'), new Date(), new Date(Date.now() + 5000));
  const app = await start(t, root, journal); assert.equal(get(root, 'n.md'), '[[A]] 밖에서 끝\n'); assert.match(told(app)[0] ?? '', /링크 1개.*“n”/); assert.equal(files(root).length, 3);
});
test('a list with a wrong shape is dropped and the folder opens', async t => {
  const item = { path: 'n.md', print: 'x', changes: [{ from: 2, to: 3, insert: 'B', was: 'A', goal: { path: 'B.md', created: 1 } }] }, change = extra => [{ ...item, changes: [{ ...item.changes[0], ...extra }] }];
  for (const list of ['{', '5', 'null', '[null]', '{"links":5}', '[[]]', ...[[{ from: 'A.md', to: 'B.md', links: [null] }], [{ ...item, path: 7 }], [{ ...item, changes: null }], [{ ...item, changes: [null] }], change({ insert: undefined }), change({ goal: null }), change({ goal: { path: 5 } }), change({ from: 99, to: 120 }), change({ from: -1 }), change({ was: undefined }), [item, null]].map(value => JSON.stringify(value))]) {
    const root = folder(t, { 'B.md': '', 'n.md': '[[A]] 글\n', '.folio/links.json': list }); await start(t, root); assert.equal(get(root, 'n.md'), '[[A]] 글\n', list);
  }
});
test('a folder that cannot be read is told when a note with links to files moves', { skip: process.getuid?.() === 0 }, async t => {
  const root = folder(t, { 'a/글.md': '[x](자료.csv) [y](닫힘/비밀.csv)', 'a/자료.csv': '', 'a/닫힘/비밀.csv': '', 'b/둘.md': '' }), { store, note } = await openStore(t, root); fs.chmodSync(path.join(root, 'a/닫힘'), 0);
  try { const result = await store.move(note('글'), { folder: 'b' }); assert.equal(result.unread, 'some'); await store.flush(); assert.equal(get(root, 'b/글.md'), '[x](../a/자료.csv) [y](닫힘/비밀.csv)'); } finally { fs.chmodSync(path.join(root, 'a/닫힘'), 0o755); }
});

/**
 * Renames and moves at random, a stop at a random moment, changes as another program would make them, and a start.
 * Each note has a word of its own by which it is known, whatever its name. A link is right when it leads to the note it led to before.
 * With `typed`, text was typed before the stop, and some starts in between may not write. The draft of a note that got another name
 * meanwhile becomes a note of its own; what the renamed one still has is not told.
 */
async function round(t, seed, typed) {
  let state = seed * 7919 + 1; const random = n => { state = Math.imul(state ^ state >>> 15, 2246822519) + 0x9e3779b9 | 0; return ((state ^ state >>> 13) >>> 0) % n; }, pick = list => list[random(list.length)];
  const root = tempFolder(t), journal = typed || random(2) ? drafts() : null, titles = ['A', 'B', 'C', '회의', '메모', '한글'], places = ['', 'a', 'b', 'b/c'], join = (at, title) => (at && at + '/') + title + '.md';
  const known = new Map(); for (let i = 0; i < 5; i++) { const name = join(pick(places), pick(titles)); if (!known.has(name)) known.set(name, 't' + i); }
  const word = text => text.match(/#(\w+)#/)?.[1], read = () => { const notes = files(root).map(name => { const at = name.normalize('NFC'), slash = at.lastIndexOf('/'); return { path: at, folder: slash < 0 ? '' : at.slice(0, slash), title: at.slice(slash + 1, -3), tags: [], content: get(root, name) }; }); return { notes, index: buildIndex(notes) }; };
  const targets = [...known.keys()], address = (name, from) => { const plain = name.slice(0, -3); return random(3) ? `[[${random(2) ? plain : plain.split('/').at(-1)}]]` : `[글](${path.posix.relative(from, name)})`; };
  // Where NFC and NFD are two names, as on Linux, two notes could get the same path as far as a link can say.
  put(root, '가', ''); const alike = fs.existsSync(path.join(root, '가'.normalize('NFD'))); fs.rmSync(path.join(root, '가'));
  for (const [name, id] of known) put(root, random(3) || !alike ? name : name.normalize('NFD'), `#${id}#\n${address(pick(targets), path.posix.dirname(name))}\n`);
  for (let i = 0; i < 5; i++) { const at = pick(places); put(root, join(at, '글' + i), `#n${i}#\n${address(pick(targets), at)} 가\n${address(pick(targets), at)} 나\n`); }
  /** By note and place in it: the note a link leads to. */
  const leads = by => { const { notes, index } = read(), all = new Map(); for (const note of notes) if (word(note.content)) linksOf(note).forEach((link, i) => all.set(`${word(note.content)}:${i}${by ? '@' + note.path : ''}`, { to: word(leadsTo(index, link, note).note?.content ?? ''), note: note.title })); return all; };
  const meant = leads(), steps = []; { const now = [...known.keys()].map(name => ({ name })); for (let i = 1 + random(3), one; i--;) { one = one && random(3) ? one : pick(now); steps.push([one, random(2) ? { title: pick(titles) } : { folder: pick(places) }]); } }
  const app = await openStore(t, root, { journal }), { save } = app.bridge, notes = new Map(app.store.notes.map(note => [note.path.normalize('NFC'), note])); let left = random(9), hung = false; app.bridge.save = (...args) => left-- > 0 ? save(...args) : (hung = true, new Promise(() => {}));
  const work = []; for (const [one, place] of steps) { work.push(app.store.move(notes.get(one.name), place).catch(() => {})); if (random(2)) await sleep(random(12)); }
  const words = []; if (typed) { await Promise.race([Promise.all(work), sleep(60)]); for (const note of app.store.notes) if (/^n/.test(word(note.content)) && random(3)) { words.push(`친글${words.length}끝`); app.store.edit(note, random(2) ? note.content.replace(' 가', ` ${words.at(-1)} 가`) : `${note.content}${words.at(-1)}\n`); } app.store.writeJournal(); }
  await Promise.race([Promise.all(work).then(() => app.store.flush()).catch(() => {}), until(() => hung, 3000)]);
  for (const name of ['save', 'saveRecord', 'saveGrowth', 'linked', 'move']) app.bridge[name] = () => new Promise(() => {}); app.store.stopTimers(); app.store.schedule = () => {}; app.store.writeJournal = app.store.settleJournal = () => {}; await app.vault.close();
  const stopped = leads(), log = [JSON.stringify(steps.map(([one, place]) => [one.name, place]))], added = [], removed = new Set();
  for (let i = random(4); i--;) {
    const now = files(root), aim = now.filter(name => /^t/.test(word(get(root, name)) ?? '')), from = now.filter(name => /^n/.test(word(get(root, name)) ?? '')), what = random(6); if (!aim.length || !from.length) break;
    if (what < 2) { const moved = aim.filter(name => !known.has(name.normalize('NFC'))), name = moved.length && random(3) ? pick(moved) : pick(aim), id = word(get(root, name)), old = [...known].find(([, other]) => other === id)[0], to = random(3) ? old : join(pick(places), pick(titles)); if (!now.some(other => other.normalize('NFC') === to)) { mv(root, name, to); log.push(`${name} > ${to}`); } }
    else if (what === 2) { const name = random(2) ? pick(targets) : join(pick(places), pick(titles)); if (!now.some(other => other.normalize('NFC') === name)) { await sleep(3); put(root, name, `#x${added.length}#\n`); added.push(`x${added.length}`); log.push('new ' + name); } }
    else if (what === 3) { const name = pick(from); fs.appendFileSync(path.join(root, name), `밖에서 ${i}\n`); added.push(`밖에서 ${i}`); log.push('text ' + name); }
    else if (what === 4) { const name = pick(from), to = join(path.posix.dirname(name) === '.' ? '' : path.posix.dirname(name), '새 ' + path.posix.basename(name, '.md')); mv(root, name, to); log.push(`${name} > ${to}`); }
    else { const name = pick(from); removed.add(word(get(root, name))); if (added.length) added.length = 0; fs.rmSync(path.join(root, name)); log.push('gone ' + name); }
  }
  const plain = text => text.replace(/\[\[.*?\]\]|\]\(.*?\)/g, ''), own = text => plain(text).replace(/친글\d+끝[ \n]/g, '');
  const texts = read().notes.map(note => ({ word: word(note.content), rest: own(note.content) })), before = leads(true), said = [], due = words.filter(one => journal.read('').some(({ text }) => text?.includes(one)) || read().notes.some(note => note.content.includes(one))); for (let i = typed ? random(3) : 0; i--;) { const calls = pick([['save'], ['create'], ['save', 'create']]), from = random(4); let count = 0; said.push(...told(await refused(t, root, journal, name => calls.includes(name) && ++count > from))); log.push('refused ' + calls); }
  const again = await start(t, root, journal), after = leads(true), message = [...said, ...told(again)].join(' '), report = `seed ${seed}: ${log.join(', ')} | ${message}`;
  let right = 0, open = 0; for (const [place, { to, note }] of after) { if (note.includes('(충돌 ')) continue; const key = place.split('@')[0], want = meant.get(key)?.to; if (!want) continue; if (before.get(place)?.to === want) { right++; assert.equal(to, want, `right before the start: ${key}, ${report}`); } else if (to !== want && stopped.get(key)?.to !== want && !(typed && note.startsWith('새 '))) { open++; assert.ok(message.includes(`“${note}”`) || message.includes(`“${meant.get(key).note}”`), `not told: ${key} in ${note}, ${report}`); } }
  const now = read().notes; for (const { word: id, rest } of texts) assert.ok(now.some(note => word(note.content) === id && own(note.content) === rest), `text of ${id}, ${report}`);
  for (const one of due) assert.ok(now.some(note => note.content.includes(one)), `${one} is gone, ${report}`); for (const note of now) assert.doesNotMatch(plain(note.content), /\[\[|\]\]|\]\(/, `${note.path} is damaged, ${report}`);
  if (!typed) assert.equal(now.length, texts.length, 'no copies: ' + report); return { right, open, finished: [...after].filter(([place, { to }]) => meant.get(place.split('@')[0])?.to === to && before.get(place)?.to !== to).length };
}
for (let part = 0; part < 6; part++) test(`renames, a stop, other programs and a start, at random (${part + 1}${part > 3 ? ', with typing and refused writes' : ''})`, { concurrency: true }, async t => {
  const sum = { right: 0, open: 0, finished: 0 }, count = Number(process.env.ROUNDS ?? 40); for (let i = 0; i < count; i++) for (const [key, value] of Object.entries(await round(t, part * 100_000 + i, part > 3))) sum[key] += value;
  t.diagnostic(JSON.stringify(sum)); assert.ok(sum.right > count && sum.finished > 2, JSON.stringify(sum));
});
