import test from 'node:test';
import assert from 'node:assert/strict';
import {markdown,links,validateVault,localDay} from '../core.js';
test('Markdown escapes scripts and unsafe links',()=>{const html=markdown('<script>alert(1)</script>\n[x](javascript:alert(1))\n[[" onclick="alert(1)]]');assert(!html.includes('<script>'));assert(!html.includes('href="javascript:'));assert(html.includes('&quot;'));});
test('wiki links support aliases and Unicode',()=>assert.deepEqual(links('[[노트]] [[target|label]]'),['노트','target']));
test('Markdown renders headings, tasks and fenced code',()=>{const html=markdown('# Title\n- [x] done\n```\n<b>code</b>\n```');assert(html.includes('<h1'));assert(html.includes('checked'));assert(html.includes('&lt;b&gt;'));});
test('rejects invalid backup before importing',()=>{assert.throws(()=>validateVault({notes:[{}],folders:[]}));assert.throws(()=>validateVault({notes:[],folders:[5]}));assert.deepEqual(validateVault({notes:[],folders:[]}),{notes:[],folders:[]});});
test('daily note uses local calendar',()=>assert.equal(localDay(new Date(2026,8,19,0,1)),'2026-09-19'));
