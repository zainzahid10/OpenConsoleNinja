'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { Values, inlineText } = require('../src/values');

const F = 'C:\\p\\a.js';
const ev = (line, text, run = 'r1', pid = 1) => ({ file: F, line, text, run, pid, count: 1, kind: 'log' });
const shown = (v) => [...v.get(F)].map(([l, e]) => [l, e.text]).sort((a, b) => a[0] - b[0]);

function doc(lines) { // values on lines 1 and 3 (0-based)
  const v = new Values(() => false);
  for (const l of [1, 3]) v.add({ ...ev(l + 1, `v${l}`), code: lines[l] });
  return v;
}
const CODE = ['a', 'log1', 'b', 'log3', 'c'];
function edit(v, after, ...change) { v.edit(F, ...change, (n) => after[n]); return shown(v); }

test('typing above, on, and below a value', () => {
  assert.deepEqual(edit(doc(CODE), ['new', ...CODE], 0, 0, 'new\n'), [[2, 'v1'], [4, 'v3']]);
  assert.deepEqual(edit(doc(CODE), ['a', 'log1x', 'b', 'log3', 'c'], 1, 1, 'x'), [[3, 'v3']]);
  assert.deepEqual(edit(doc(CODE), CODE, 4, 4, 'x'), [[1, 'v1'], [3, 'v3']]);
});

test('Enter at the end or start of a line keeps its value', () => {
  assert.deepEqual(edit(doc(CODE), ['a', 'log1', '', 'b', 'log3', 'c'], 1, 1, '\n'), [[1, 'v1'], [4, 'v3']]);
  assert.deepEqual(edit(doc(CODE), ['a', '', 'log1', 'b', 'log3', 'c'], 1, 1, '\n'), [[2, 'v1'], [4, 'v3']]);
});

test('deleting a line removes only its value', () => {
  assert.deepEqual(edit(doc(CODE), ['a', 'b', 'log3', 'c'], 1, 2, ''), [[2, 'v3']]);
});

test('new run replaces a finished run but not a live one', () => {
  const v = new Values((pid) => pid === 7);
  v.add(ev(1, 'old')); v.add(ev(2, 'server', 'r7', 7)); v.add(ev(3, 'new', 'r2', 2));
  assert.deepEqual(shown(v), [[1, 'server'], [2, 'new']]);
});

test('inline text', () => {
  assert.equal(inlineText({ text: '{\n  a: 1\n}', count: 3 }), '{ a: 1 }  ×3');
  assert.equal(inlineText({ text: '', count: 1 }), '(empty)');
  assert.equal(inlineText({ text: 'x'.repeat(500), count: 1 }).length, 100);
});

test('history, and two kinds of value on one line', () => {
  const v = new Values(() => true);
  v.add(ev(1, 'a')); v.add(ev(1, 'b'));
  v.add({ ...ev(1, 'GET /'), kind: 'network' });
  let e = v.get(F).get(0);
  assert.deepEqual([e.text, e.also.text, e.also.history.map((h) => h.text)], ['GET /', 'b', ['b', 'a']]);
  v.add(ev(1, 'c'));
  e = v.get(F).get(0);
  assert.deepEqual([e.text, e.history.length, e.also.text], ['c', 3, 'GET /']);
});
