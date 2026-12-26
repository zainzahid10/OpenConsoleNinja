'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const vm = require('vm');
const { spawn } = require('child_process');
const { Reader } = require('../src/reader');
const { serverKind, addScript, addPoints } = require('../src/web');

const HOOK = path.join(__dirname, '..', 'src', 'hook.js').replace(/\\/g, '/');

test('only the dev servers are recognised', () => {
  for (const s of ['C:\\p\\node_modules\\vite\\bin\\vite.js', '/p/node_modules/.bin/vite']) assert.equal(serverKind(['node', s]), 'vite', s);
  for (const s of ['/p/server.js', '/p/node_modules/vitest/vitest.mjs', '/p/invite.js', undefined]) assert.equal(serverKind(['node', s]), null, s);
  assert.equal(serverKind(['node', 'C:\\p\\node_modules\\next\\dist\\server\\lib\\start-server.js']), 'next');
});

test('script goes first in the page', () => {
  assert.match(addScript('<!doctype html><head lang="a"><script>', 'T', 'vite'), /<head lang="a"><script src="\/__ocn\/client\.js\?k=T" data-kind="vite"><\/script><script>/);
  assert.match(addScript('<!doctype html><header></header>', 'T', 'vite'), /^<!doctype html><script src/);
});

// A stand-in for Vite: the same file name, but answers chosen by the test.
async function server(t, fn) {
  const dir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'ocn web-')));
  const bin = path.join(dir, 'node_modules', 'vite', 'bin');
  const out = path.join(dir, 'out');
  fs.mkdirSync(bin, { recursive: true });
  fs.mkdirSync(out);
  fs.mkdirSync(path.join(dir, 'src'));
  fs.writeFileSync(path.join(dir, 'src', 'A.jsx'), '');
  fs.writeFileSync(path.join(bin, 'vite.js'), `
    const s = require('http').createServer((req, res) => {
      if (req.url === '/api') { res.setHeader('Content-Type', 'application/json'); return res.end('{"html":"<head>"}'); }
      if (req.url === '/stream') { res.setHeader('Content-Type', 'text/html'); res.write('<head>'); return res.end('x'); }
      if (req.url === '/plain') { res.setHeader('Content-Type', 'text/plain'); return res.end('<head>'); }
      if (req.headers['if-none-match']) { res.statusCode = 304; return res.end(); }
      const page = '<html><head></head>héllo ✓</html>';
      res.setHeader('Content-Type', 'text/html'); res.setHeader('Etag', 'x'); res.setHeader('Content-Length', Buffer.byteLength(page));
      res.end(page);
    }).listen(0, '127.0.0.1', () => process.stdout.write('PORT' + s.address().port + '\\n'));`);
  const p = spawn(process.execPath, [path.join(bin, 'vite.js')], {
    cwd: dir, env: { ...process.env, OCN_DIR: out, NODE_OPTIONS: `--require "${HOOK}"` },
  });
  const exited = new Promise((r) => p.on('exit', r));
  const port = await new Promise((r) => p.stdout.on('data', (d) => { const m = /PORT(\d+)/.exec(d); if (m) r(m[1]); }));
  const reader = new Reader(out);
  t.after(async () => { p.kill(); await exited; reader.close(); fs.rmSync(dir, { recursive: true, force: true }); });
  await fn(`http://127.0.0.1:${port}`, reader, dir);
}
const asPage = { headers: { accept: 'text/html,*/*', 'if-none-match': 'x' } };

test('server: page gets the script, everything else is untouched', async (t) => {
  await server(t, async (base) => {
    const page = await fetch(base + '/', asPage);
    const html = await page.text();
    assert.match(html, /<head><script src="\/__ocn\/client\.js\?k=\w{32}" data-kind="vite"><\/script><\/head>héllo ✓<\/html>$/);
    assert.equal(page.headers.get('etag'), null);
    assert.equal(await (await fetch(base + '/api', asPage)).text(), '{"html":"<head>"}');
    assert.match(await (await fetch(base + '/stream', asPage)).text(), /^<head><script[^>]*><\/script>x$/);
    assert.equal(await (await fetch(base + '/plain', asPage)).text(), '<head>');
    assert.equal((await fetch(base + '/__ocn/client.js?k=wrong')).status, 403);
    assert.equal((await fetch(base + '/__ocn/log', { method: 'POST', body: '{}' })).status, 403);
  });
});

