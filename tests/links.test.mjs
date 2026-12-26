import assert from 'node:assert/strict';
import test from 'node:test';
import { buildGraph } from '../graph.js';
import { backlinks, isFile, leadsTo, linksOf, noteAddress, noteAt } from '../links.js';
import { buildIndex, info, renameLinks } from '../notes.js';

const note = (path, content = '') => { const at = path.lastIndexOf('/'); return { id: path, path: path + '.md', title: path.slice(at + 1), folder: at < 0 ? '' : path.slice(0, at), content, tags: [] }; };
const read = content => linksOf({ content }).map(link => link.address);
/** Where the links of a note at `from` lead: the path, or `?` and the name. */
const goes = (paths, content, from = '출발/글') => { const own = note(from, content), notes = [...paths.map(path => typeof path === 'string' ? note(path) : path), own], index = buildIndex(notes); return linksOf(own).map(link => { const hit = leadsTo(index, link, own); return hit.note ? hit.note.id + (hit.heading && '#' + hit.heading) : '?' + hit.title; }); };

test('every form of an address of a note', () => {
  const to = (address, from) => goes(['노트', '폴더/노트 둘', '폴더/한글'.normalize('NFD'), '괄호 (하나)', 'v1.2', 'C# 메모'], `[글](${address})`, from)[0]?.normalize('NFC');
  for (const [address, target] of Object.entries({ '../노트.md': '노트', '노트.md': '노트', '노트': '노트', '/노트.md': '노트', '../폴더/노트%20둘.md': '폴더/노트 둘', '<../폴더/노트 둘.md>': '폴더/노트 둘', '폴더/노트%20둘.md#제목%20하나': '폴더/노트 둘#제목 하나', '../폴더/%ED%95%9C%EA%B8%80.md': '폴더/한글', '../%EB%85%B8%ED%8A%B8.MD "설명"': '노트', ' ../노트.md ': '노트', "노트.md 'ㄱ'": '노트', '../괄호%20(하나).md': '괄호 (하나)', '../v1.2.md': 'v1.2', '../v1.2': 'v1.2', 'C%23%20메모.md': 'C# 메모', '../없음.md': '?없음', '없는%20곳/없음.md': '?없음', './노트.md': '?노트', '#제목': '출발/글#제목' })) { assert.equal(to(address), target, address); assert.equal(to(address.normalize('NFD'))?.normalize('NFC'), target, address + ' NFD'); }
  for (const address of ['https://a.b/노트.md', 'mailto:a@b.kr', 'obsidian://open?file=노트', 'file:///노트.md', '//a.b/노트.md', 'www.a.kr', 'javascript:x', '노트 둘.md', 'a%ZZ.md', '']) assert.equal(to(address), undefined, address);
  assert.equal(noteAddress('a%00b.md'), null); assert.deepEqual(noteAddress('a%2Fb.md#ㄱ#ㄴ'), { path: 'a/b.md', heading: 'ㄴ' });
});
test('links count in text of every kind', () => {
  for (const [text, found] of [['| a | b |\n| --- | --- |\n| [[가\\|이름]] | [글](나.md) |', ['가', '나.md']], ['- [[가]]\n  - [글](나.md)\n1. [[다]]\n\n   [[라]]', ['가', '나.md', '다', '라']], ['> [[가]]\n> [글](나.md)', ['가', '나.md']], ['## [[가]] [글](나.md)', ['가', '나.md']], ['**[[가]]** ==[[나]]== ~~[[다]]~~ <b>[[라]]</b>', ['가', '나', '다', '라']],
    ['---\n관련: "[[가]]"\n목록:\n  - "[글](나.md)"\n  - \'[[다|이름]]\'\n줄: ["[[라]]", "[[마]]"]\n아님: 글 [[바]]\n글: "[[사]] 글"\n# "[[아]]"\n---\n[[자]]', ['가', '나.md', '다', '라', '마', '자']], ['[![그림](a.png)](나.md)', ['a.png', '나.md']], ['[대괄호 [안] 글](나.md) [](다.md) ![](라.md) [글]\n(마.md) [여러\n줄](바.md)', ['나.md', '다.md', '라.md', '바.md']], ['a\n    [[가]]', ['가']], ['$5 [[가]] $6 \\$[[나]]\\$', ['가', '나']], ['%% [[가]] %%', ['가']], ['[글]([[가]])', ['가']], ['[[[가]]]', ['가']]]) assert.deepEqual(read(text), found, text);
});
test('no links in code, formulas, comments and HTML', () => {
  for (const text of ['`[[가]] [글](나.md)`', '``a ` [[가]]``', '`a\n[[가]]`', '```\n[[가]]\n```', '~~~\n[글](나.md)', '- ```\n  [[가]]\n  ```', '> ```\n> [[가]]\n> ```', '    [[가]]', '글\n\n\t[글](나.md)', '# 제목\n    [[가]]', '<!-- [[가]]\n\n[글](나.md) -->', '글 <!-- [[가]] --> 글', '<div>\n[[가]]\n</div>', '$[[가]]$', '$$\n[[가]]\n\n[[나]]\n$$', '$$[[가]]', '\\[[가]]', '\\[글](나.md)', '[글\\](나.md)', '[글] (나.md)', '[글](나 다.md)', '<나.md>', '[글][나]\n\n[나]: 나.md', '[글\n\n글](나.md)', '[[가\n나]]', '[[]]']) assert.deepEqual(read(text), [], text);
  assert.deepEqual(read('```\n[[가]]\n```\n[[나]]\n\n<div>x\n[[다]]\n\n[[라]] `x` [[마]] <!-- x --> [[바]]\n> ```\n> x\n[[사]]'), ['나', '라', '마', '바', '사']);
});
test('the place of an address in the text is exact', () => {
  const content = '---\na: "[ㄱ](나.md)"\nb: ["[[다]]", \'[[라|이름]]\']\n---\n글 [글](<마 바.md#ㄱ> "x") [[사#ㄴ|이름]] ![글]( 아\\(.md ) `x`\n';
  assert.deepEqual(linksOf({ content }).map(link => [content.slice(link.start, link.end), content.slice(link.from, link.to)]), [['나.md', '[ㄱ](나.md)'], ['다', '[[다]]'], ['라', '[[라|이름]]'], ['<마 바.md#ㄱ>', '[글](<마 바.md#ㄱ> "x")'], ['사#ㄴ', '[[사#ㄴ|이름]]'], ['아\\(.md', '[글]( 아\\(.md )']]);
});
test('which of several notes a path means, as in Obsidian', () => {
  const all = ['같음', 'a/같음', 'a/b/같음', 'b/c/ㄱ', 'longname/ㄱ', 'q2/r/ㄴ', 'q1/ㄴ', 'q1/r/ㄴ', 'x/a/ㄷ', 'z/ㄹ', '메모.md', '글', '글.md'], index = buildIndex(all.map(path => note(path))), at = (path, from = '출발/글') => noteAt(index, path, note(from))?.id ?? null;
  for (const [path, from, target] of [['같음', 'a/글', '같음'], ['a/같음', 'a/b/글', 'a/같음'], ['./같음', 'a/글', 'a/같음'], ['../같음', 'a/b/글', 'a/같음'], ['../../같음', 'a/b/글', '같음'], ['/같음', 'a/글', '같음'], ['/ㄹ', 'z/글', null], ['ㄱ', '글', 'b/c/ㄱ'], ['ㄴ', '글', 'q1/ㄴ'], ['ㄴ', 'q2/글', 'q2/r/ㄴ'], ['r/ㄴ', 'q1/글', 'q1/r/ㄴ'], ['../ㄹ', 'a/b/글', null], ['../ㄹ', 'a/글', 'z/ㄹ'], ['../a/ㄷ', 'b/글', 'x/a/ㄷ'], ['메모.md', '글', '메모.md'], ['메모', '글', null], ['글.md', 'a/글', '글'], ['A/같음.MD', 'x/y', 'a/같음'], ['없음', '글', null]]) assert.equal(at(path, from), target, `${path} in ${from}`);
});
test('what is made for a link that leads nowhere yet', () => {
  const target = (link, from = '가/나/글') => leadsTo(buildIndex([]), link, note(from)).target, markdown = address => target({ how: 'markdown', address });
  assert.equal(markdown('새.md'), '새'); assert.equal(markdown('./새.md'), '가/나/새'); assert.equal(markdown('../../새.md'), '/새'); assert.equal(markdown('../../../새.md'), '/새'); assert.equal(markdown('다/새%20글.md#ㄱ'), '다/새 글'); assert.equal(markdown('/새.md'), '/새'); assert.equal(target({ how: 'wiki', address: '../새' }), '가/새'); assert.equal(target({ how: 'wiki', address: '새#ㄱ' }), '새#ㄱ');
});
test('files are known by their ending, notes with a dot in the name are not files', () => { for (const name of ['그림.png', '문서.PDF', '표.xlsx', '판.canvas', '그림.excalidraw', 'a.b.zip']) assert.ok(isFile(name), name); for (const name of ['Node.js', 'v1.2', 'a.kr', '노트', '2026.12.27', 'png', '1.pdf 정리', '글.md']) assert.ok(!isFile(name), name); });
test('Markdown links and links in properties are backlinks, and renaming still leaves them alone', () => {
  const target = note('폴더/새 이름'), from = note('가', '---\n관련: "[[폴더/새 이름]]"\n---\n'), other = note('폴더/나', '[글](새%20이름.md)'), none = note('다', '[글](https://a.b/새%20이름.md) [글](폴더/그림.png)'), notes = [target, from, other, none];
  assert.deepEqual(backlinks(buildIndex(notes), notes, target), [from, other]);
  const before = [note('폴더/나', '[글](옛.md) [[옛]]'), note('가', '---\n관련: "[[옛]]"\n---\n[글](폴더/옛.md)')], changes = renameLinks([target, ...before], target, '옛'); assert.deepEqual(changes.map(change => change.content), ['[글](옛.md) [[새 이름]]']); assert.deepEqual(info(before[0]).links.map(link => link.target), ['옛']);
});
test('reading links is linear', () => {
  for (const text of ['['.repeat(40000), '[a]('.repeat(20000), '`'.repeat(40000) + '[[a]]', '$a '.repeat(20000), '<!-- '.repeat(20000), '[[a'.repeat(20000), '](a(('.repeat(10000), '$a$1'.repeat(10000), '`a ``b '.repeat(8000), '![](<'.repeat(10000), '> '.repeat(20000), '- '.repeat(20000), '[a](b "'.repeat(10000)]) { const start = performance.now(); linksOf({ content: text + '[[' }); linksOf({ content: `---\na: "${text}"\n---\n[[` }); assert.ok(performance.now() - start < 700, `${text.slice(0, 12)} ${Math.round(performance.now() - start)} ms`); }
});
const ODD = { '\\r\\n': '\r\n', '\\r': '\r', 'U+2028': '\u2028', 'U+2029': '\u2029', 'U+0085': '\u0085', VT: '\v', FF: '\f', NUL: '\0', BOM: '\ufeff', NBSP: '\u00a0' };
/** Obsidian 1.16.2 reads these the same: only \n, \r\n and \r end a line, every other sign is a letter like any other. */
test('unusual signs and line ends in every place', t => {
  const told = t.mock.method(console, 'error', () => {}), paths = ['노트', '둘'];
  for (const [name, c] of Object.entries(ODD)) {
    const ends = c[0] === '\r', is = (text, found) => assert.deepEqual(goes(paths, text, '글'), found, `${name}: ${JSON.stringify(text)}`), both = ['노트', '둘'];
    for (const text of [`글${c}글 [[노트]] [글](둘.md)`, `[[노트]]${c}\n[글](둘.md)${c}`, `${c}[[노트]] [글](둘.md)`, `- 글${c}[[노트]]\n- [글](둘.md)${c}`, `> 글${c}[[노트]]\n> [글](둘.md)${c}`, `| a${c} | b |\n| --- | --- |\n| [[노트]]${c} | [글](둘.md) |`, `# 글${c}[[노트]] [글](둘.md)${c}\n글`, `글${c}# [[노트]]${c}- [글](둘.md)`]) is(text, both);
    is(`\`\`\`${c}\n[[노트]]${c}\n\`\`\`${c}\n[글](둘.md)`, ends ? ['둘'] : []); is(`---\n관련: "[[노트]]"${c}\n---\n[글](둘.md)`, ends ? both : ['둘']); is(`글\n${c}\n    [[노트]]\n\n[글](둘.md)`, ends ? ['둘'] : both); is(`글${c}${c}    [[노트]]${c}${c}[글](둘.md)`, ends ? ['둘'] : both); is(`글 \`a${c}[[노트]]${c}b\` [글](둘.md)`, ['둘']);
  }
  assert.equal(told.mock.callCount(), 0);
});
test('Windows line ends change nothing', () => { const text = '---\na: "[[가]]"\n---\n글 [[나]]\n\n- [글](다.md)\n```\n[[라]]\n```\n    [[마]]\n\n    [[바]]\n\n<div>\n[[사]]\n\n[글](\n아.md)\n'; assert.deepEqual(read(text), ['가', '나', '다.md', '아.md']); for (const end of ['\r\n', '\r']) { const other = text.replaceAll('\n', end); assert.deepEqual(read(other), read(text)); for (const { address, start, end: to } of linksOf({ content: other })) assert.equal(other.slice(start, to), address); } });
test('120,000 random texts: never an error, and each address stands in the text', t => {
  const told = t.mock.method(console, 'error', () => {}), pieces = ['[[가', '[[노트]]', '[글](나', '[글](<노트', '나.md)', '>)', '"[[가]]"', '[', ']', '[[', ']]', '(', ')', '](', '!', '<', '>', '<!--', '-->', '`', '```', '~~~', '$', '$$', '%%', '\\', '|', '#', '"', "'", ':', '-', '- ', '> ', '1. ', '---\n', 'a: ', '    ', '\t', ' ', '\n', '\n\n', '%20', '%ZZ', '%', '.md', '../', './', '/', '가', '나', '노트', '<div>', 'https:', '😀', '\ud83d', ...Object.values(ODD)]; let s = 4242; const r = n => (s = s * 16807 % 2147483647) % n;
  const own = note('폴더/글'), index = buildIndex([note('가'), note('폴더/나'), note('노트'), own]), start = performance.now(); let found = 0;
  for (let i = 0; i < 120000; i++) {
    const content = (r(6) ? '' : '---\n') + Array.from({ length: 1 + r(18) }, () => pieces[r(pieces.length)]).join('');
    for (const link of linksOf({ content })) {
      const stands = content.slice(link.start, link.end), inside = link.how === 'markdown' && stands[0] === '<' ? stands.slice(1, -1) : stands; found++; leadsTo(index, link, own);
      if (inside.replace(/\\([!-/:-@[-`{-~])/g, '$1') !== link.address && inside.replace(/\\$/, '') !== link.address || !(link.from < link.start && link.end < link.to && link.to <= content.length)) assert.fail(JSON.stringify([content, link]));
    }
    if (i % 4 === 0) info({ title: '글', content, tags: [] });
  }
  assert.equal(told.mock.callCount(), 0, String(told.mock.calls[0]?.arguments)); assert.ok(found > 3000, String(found)); assert.ok(performance.now() - start < 30000);
});
test('a note that cannot be read is shown without links and takes nothing away from the others', t => {
  const told = t.mock.method(console, 'error', () => {}), odd = note('이상한 글', '비밀 [[나]]'), from = note('가', '[[나]] [[이상한 글]]'), to = note('나'); let broken = 0;
  Object.defineProperty(odd, 'content', { get: () => ({ length: 3, includes: () => true, toLowerCase: () => '', replace() { broken++; throw new TypeError('비밀'); }, match() { broken++; throw new TypeError('비밀'); } }) });
  const notes = [odd, from, to], index = buildIndex(notes), graph = buildGraph(notes, index); assert.deepEqual(graph.nodes.map(node => node.title), ['이상한 글', '가', '나']); assert.deepEqual(graph.links.map(pair => [...pair].sort()), [[1, 2], [0, 1]]); assert.deepEqual(backlinks(index, notes, to), [from]);
  assert.ok(broken > 1 && told.mock.callCount() > 1); for (const call of told.mock.calls) assert.doesNotMatch(call.arguments.join(' '), /비밀/);
});
