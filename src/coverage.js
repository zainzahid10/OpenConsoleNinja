'use strict';
// Which lines of the user's files have run so far, from V8's own counters.
const fs = require('fs');
const { findSourceMap } = require('module');
const { fileURLToPath } = require('url');
const { LIBRARY } = require('./maps.js');

// hit[i] = 1 when character i has run. -> line numbers (1-based)
function toLines(text, hit) {
  const out = { covered: [], partial: [], uncovered: [] };
  let at = 0;
  let comment = false;
  text.split('\n').forEach((row, i) => {
    const code = row.trim();
    const start = at;
    at += row.length + 1;
    if (comment || code.startsWith('/*')) { comment = !code.includes('*/'); return; }
    if (!code || code.startsWith('//') || /^[\s{}()[\];,]*$/.test(code)) return; // nothing to run here
    let yes = 0;
    let no = 0;
    for (let c = 0; c < row.length; c++) {
      if (/[\s{}()[\];,]/.test(row[c])) continue;
      if (hit[start + c]) yes++; else no++;
    }
    if (yes || no) (no === 0 ? out.covered : yes === 0 ? out.uncovered : out.partial).push(i + 1);
  });
  return out;
}

function start(session, report) {
  session.post('Profiler.enable');
  session.post('Profiler.startPreciseCoverage', { callCount: true, detailed: true });
  const files = new Map(); // url -> {file, text, hit, sent} or null

  function open(url) {
    if (files.has(url)) return files.get(url);
    let f = null;
    if (url.startsWith('file:') && !LIBRARY.test(url) && !url.includes('?')) {
      const file = fileURLToPath(url);
      if (!file.startsWith(__dirname)) {
        const text = fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '');
        // The lines of compiled files are not the lines the user wrote.
        if (!findSourceMap(file) && !/\/\/# sourceMappingURL=/.test(text)) f = { file, text, hit: new Uint8Array(text.length), sent: '' };
      }
    }
    files.set(url, f);
    return f;
  }

  return function take() {
    session.post('Profiler.takePreciseCoverage', (error, r) => {
      if (error) return;
      for (const { url, functions } of r.result) {
        let f;
        try { f = open(url); } catch { files.set(url, null); }
        if (!f) continue;
        const now = new Uint8Array(f.text.length);
        // Outer ranges come before the ranges inside them.
        const ranges = functions.flatMap((fn) => fn.ranges).sort((a, b) => a.startOffset - b.startOffset || b.endOffset - a.endOffset);
        for (const q of ranges) now.fill(q.count ? 1 : 0, q.startOffset, q.endOffset);
        now.forEach((v, i) => { if (v) f.hit[i] = 1; }); // V8 resets its counters each time
        const lines = toLines(f.text, f.hit);
        const key = JSON.stringify(lines);
        if (key !== f.sent) { f.sent = key; report(f.file, lines); }
      }
    });
  };
}

module.exports = { start, toLines };
