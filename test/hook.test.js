'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn, spawnSync } = require('child_process');
const { Reader } = require('../src/reader');
const { toCode } = require('../src/points');

const HOOK = path.join(__dirname, '..', 'src', 'hook.js').replace(/\\/g, '/');

function run(files, { args = [], main = Object.keys(files)[0], control } = {}) {
  // A space in the path on purpose: Windows user names often have one.
  const dir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'ocn test-')));
  const out = path.join(dir, 'out');
  fs.mkdirSync(out);
  for (const [name, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
    fs.writeFileSync(path.join(dir, name), text);
  }
  const hook = path.join(dir, 'the src', 'hook.js').replace(/\\/g, '/');
  fs.cpSync(path.dirname(HOOK), path.dirname(hook), { recursive: true });
  if (control) fs.writeFileSync(path.join(out, 'control.json'), JSON.stringify(control(dir)));
  const p = spawnSync(process.execPath, [...args, path.join(dir, main)], {
    encoding: 'utf8', timeout: 30000, maxBuffer: 64 * 1024 * 1024,
    env: { ...process.env, OCN_DIR: out, NODE_OPTIONS: `--require "${hook}" ` },
  });
  const reader = new Reader(out);
  const events = [];
  for (let e; (e = reader.read()).length;) events.push(...e);
  reader.close();
  fs.rmSync(dir, { recursive: true, force: true });
  return { ...p, events, of: (kind) => events.filter((e) => e.kind === kind), seen: events.filter((e) => e.kind === 'log').map((e) => [path.basename(e.file), e.line, e.text]) };
}

test('value, line and normal output', () => {
  const r = run({ 'a.js': 'const x = 5;\n\nconsole.log("x", x, { a: [1] });\n' });
  assert.deepEqual(r.seen, [['a.js', 3, "x 5 { a: [ 1 ] }"]]);
  assert.equal(r.stdout, 'x 5 { a: [ 1 ] }\n');
  assert.equal(r.status, 0);
});

test('ES modules', () => {
  const r = run({ 'a.mjs': '\nconsole.warn("hi");' });
  assert.deepEqual(r.seen, [['a.mjs', 2, 'hi']]);
  assert.ok(path.isAbsolute(r.events[0].file));
});

test('TypeScript run directly by Node', () => {
  const r = run({ 'a.ts': 'interface A { n: number }\nconst a: A = { n: 1 };\nconsole.log(a);' });
  assert.deepEqual(r.seen, [['a.ts', 3, '{ n: 1 }']]);
});

test('compiled file points back to its source', () => {
  // "a.js" line 1 comes from "src.ts" line 4 (mapping AAGA = +0,+0,+3,+0).
  const map = Buffer.from(JSON.stringify({ version: 3, sources: ['src.ts'], names: [], mappings: 'AAGA' })).toString('base64');
  const r = run({ 'a.js': `console.log(1);\n//# sourceMappingURL=data:application/json;base64,${map}\n`, 'src.ts': '' }, { args: ['--enable-source-maps'] });
  assert.deepEqual(r.seen, [['src.ts', 4, '1']]);
});

test('process.exit and crash keep the last value', () => {
  assert.deepEqual(run({ 'a.js': 'console.log("a"); process.exit(3);' }).seen, [['a.js', 1, 'a']]);
  const r = run({ 'a.js': 'console.log("a");\nthrow new Error("boom");' });
  assert.deepEqual(r.seen, [['a.js', 1, 'a']]);
  assert.match(r.stderr, /boom/);
  assert.deepEqual(r.of('error').map((e) => [e.line, e.text]), [[2, 'Error: boom']]);
  assert.match(r.of('error')[0].detail, /at .*a\.js:2/);
  assert.equal(r.status, 1);
});

test('busy loop: few events, right count and last value', () => {
  const r = run({ 'a.js': 'for (let i = 1; i <= 20000; i++) console.log(i);' });
  const last = r.events.at(-1);
  assert.equal(last.count, 20000);
  assert.equal(last.text, '20000');
  assert.ok(r.events.length < 500, `${r.events.length} events`);
});

test('object is shown as it was when logged', () => {
  const r = run({ 'a.js': 'const o = { n: 0 };\nfor (let i = 0; i < 3; i++) { o.n = i; console.log(o); }\no.n = 99;' });
  assert.equal(r.events.at(-1).text, '{ n: 2 }');
});

test('libraries are left out', () => {
  const r = run({ 'a.js': 'require("lib"); console.log("mine");', 'node_modules/lib/index.js': 'console.log("lib");' });
  assert.deepEqual(r.seen, [['a.js', 1, 'mine']]);
  assert.equal(r.stdout, 'lib\nmine\n');
});

