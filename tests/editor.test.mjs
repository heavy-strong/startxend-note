import test from 'node:test';
import assert from 'node:assert/strict';
import { markdownLanguage } from '@codemirror/lang-markdown';
import { EditorState } from '@codemirror/state';
import { bodyStart, needsLine, toggledTask, wikiSyntax } from '../editor.js';

test('할 일 전환: 일반 줄, 목록, 인용 안, 완료 상태', () => {
  for (const [from, to] of [['할 일', '- [ ] 할 일'], ['  들여쓰기', '  - [ ] 들여쓰기'], ['- 항목', '- [ ] 항목'], ['3. 항목', '3. [ ] 항목'], ['> - [ ] 인용', '> - [x] 인용'], ['\t* [X] 끝', '\t* [ ] 끝']]) assert.equal(toggledTask(from), to);
});

test('링크가 많은 긴 문단도 문법 분석 시간이 길이에 비례한다', () => {
  const parser = markdownLanguage.parser.configure(wikiSyntax), line = '합성 [[노트]] **굵게**\n';
  parser.parse(line.repeat(2000));
  const time = count => { const text = line.repeat(count), start = performance.now(); parser.parse(text); return performance.now() - start; };
  const small = Math.min(time(4000), time(4000), time(4000)), large = Math.min(time(32000), time(32000));
  assert.ok(large < Math.max(small * 24, 200), `${small.toFixed(0)}ms → ${large.toFixed(0)}ms`);
  assert.match(parser.parse('[[노트|별칭]]').toString(), /WikiLink/);
});

test('글은 속성 아래에서 시작한다', () => {
  const front = '---\ntags: [가]\n---'; assert.equal(bodyStart(front + '\n본문'), front.length + 1); assert.equal(bodyStart('본문'), 0); assert.equal(bodyStart('---\n닫히지 않음'), 0);
  const at = (doc, anchor = doc.length) => needsLine(EditorState.create({ doc, selection: { anchor } }));
  assert.ok(at(front)); assert.ok(!at(front + '\n')); assert.ok(!at(front, 2)); assert.ok(!at('본문\n---')); assert.ok(!at('---'));
});
