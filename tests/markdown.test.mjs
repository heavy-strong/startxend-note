import test from 'node:test';
import assert from 'node:assert/strict';
import { markdown } from '../markdown.js';
const has = (source, ...parts) => { const html = markdown(source); for (const part of parts) assert.ok(html.includes(part), `${part}\nnot in\n${html}`); return html; };

test('scripts, handlers and unsafe links stay inert', () => {
  const attacks = ['<script>alert(1)</script>', '<img src=x onerror=alert(1)>', '[x](javascript:alert(1))', '[x](file:///etc/passwd)', '[x](data:text/html,1)', '[[" onclick="alert(1)]]', '[["><img src=x>|"><img src=x>]]', '![["><img src=x>.png]]', '![a"><img src=x>](https://e.x/"><img>)', '> [!note"onclick=] <img src=x>', '> [!note] <img src=x>', '---\n"><img src=x>: <img src=x>\ntags: ["><img src=x>]\n---\n', '#a"><img src=x>', '==<img src=x>=='];
  for (const attack of attacks) {
    const html = markdown(attack);
    assert.doesNotMatch(html, /<(script|img)|href="(javascript|file|data)/i, attack);
    for (const tag of html.match(/<[a-z][^>]*>/g) ?? []) assert.doesNotMatch(tag.replace(/"[^"]*"/g, ''), /\son\w+/i, attack);
  }
});
test('wiki links show aliases, headings, and work inside bold and tables', () => {
  has('[[노트|이름]]', 'data-link="노트"', '>이름<'); has('[[노트#제목]]', 'data-link="노트#제목"', '노트 › 제목');
  has('**[[노트]]**', '<strong><button'); has('| a |\n|---|\n| [[노트\\|이름]] |', '<td><button', '>이름<');
});
test('Markdown links to notes open the note, other addresses do not', () => {
  has('[글](../노트%20둘.md#제목)', '<button class="wiki-link" data-link="../노트%20둘.md#제목" data-how="markdown">글</button>'); has('[**굵게** 글](<폴더/노트 둘.md> "설명")', 'data-link="폴더/노트 둘.md"', '<strong>굵게</strong>');
  has('| [글](노트.md) |\n| --- |\n| [둘](나.md) |', '<td><button class="wiki-link" data-link="나.md"'); has('---\n관련: "[글](노트.md)"\n---\n', '<td><button class="wiki-link" data-link="노트.md"');
  has('[글](https://a.b/노트.md)', 'href="https://a.b/', 'target="_blank"');
  for (const text of ['[글](그림.png)', '[글](mailto2:a)', '[글](obsidian://open?x)', '[글](//a.b/c.md)', '[글](www.a.b)', '[글](노트 둘.md)', '[글](a%ZZ.md)', '`[글](노트.md)`', '\\[글](노트.md)', '[메모]: 노트.md', '[글](java\nscript:x)']) assert.doesNotMatch(markdown(text), /<button|<a /, text);
  const asked = [], html = markdown('[글](있음.md) [글](없음.md) ![[안]]', { lookup: (target, { how, from } = {}) => { asked.push([target, how, from?.id]); return target === '안' ? { note: { id: 'n7' }, content: '[글](./옆.md) [[위]]' } : target === '있음.md' ? { content: '' } : null; } });
  assert.match(html, /wiki-link" data-link="있음/); assert.match(html, /unresolved" data-link="없음/); assert.match(html, /data-link="\.\/옆\.md" data-how="markdown" data-from="n7"/); assert.ok(asked.some(([target, how, from]) => target === './옆.md' && how === 'markdown' && from === 'n7') && asked.some(([target, , from]) => target === '위' && from === 'n7'));
});
test('missing links are marked', () => {
  const html = markdown('[[있음]] [[없음]]', { lookup: target => target === '있음' ? { content: '' } : null });
  assert.match(html, /wiki-link" data-link="있음/); assert.match(html, /unresolved" data-link="없음/);
});
test('embeds show the other note once and never loop', () => {
  const html = markdown('![[나]]', { lookup: () => ({ content: '- [ ] 할 일\n\n![[나]]' }) });
  assert.match(html, /class="embed"/); assert.doesNotMatch(html, /data-task/); assert.ok(html.length < 2000);
  has('![[사진.png]]', '첨부파일은 아직');
});
test('nested lists, tables, callouts, highlights and tags', () => {
  has('- a\n    - b\n1. x\n2. y', '<ul>\n<li>b', '<ol>'); has('| 이름 | 값 |\n|---|---|\n| a | b |', '<table>', '<td>b</td>');
  const callout = has('> [!warning] **주의**\n> 본문 [[링크]]', 'data-callout="warning"', '<strong>주의</strong>', '본문 <button'); assert.doesNotMatch(callout, /\[!/);
  has('> [!tip]\n> 본문', '>Tip<'); has('==강조 **굵게**==', '<mark>강조 <strong>'); has('할 일 #프로젝트/하위 끝', 'data-tag="프로젝트/하위"');
  assert.doesNotMatch(markdown('이슈 #12, `#코드`, a#b'), /data-tag/);
  has('한 줄\n다음 줄', '<br>');
});
test('checkbox and heading line numbers count properties and nesting', () => {
  const source = '---\ntags: [가]\n---\n# 제목\n- [ ] 하나\n    - [x] 둘';
  const lines = source.split('\n');
  const html = has(source, 'id="heading-3"', 'class="properties"');
  assert.deepEqual([...html.matchAll(/data-task="(\d+)"/g)].map(m => lines[m[1]].trim()), ['- [ ] 하나', '- [x] 둘']);
});
test('code is shown as written', () => has('```\n<b>[[x]]</b>\n```', '&lt;b&gt;[[x]]&lt;/b&gt;'));
test('without embeds another note is only a link, whatever it says', () => {
  const lookup = () => ({ content: '확인하지 않은 AI 글', marks: null }); assert.ok(markdown('![[나]]', { lookup }).includes('확인하지'));
  for (const text of ['![[나]]', '- ![[나|이름]]', '> ![[나]]', '| 가 |\n| --- |\n| ![[나]] |']) { const html = markdown(text, { lookup, embeds: false }); assert.ok(!html.includes('확인하지'), html); assert.ok(html.includes('data-link="나"'), html); }
});