test('odd values do not break the program', () => {
  const r = run({ 'a.js': `
const bad = { [Symbol.for('nodejs.util.inspect.custom')]() { console.log('inner'); return 'custom'; } };
console.log(bad);
console.log();
const c = {}; c.self = c; console.log(c);
console.log('done');` });
  assert.equal(r.status, 0);
  assert.equal(r.events.at(-1).text, 'done');
  assert.ok(r.seen.some((s) => s[2] === 'custom'));
});

test('child programs and workers', () => {
  const r = run({
    'a.js': 'const { Worker } = require("worker_threads");\nrequire("child_process").spawnSync(process.execPath, [__dirname + "/b.js"]);\nnew Worker(__dirname + "/c.js");',
    'b.js': 'console.log("child");', 'c.js': 'console.log("worker");',
  });
  assert.deepEqual(r.seen.map((s) => s[2]).sort(), ['child', 'worker']);
});

test('large output is split and still complete', () => {
  const r = run({ 'a.js': Array.from({ length: 2500 }, (_, i) => `console.log("${i} " + "x".repeat(1900) + "y".repeat(1900));`).join('\n') });
  assert.equal(new Set(r.events.map((e) => e.line)).size, 2500);
});

test('missing folder does not break the program', () => {
  const p = spawnSync(process.execPath, ['-r', HOOK, '-e', 'console.log("ok")'], { encoding: 'utf8', env: { ...process.env, OCN_DIR: path.join(os.tmpdir(), 'ocn-missing') } });
  assert.equal(p.stdout, 'ok\n');
  assert.equal(p.status, 0);
});

test('compiled file on disk is mapped without --enable-source-maps', () => {
  const map = JSON.stringify({ version: 3, sources: ['../src/a.ts'], names: [], mappings: 'AAGA' });
  const r = run({ 'dist/a.js': 'console.log(1);\n//# sourceMappingURL=a.js.map\n', 'dist/a.js.map': map, 'src/a.ts': '\n\n\nconsole.log(1);' });
  assert.deepEqual(r.seen, [['a.ts', 4, '1']]);
});

test('console.table, dir and timeEnd', () => {
  const r = run({ 'a.js': 'console.table([{ a: 1 }]);\nconsole.dir({ b: 2 });\nconsole.time("t");\nconsole.timeEnd("t");' });
  assert.deepEqual(r.seen.map((s) => s[1]), [1, 2, 4]);
  assert.match(r.seen[2][2], /^t: .*ms$/);
});

test('rejected promises, thrown values and logged errors', () => {
  const r = run({ 'a.js': 'function f() {\n  throw new TypeError("bad");\n}\nPromise.resolve().then(f);' });
  assert.deepEqual(r.of('error').map((e) => [e.line, e.text]), [[2, 'TypeError: bad']]);
  assert.equal(r.status, 1);
  const t = run({ 'a.js': 'throw 5;' });
  assert.deepEqual(t.of('error').map((e) => [e.file, e.text]), [['', 'Uncaught 5']]);
  const lib = run({ 'a.js': 'try {\n  null.x;\n} catch (e) { require("lib")(e); }', 'node_modules/lib/index.js': 'module.exports = (e) => console.error("caught", e);' });
  assert.deepEqual(lib.of('error').map((e) => e.line), [2]);
});

test('fetch and http requests', () => {
  const r = run({ 'a.js': `const http = require('http');
const server = http.createServer((q, s) => { s.statusCode = q.url === '/no' ? 404 : 200; s.setHeader('Content-Type', 'application/json'); s.end('{"ok":1}'); });
server.listen(0, '127.0.0.1', async () => {
  const base = 'http://127.0.0.1:' + server.address().port;
  const body = await (await fetch(base + '/a', { method: 'POST', body: 'hello' })).text();
  await fetch(base + '/no');
  await fetch('http://127.0.0.1:59999/').catch(() => {});
  http.get(base + '/h', (s) => { s.resume(); s.on('end', () => setTimeout(() => { console.log(body); server.close(); }, 50)); });
});` });
  assert.equal(r.status, 0, r.stderr);
  const got = r.of('network').sort((a, b) => a.line - b.line).map((e) => [e.line, e.level, e.text.replace(/:\d{4,}/, '').replace(/\d+ms/, 'T')]);
  assert.deepEqual(got, [
    [5, 'info', 'POST http://127.0.0.1/a 200 T'], [6, 'error', 'GET http://127.0.0.1/no 404 T'],
    [7, 'error', 'GET http://127.0.0.1/ failed: ECONNREFUSED T'], [8, 'info', 'GET http://127.0.0.1/h 200 T'],
  ]);
  assert.match(r.of('network')[0].detail, /Request body:\nhello\n\nResponse body:\n\{"ok":1\}/);
  assert.deepEqual(r.seen.map((s) => s[2]), ['{"ok":1}']); // the program still gets its body
});

