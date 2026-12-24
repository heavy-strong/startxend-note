// The reading view must never show AI, quoted or unknown text as 내 글.
import test from 'node:test';
import assert from 'node:assert/strict';
import { fill } from '../authorship/core.js';
import { markdown } from '../markdown.js';

const origins = { x: { kind: 'ai', tool: 'claude', time: '2026-12-09', text: 'AI가 쓴 문장입니다.' }, y: { kind: 'quote', source: '책' } };
/** `{m:…}` style parts to text and marks. */
const build = (...parts) => { let text = ''; const runs = []; for (const [mark, part] of parts) { text += part; runs.push(...fill(part.length, mark)); } return [text, { runs, origins }]; };
const kinds = html => [...html.matchAll(/<span class="from-(\w+)"[^>]*>(.*?)<\/span>/gs)].map(m => `${m[1]}:${m[2].replace(/<[^>]+>/g, '')}`);

test('종류가 글자 단위로 표시된다', () => {
  const [text, marks] = build(['m', '내가 쓴 **굵은'], ['a:x', ' AI** 글'], ['u', ' 모름\n\n'], ['q:y', '> 인용한 [[노트|별칭]] 글\n']);
  const html = markdown(text, { marks }); assert.deepEqual(kinds(html), ['me:내가 쓴 ', 'me:굵은', 'ai: AI', 'ai: 글', 'unknown: 모름', 'quote:인용한 ', 'quote:별칭', 'quote: 글']);
  assert.match(html, /data-from="AI · claude · 2026-12-09/); assert.match(html, /data-from="인용 · 책"/); assert.match(html, /data-kinds="mau"/); assert.equal(markdown(text).includes('from-'), false);
});
test('목록, 표, 코드, 제목, 콜아웃, 할 일', () => {
  const [text, marks] = build(['u', '---\na: 1\n---\n'], ['m', '# 제목\n\n- 하나\n'], ['a:x', '- [ ] 둘\n  - 셋\n\n'], ['m', '```\n코드\n'], ['a:x', '둘째\n'], ['m', '```\n\n| 가 | 나 |\n| - | - |\n| 다 | '], ['a:x', '라'], ['m', ' |\n\n'], ['a:x', '> [!ai] AI · claude\n> 요약 `코드`\n']);
  const found = kinds(markdown(text, { marks })); assert.deepEqual(found, ['me:제목', 'me:하나', 'ai:둘', 'ai:셋', 'me:코드\n', 'ai:둘째\n', 'me:가', 'me:나', 'me:다', 'ai:라', 'ai:AI · claude', 'ai:요약 ', 'ai:코드']);
});
test('원문에서 찾지 못한 글은 출처 모름이다', () => {
  const [text, marks] = build(['a:x', '&amp; AI '], ['m', '내 글 \\* &lt; 끝']), found = kinds(markdown(text, { marks })); assert.ok(!found.some(item => item.startsWith('me:') && /AI|&/.test(item)), found.join('|'));
  const [plain, all] = build(['a:x', '&amp; 모두 AI']); assert.ok(kinds(markdown(plain, { marks: all })).every(item => item.startsWith('ai:')));
});
test('목록 항목의 선과 표시는 그 항목의 글에만 붙고 하위 항목과 점에는 붙지 않는다', () => {
  const [text, marks] = build(['a:x', '- 부모\n'], ['m', '  - 내 항목\n'], ['a:x', '- [ ] 할 일\n']), html = markdown(text, { marks });
  assert.doesNotMatch(html, /<li[^>]*(line-from|data-from=)/); assert.match(html, /<li[^>]*>\s*<span[^>]*class="line-from-ai" data-from="[^"]*"><span class="from-ai"[^>]*>부모<\/span><\/span>\s*<ul/); assert.match(html, /<li class="task[^>]*>\s*<span[^>]*class="line-from-ai"/);
  assert.equal((html.match(/<span/g)).length, (html.match(/<\/span>/g)).length); assert.doesNotMatch(markdown(text), /<span/);
});
test('P6: 링크 별칭은 별칭을 쓴 사람의 글이다', () => {
  const [text, marks] = build(['m', '[[내 노트|'], ['a:x', 'AI가 쓴 별칭'], ['m', ']] 뒤 '], ['a:x', '[[AI 노트|'], ['m', '내 별칭]] 끝']); assert.deepEqual(kinds(markdown(text, { marks })), ['ai:AI가 쓴 별칭', 'me: 뒤 ', 'me:내 별칭', 'me: 끝']);
});
test('다르게 적힌 AI 글은 뒤에 있는 같은 내 글의 출처를 받지 않는다', () => {
  const [text, marks] = build(['a:x', '&#44032;**굵게** '], ['m', '가']); assert.ok(!kinds(markdown(text, { marks })).some(item => item === 'me:가'), kinds(markdown(text, { marks })).join('|'));
});
test('포함한 노트는 그 노트의 출처를 따른다', () => {
  const [text, marks] = build(['m', '![[나]]']), [content, inner] = build(['a:x', 'AI 글']); assert.deepEqual(kinds(markdown(text, { marks, lookup: () => ({ content, marks: inner }) })), ['ai:AI 글']); assert.deepEqual(kinds(markdown(text, { marks, lookup: () => ({ content }) })), ['unknown:AI 글']);
});
test('고친 AI 문장과 여러 조각: 무작위 글에서 다른 종류가 내 글로 보이지 않는다', () => {
  const [text, marks] = build(['a:x', 'AI가 쓴 '], ['m', '짧은 '], ['a:x', '문장입니다.']); assert.match(markdown(text, { marks }), /AI 글을 고침/);
  // Every visible letter belongs to exactly one kind here, so a wrong mark is visible in the result.
  const letters = { m: '가나다', 'a:x': 'abc', 'q:y': 'xyz', u: '012' }, glue = [' ', '\n', '\n\n', '**', '*', '`', '\n- ', '\n> ', '[[', ']]', '|', '\n1. ', '\n```\n', '==', '\\', '&amp;', '](http://a.b)', '[', '#', '\n| ', '~~', '<', '![', '\t']; let seed = 7; const random = n => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) % n;
  for (let round = 0; round < 4000; round++) {
    const parts = Array.from({ length: 2 + random(12) }, () => { const mark = Object.keys(letters)[random(4)]; return [mark, (random(2) ? glue[random(glue.length)] : '') + letters[mark][random(3)].repeat(1 + random(3)) + (random(3) ? '' : glue[random(glue.length)])]; });
    const [source, value] = build(...parts), html = markdown(source, { marks: value, lookup: () => null });
    for (const item of kinds(html)) if (item.startsWith('me:')) assert.ok(!/[abcxyz012]/.test(item.slice(3).replace(/&amp;/g, '').replace(/https?:\/\/a\.b/g, '')), `${JSON.stringify(source)} → ${item}`);
  }
});