test('server: a value becomes an event on the original line', async (t) => {
  await server(t, async (base, reader, dir) => {
    const token = /k=(\w+)/.exec(await (await fetch(base + '/', asPage)).text())[1];
    const url = base + '/src/A.jsx?t=1';
    const at = { line: 1, column: 1 };
    const event = { kind: 'log', frames: [{ url, ...at }], level: 'log', text: 'hi', count: 2 };
    const post = (body) => fetch(`${base}/__ocn/log?k=${token}`, { method: 'POST', body });
    await post('damaged');
    await post(JSON.stringify({
      page: 'p1',
      maps: { [url]: { version: 3, sources: ['A.jsx'], names: [], mappings: 'AAGA' } }, // line 1 -> line 4
      events: [event, { ...event, frames: [{ url: base + '/missing.js', ...at }] }, { ...event, kind: 'error', frames: [{ url: base + '/missing.js', ...at }, { url, ...at }] }, { ...event, level: 'other' }],
    }));
    const events = reader.read();
    assert.deepEqual(events.map((e) => e.kind), ['log', 'error']);
    const { file, line, text, count, page } = events[0];
    assert.deepEqual({ file: file.toLowerCase(), line, text, count, page }, { file: path.join(dir, 'src', 'A.jsx').toLowerCase(), line: 4, text: 'hi', count: 2, page: true });
  });
});

test('client: found through other console wrappers, library logs left out', async () => {
  const events = await inPage(`console.log('user');`, {
    'http://localhost/@vite/client': `for (const level of ['warn', 'log']) { const o = console[level]; console[level] = (...a) => { o(...a); }; }`,
    'http://localhost/node_modules/.vite/deps/s.js': `{ const o = console.log; console.log = function (...a) { return o.apply(console, a); }; } console.log('library');`,
  });
  assert.deepEqual(events.map((e) => [e.frames[0].url, e.text]), [['http://localhost/src/a.js', 'user']]);
});

// client.js in a pretend page, to check how values are written out.
async function inPage(code, first = {}, kind = 'vite') {
  const posts = [];
  class Element {}
  const on = {};
  const window = { addEventListener(name, f) { on[name] = f; }, setTimeout, clearTimeout, on, fetch: async (u, o = {}) => {
    if (/__ocn/.test(u)) return posts.push(JSON.parse(o.body));
    return u.startsWith('/api') ? new Response('{"n":1}', { status: u === '/api/no' ? 500 : 200, headers: { 'content-type': 'application/json' } }) : { text: async () => 'no map' };
  } };
  const box = vm.createContext({
    window, URL, TextDecoder, Element, performance, location: { href: 'http://localhost/', origin: 'http://localhost' }, console: { log() {}, info() {}, debug() {}, warn() {}, error() {} },
    document: { currentScript: { src: 'http://localhost/__ocn/client.js?k=T', dataset: { kind }, remove() {} } },
  });
  vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'src', 'client.js'), 'utf8'), box, { filename: 'http://localhost/__ocn/client.js?k=T' });
  for (const [filename, text] of Object.entries(first)) vm.runInContext(text, box, { filename });
  vm.runInContext(code, box, { filename: 'http://localhost/src/a.js' });
  await new Promise((r) => setTimeout(r, 200));
  return posts.flatMap((p) => p.events);
}

test('client: values are written like Node does', async () => {
  const util = require('util');
  const same = ['"a", 1', '{ a: 1, "b-c": [1, "x"], d: null, e: undefined }', '[]', '{}', '"%s is %d%%", "x", 5, "more"', 'new Map([["a", 1]])', 'new Set([1, 2])', '-0, 5n, true',
    '{ a: { b: { c: { d: { e: 1 } } } } }', 'function foo() {}', '[{ n: "it" }, [1]]', 'Array.from({ length: 30 }, (_, i) => ({ i, s: "text" }))[3]'];
  const events = await inPage(same.map((s) => `console.log(${s});`).join('\n'));
  assert.equal(events.length, same.length);
  same.forEach((s, i) => {
    assert.equal(events[i].frames[0].line, i + 1);
    assert.equal(events[i].text.replace(/\s+/g, ' '), util.formatWithOptions({ depth: 3 }, ...eval(`[${s}]`)).replace(/\s+/g, ' '), s);
  });
});