const point = (file, line, message) => (dir) => ({ coverage: false, points: [{ id: 'p', file: path.join(dir, file), line, code: toCode(message) }] });

test('logpoints, also with "debugger" in the code', () => {
  const text = 'function f(n) {\n  const twice = n * 2;\n  return twice;\n}\ndebugger;\nfor (let i = 1; i < 4; i++) f(i);\n';
  for (const name of ['a.js', 'a.mjs']) {
    const r = run({ [name]: text }, { control: point(name, 3, 'n={n} {{ twice }}') });
    assert.equal(r.status, 0, r.stderr);
    assert.deepEqual(r.of('point').map((e) => [path.basename(e.file), e.line, e.text]), [1, 2, 3].map((n) => [name, 3, `n=${n} { twice: ${n * 2} }`]));
  }
  const bad = run({ 'a.js': 'let a = 1;\na++;\n' }, { control: point('a.js', 2, '{missing.x}') });
  assert.match(bad.of('point')[0].text, /ReferenceError: missing is not defined/);
  const ts = run({ 'a.ts': 'const a: number = 4;\nif (a) {\n  a.toFixed();\n}' }, { control: point('a.ts', 3, '{a}') });
  assert.deepEqual(ts.of('point').map((e) => [e.line, e.text]), [[3, '4']]);
});

test('logpoint in a compiled file', () => {
  const map = JSON.stringify({ version: 3, sources: ['a.ts'], names: [], mappings: 'AAAA;AAGA' });
  const files = { 'a.js': 'const n = 1;\nn.toFixed();\n//# sourceMappingURL=a.js.map', 'a.js.map': map, 'a.ts': 'const n: number = 1;\n\n\nn.toFixed();' };
  assert.deepEqual(run(files, { control: point('a.ts', 4, '{n}') }).of('point').map((e) => [path.basename(e.file), e.line, e.text]), [['a.ts', 4, '1']]);
});

test('logpoint added while the program runs', async () => {
  const dir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'ocn test-')));
  const file = path.join(dir, 'a.js');
  fs.writeFileSync(file, 'let n = 0;\nsetInterval(() => {\n  n++;\n}, 20);\n');
  const p = spawn(process.execPath, [file], { env: { ...process.env, OCN_DIR: dir, NODE_OPTIONS: `--require "${HOOK}"` } });
  const exited = new Promise((r) => p.on('exit', r));
  const reader = new Reader(dir);
  try {
    await new Promise((r) => setTimeout(r, 400));
    assert.equal(reader.read().length, 0);
    fs.writeFileSync(path.join(dir, 'control.json'), JSON.stringify({ points: [{ id: 'p', file, line: 3, code: toCode('{n}') }] }));
    let events = [];
    for (let i = 0; i < 40 && !events.length; i++) { await new Promise((r) => setTimeout(r, 100)); events = reader.read(); }
    assert.match(events[0].text, /^\d+$/);
  } finally { p.kill(); await exited; reader.close(); fs.rmSync(dir, { recursive: true, force: true }); }
});

test('code coverage', () => {
  const r = run({ 'a.js': '// comment\nfunction no() {\n  return 1;\n}\nconst x = 2;\nif (x > 5) {\n  no();\n}\nx > 5 ? no() : console.log(x);\n' }, { control: () => ({ points: [], coverage: true }) });
  const { covered, partial, uncovered } = r.of('coverage').at(-1);
  assert.deepEqual({ covered, partial, uncovered }, { covered: [5, 6], partial: [9], uncovered: [2, 3, 7] });
});

test('logpoint messages', () => {
  assert.equal(toCode('a {b} c'), '["a ",[(b\n)]," c"]');
  assert.equal(toCode('plain'), '["plain"]');
  assert.throws(() => toCode('{a b}'));
});

test('code compiled in memory under its own name (tsx)', () => {
  // The running code has two lines less than the file: line 1 comes from line 3.
  const map = Buffer.from(JSON.stringify({ version: 3, sources: ['a.js'], names: [], mappings: 'AAEA;AACA' })).toString('base64');
  const r = run({
    'main.js': `process.setSourceMapsEnabled(true);
require('module').registerHooks({ load: (url, c, next) => (url.endsWith('/a.js')
  ? { format: 'commonjs', shortCircuit: true, source: 'console.log("x");\\nthrow new Error("late");\\n//# sourceMappingURL=data:application/json;base64,${map}' } : next(url, c)) });
require('./a.js');`,
    'a.js': '// one\n// two\nconsole.log("x");\nthrow new Error("late");\n',
  }, { control: () => ({ points: [], coverage: true }) });
  assert.deepEqual(r.seen, [['a.js', 3, 'x']]);
  assert.deepEqual(r.of('error').map((e) => [path.basename(e.file), e.line]), [['a.js', 4]]);
  assert.ok(!r.of('coverage').some((e) => path.basename(e.file) === 'a.js'));
});
