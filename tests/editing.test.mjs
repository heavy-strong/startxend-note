import test from 'node:test';
import assert from 'node:assert/strict';
import { continueList, indentLines, linkQuery, toggleTask } from '../editing.js';
const at = (text, rule) => { const caret = text.indexOf('|'), clean = text.replace('|', ''); const c = rule(clean, caret); return c && clean.slice(0, c.start) + c.text + clean.slice(c.end); };
test('link suggestions only inside an open link', () => {
  assert.deepEqual(linkQuery('a [[회의', 6), { start: 4, query: '회의' });
  for (const text of ['a', '[[a]] b', '[[a|b', '[[a#b', '[[a\nb']) assert.equal(linkQuery(text, text.length), null, text);
});
test('Enter continues lists and leaves empty items', () => {
  assert.equal(at('- a|', continueList), '- a\n- '); assert.equal(at('  9. a|', continueList), '  9. a\n  10. '); assert.equal(at('- [x] a|b', continueList), '- [x] a\n- [ ] b');
  assert.equal(at('> a|', continueList), '> a\n> '); assert.equal(at('- a\n- |', continueList), '- a\n'); assert.equal(at('글|', continueList), null); assert.equal(at('|- a', continueList), null);
});
test('tasks toggle', () => { assert.equal(at('글|', toggleTask), '- [ ] 글'); assert.equal(at('- 글|', toggleTask), '- [ ] 글'); assert.equal(at('1. [ ] 글|', toggleTask), '1. [x] 글'); assert.equal(at('- [x] 글|', toggleTask), '- [ ] 글'); });
test('indent and outdent', () => { assert.deepEqual(indentLines('a\nb\nc', 0, 3, false), { start: 0, end: 3, text: '\ta\n\tb' }); assert.equal(indentLines('\ta', 1, 1, true).text, 'a'); assert.equal(indentLines('a', 0, 0, true), null); });