test('client: odd values and a busy loop', async () => {
  const events = await inPage(`
let ran = 0; const g = { get x() { ran++; return 1; } }; console.log(g); console.log(ran);
const c = {}; c.self = c; console.log(c);
console.log({ $$typeof: Symbol('react'), type: function App() {}, props: {} });
console.log('%cHello', 'color: red');
const big = {}; for (let i = 0; i < 1e5; i++) big['k' + i] = { i }; console.log(big);
for (let i = 1; i <= 5000; i++) console.log(i);`);
  const on = (line) => events.filter((e) => e.frames[0].line === line);
  assert.deepEqual(on(2).map((e) => e.text), ['{ x: [Getter] }', '0']);
  assert.equal(on(3)[0].text, '{ self: [Circular] }');
  assert.equal(on(4)[0].text, '<App />');
  assert.equal(on(5)[0].text, 'Hello');
  assert.ok(on(6)[0].text.length <= 4001);
  assert.equal(on(7).at(-1).text, '5000');
  assert.equal(on(7).at(-1).count, 5000);
  assert.ok(on(7).length < 500);
});

test('client: errors, requests and logpoints', async () => {
  const events = await inPage(`
const crash = new Error('boom'); window.on.error({ error: crash }); window.on.error({ error: crash });
window.on.unhandledrejection({ reason: 'text' });
window.fetch('/api/a?x=1', { method: 'post', body: 'q' });
window.fetch('/api/no');
window.__ocnPoint('p1', () => ['n is ', [5]]);
window.__ocnPoint('p2', () => [[missing]]);`);
  const got = events.map((e) => [e.kind, e.level, e.frames?.[0]?.line, e.text.replace(/\d+ms/, 'T')]);
  for (const e of [['error', 'error', 2, 'Error: boom'], ['error', 'error', undefined, 'Uncaught text'], ['network', 'info', 4, 'POST /api/a?x=1 200 T'],
    ['network', 'error', 5, 'GET /api/no 500 T'], ['point', 'log', undefined, 'n is 5'], ['point', 'log', undefined, 'ReferenceError: missing is not defined']]) {
    assert.ok(got.some((g) => JSON.stringify(g) === JSON.stringify(e)), JSON.stringify([e, got]));
  }
  assert.equal(events.length, 6);
  assert.match(events.find((e) => e.text.startsWith('POST')).detail, /Request body:\nq\n\nResponse body:\n\{"n":1\}/);
});

test('logpoints are put before the right statement', () => {
  const { parse } = require('acorn');
  const code = 'function f(a) {\n  const b = a;\n  return g({\n    b });\n}\nclass C { m() {\n  this.x = 1; } }\n';
  const at = (line) => addPoints(code, [{ id: 'p', code: '[1]' }], () => ({ line, column: 0 }), (c) => parse(c, { ecmaVersion: 'latest' }));
  const call = 'globalThis.__ocnPoint?.("p",()=>[1]);';
  assert.equal(at(1), code.replace('const b', call + 'const b'));
  assert.equal(at(3), code.replace('return', call + 'return')); // inside a statement: before it
  assert.equal(at(6), code.replace('this.x', call + 'this.x'));
});

test('source maps work in both directions, also joined ones', () => {
  const { SourceMap } = require('../src/maps');
  const map = { version: 3, sources: ['a.js'], names: [], mappings: 'AAAA;AACA;AAEA' };
  const joined = new SourceMap({ version: 3, sections: [{ offset: { line: 0, column: 0 }, map: { ...map, sources: ['z.js'] } }, { offset: { line: 10, column: 0 }, map }] });
  assert.deepEqual(joined.original(12, 5), { source: 'a.js', line: 3 });
  assert.deepEqual(joined.original(1, 0), { source: 'z.js', line: 1 });
  assert.deepEqual(joined.generated((s) => s === 'a.js', 3), { line: 12, column: 0 });
  assert.equal(joined.generated((s) => s === 'a.js', 2), null);
});

test('client: in Next.js only the Turbopack runtime gets the wrapped eval', async () => {
  const same = async (file) => {
    const events = await inPage('console.log(window.answer);', {
      'http://localhost/setup.js': 'window.realEval = Object.getOwnPropertyDescriptor(window, "eval").get();',
      [file]: 'window.answer = (() => Object.getOwnPropertyDescriptor(window, "eval").get() === window.realEval)();',
    }, 'next');
    return events[0].text;
  };
  assert.equal(await same('http://localhost/_next/static/chunks/turbopack-_0abc._.js'), 'false');
  assert.equal(await same('webpack-internal:///(app-pages-browser)/./node_modules/next/dist/client/dev/hot-reloader/turbopack-hot-reloader-common.js'), 'true');
  assert.equal(await same('http://localhost/_next/static/chunks/main-app.js'), 'true');
});
