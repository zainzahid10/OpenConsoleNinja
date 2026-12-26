'use strict';
// Loaded into the user's Node program through NODE_OPTIONS=--require.
// It must never break that program, so everything here fails silently.
(() => {
  const dir = process.env.OCN_DIR;
  if (!dir || globalThis[Symbol.for('ocn.hook')]) return;
  globalThis[Symbol.for('ocn.hook')] = true;

  const fs = require('fs');
  const path = require('path');
  const util = require('util');
  const { fileURLToPath } = require('url');
  const { findSourceMap } = require('module');
  const { threadId } = require('worker_threads');
  const { mapOf, evalMapOf, openMap, locate, LIBRARY } = require('./maps.js');

  const GAP_MS = 100; // per line: at most BURST values in this window
  const BURST = 20;
  const MAX_TEXT = 4000;
  const MAX_FILE = 5 * 1024 * 1024;
  const run = `${process.pid}-${threadId}-${Date.now()}`;
  const cwd = process.cwd();

  let fd = null;
  let part = 0;
  let written = 0;
  let busy = false;
  const sites = new Map();
  const reported = new WeakSet(); // errors already shown

  // Synchronous on purpose: values survive process.exit() and crashes.
  function send(event) {
    if (fd === null || written > MAX_FILE) {
      if (fd !== null) fs.closeSync(fd);
      fd = fs.openSync(path.join(dir, `${run}-${String(part++).padStart(6, '0')}.jsonl`), 'a', 0o600);
      written = 0;
    }
    written += fs.writeSync(fd, JSON.stringify(event) + '\n');
  }

  const cut = (text) => (text.length > MAX_TEXT ? text.slice(0, MAX_TEXT) + '…' : text);
  // Written out at once: an object may have changed by the time it is sent.
  const INSPECT = { depth: 3, maxArrayLength: 50, maxStringLength: 2000 };
  const format = (args) => cut(util.formatWithOptions(INSPECT, ...args));

  function guarded(fn) {
    if (busy) return undefined; // a value's own inspect code may call console.log
    busy = true;
    try { return fn(); } catch { return undefined; /* never disturb the program */ } finally { busy = false; }
  }

  // ---- Where in the user's code did this happen? ----

  const sameFile = process.platform === 'win32' ? (a, b) => a.toLowerCase() === b.toLowerCase() : (a, b) => a === b;

  function toUserCode(file, line, column) {
    if (!file || file.startsWith('node:')) return null;
    if (file.startsWith('webpack-internal:')) { // Next.js with webpack runs modules through eval()
      if (file.includes('node_modules')) return null;
      const hit = evalMapOf(file, Object.keys(require.cache).filter((f) => !LIBRARY.test(f)))?.original(line - 1, column - 1);
      const original = hit && locate(hit.source, cwd, [cwd]);
      return original ? { file: original, line: hit.line + 1 } : null;
    }
    if (file.startsWith('file:')) file = fileURLToPath(file.split('?')[0]);
    if (!path.isAbsolute(file) || LIBRARY.test(file) || path.dirname(file) === __dirname) return null;
    const live = findSourceMap(file)?.findEntry(line - 1, column - 1);
    const hit = live?.originalSource ? { source: live.originalSource, line: live.originalLine } : mapOf(file)?.original(line - 1, column - 1);
    if (!hit) return { file, line };
    const original = locate(hit.source, path.dirname(file), [cwd]);
    if (original) return { file: original, line: hit.line + 1 };
    // A bundle can hold library code, whose map says so.
    return hit.source.includes('node_modules') ? null : { file, line };
  }

  function stack(below) {
    const { prepareStackTrace, stackTraceLimit } = Error;
    const holder = {};
    try {
      Error.stackTraceLimit = 40;
      Error.prepareStackTrace = (_, frames) => frames;
      Error.captureStackTrace(holder, below);
      return holder.stack || [];
    } finally {
      Error.prepareStackTrace = prepareStackTrace;
      Error.stackTraceLimit = stackTraceLimit;
    }
  }
  const place = (f) => (f ? toUserCode(f.getScriptNameOrSourceURL(), f.getLineNumber(), f.getColumnNumber()) : null);

  // Frameworks wrap console.* again, so the caller is whoever comes after the
  // last such wrapper.
  function consoleCaller(below) {
    const frames = stack(below);
    return place(frames[frames.findLastIndex((f) => String(f).startsWith('console.')) + 1]);
  }

  function firstUserFrame(below) {
    for (const f of stack(below)) { const at = place(f); if (at) return at; }
    return null;
  }

  function errorPlace(error) {
    for (const row of String(error.stack).split('\n')) {
      const m = /((?:webpack-internal:|file:\/\/\/|[A-Za-z]:[\\/]|\/).*?):(\d+)(?::(\d+))?\)?$/.exec(row);
      const at = m && toUserCode(m[1], +m[2], +(m[3] || 1));
      if (!at) continue;
      // With source maps on, Node has already put original lines in the text.
      // Tools like tsx keep the file name, so mapping again would be wrong.
      const file = m[1].startsWith('file:') ? fileURLToPath(m[1].split('?')[0]) : m[1];
      return process.sourceMapsEnabled && sameFile(file, at.file) ? { file: at.file, line: +m[2] } : at;
    }
    return null;
  }

  // ---- Sending ----

  function flush(site) {
    clearTimeout(site.timer);
    site.timer = null;
    const last = site.last;
    site.last = null;
    send({ run, pid: process.pid, ...last, count: site.count });
  }

  function record(kind, level, at, text, detail) {
    const key = `${kind}:${at && at.file}:${at && at.line}`;
    let site = sites.get(key);
    if (!site) sites.set(key, (site = { count: 0, since: 0, sent: 0, timer: null, last: null }));
    const now = Date.now();
    if (now - site.since >= GAP_MS) { site.since = now; site.sent = 0; }
    site.count++;
    site.last = { kind, level, file: at ? at.file : '', line: at ? at.line : 0, text, detail, time: now };
    if (site.sent++ < BURST) flush(site);
    else site.timer ??= setTimeout(() => guarded(() => site.last && flush(site)), GAP_MS).unref();
  }

  function recordError(error) {
    const isObject = error !== null && typeof error === 'object';
    if (isObject && reported.has(error)) return;
    if (isObject) reported.add(error);
    if (!util.types.isNativeError(error)) return record('error', 'error', null, 'Uncaught ' + format([error]));
    record('error', 'error', errorPlace(error), cut(`${error.name}: ${error.message}`), format([error]));
  }

  // ---- console.* ----

  for (const level of ['log', 'info', 'debug', 'warn', 'error']) {
    const original = console[level];
    console[level] = function wrapper(...args) {
      guarded(() => {
        const at = consoleCaller(wrapper);
        if (at) return record('log', level, at, format(args));
        // Frameworks catch the user's errors and print them.
        const error = level === 'error' && args.find((a) => util.types.isNativeError(a));
        if (error && errorPlace(error)) recordError(error);
      });
      return original.apply(this, args);
    };
  }

  const { dir: originalDir } = console;
  console.dir = function wrapper(value) {
    guarded(() => { const at = consoleCaller(wrapper); if (at) record('log', 'log', at, format([value])); });
    return originalDir.apply(this, arguments);
  };

  // ---- Errors (only watched: the program still ends as it would) ----

  process.on('uncaughtExceptionMonitor', (error) => guarded(() => recordError(error)));

  // ---- Network ----

  const name = (url) => cut(String(url)).slice(0, 300);
  const isText = (type) => /json|text|xml|javascript|urlencoded/i.test(type || '') && !/event-stream/i.test(type);

  async function readSome(response) {
    if (!isText(response.headers.get('content-type')) || !response.body) return '';
    const reader = response.clone().body.getReader();
    const decoder = new TextDecoder();
    let text = '';
    while (text.length < 2000) {
      const { done, value } = await reader.read();
      if (done) return text;
      text += decoder.decode(value, { stream: true });
    }
    reader.cancel().catch(() => {});
    return text.slice(0, 2000) + '…';
  }

  function recordRequest(at, method, url, started, status, sent, received) {
    const ms = Date.now() - started;
    const ok = typeof status === 'number' && status < 400;
    const detail = [`${method} ${url}`, sent && `Request body:\n${sent}`, received && `Response body:\n${received}`].filter(Boolean).join('\n\n');
    record('network', ok ? 'info' : 'error', at, `${method} ${name(url)} ${status} ${ms}ms`, cut(detail));
  }

  if (typeof globalThis.fetch === 'function') {
    const original = globalThis.fetch;
    globalThis.fetch = function fetch(input, init) {
      const at = guarded(() => firstUserFrame(fetch));
      const result = original.apply(this, arguments);
      if (!at) return result;
      const started = Date.now();
      const isRequest = typeof input === 'object' && input !== null && 'url' in input;
      const method = String((init && init.method) || (isRequest && input.method) || 'GET').toUpperCase();
      const url = isRequest ? input.url : String(input);
      const sent = init && typeof init.body === 'string' ? init.body.slice(0, 2000) : '';
      result.then(async (response) => {
        const text = await readSome(response).catch(() => '');
        guarded(() => recordRequest(at, method, url, started, response.status, sent, text));
      }, (error) => guarded(() => recordRequest(at, method, url, started, `failed: ${(error && (error.cause?.code || error.message)) || error}`, sent)));
      return result;
    };
  }

  guarded(() => {
    const channel = require('diagnostics_channel');
    const requests = new WeakMap();
    channel.subscribe('http.client.request.created', ({ request }) => guarded(() => {
      const at = firstUserFrame();
      if (at) requests.set(request, { at, started: Date.now(), url: `${request.protocol}//${request.getHeader('host') || request.host}${request.path}` });
    }));
    const finish = (request, status) => guarded(() => {
      const r = requests.get(request);
      if (r && requests.delete(request)) recordRequest(r.at, request.method, r.url, r.started, status);
    });
    channel.subscribe('http.client.response.finish', ({ request, response }) => finish(request, response.statusCode));
    channel.subscribe('http.client.request.error', ({ request, error }) => finish(request, `failed: ${error.code || error.message}`));
  });

  // ---- Logpoints and coverage, set from the editor through control.json ----

  let control = { points: [], coverage: false };
  let web = null;
  let session = null;
  const scripts = [];
  let set = []; // breakpoint ids

  const connect = () => {
    if (session) return session;
    session = new (require('inspector').Session)();
    session.connect();
    return session;
  };
  globalThis[Symbol.for('ocn.point')] = (id, get) => guarded(() => {
    const point = control.points.find((p) => p.id === id);
    if (!point) return;
    let text;
    try { text = get().map((p) => (typeof p === 'string' ? p : format(p))).join(''); } catch (e) { text = String(e); }
    record('point', 'log', point, text);
  });

  // A logpoint is a breakpoint whose condition records the values and then
  // answers "false", so the program never stops.
  function setPoints(script) {
    for (const point of control.points) {
      let at = null;
      if (script.map) {
        at = script.map.generated((s) => s && s.includes(path.basename(point.file)) && sameFile(locate(s, path.dirname(script.file), [cwd]) || '', point.file), point.line - 1);
      } else if (sameFile(script.file, point.file)) at = { line: point.line - 1 };
      if (!at) continue;
      session.post('Debugger.setBreakpoint', {
        location: { scriptId: script.id, lineNumber: at.line, columnNumber: at.column },
        condition: `globalThis[Symbol.for("ocn.point")](${JSON.stringify(point.id)},()=>${point.code}),false`,
      }, (error, r) => { if (!error) set.push(r.breakpointId); });
    }
  }

  function usePoints() {
    if (!session && !control.points.length) return;
    if (!scripts.started) {
      scripts.started = true;
      connect().on('Debugger.scriptParsed', ({ params }) => {
        try {
          const webpack = params.url.startsWith('webpack-internal:');
          if (!(webpack || params.url.startsWith('file:')) || LIBRARY.test(params.url)) return;
          const script = { id: params.scriptId, file: webpack ? path.join(cwd, 'x') : fileURLToPath(params.url.split('?')[0]), map: null };
          if (params.sourceMapURL) try { script.map = openMap(params.sourceMapURL, script.file); } catch { /* use it as it is */ }
          scripts.push(script);
          setPoints(script);
        } catch { /* leave this script alone */ }
      });
      session.post('Debugger.enable');
      return;
    }
    for (const breakpointId of set) session.post('Debugger.removeBreakpoint', { breakpointId });
    set = [];
    scripts.forEach(setPoints);
  }

  let coverage = null;
  function startCoverage() {
    coverage = require('./coverage.js').start(connect(), (file, lines) => send({ run, pid: process.pid, kind: 'coverage', file, ...lines }));
    setInterval(() => guarded(coverage), 1000).unref();
  }

  let seen = 0;
  function readControl() {
    const file = path.join(dir, 'control.json');
    let time;
    try { time = fs.statSync(file).mtimeMs; } catch { return; }
    if (time === seen) return;
    seen = time;
    control = JSON.parse(fs.readFileSync(file, 'utf8'));
    usePoints();
    if (web) web.points(control.points);
  }

  guarded(readControl);
  if (control.coverage) guarded(startCoverage); // must begin before the program's own code
  setInterval(() => guarded(readControl), 500).unref();

  // ---- Vite and Next.js also pass on what happens in the browser ----

  guarded(() => {
    const { serverKind, start } = require('./web.js');
    const kind = serverKind(process.argv);
    if (!kind) return;
    const given = process.argv.slice(2).filter((a) => !a.startsWith('-')).map((a) => path.resolve(cwd, a));
    web = start({ kind, send, run, roots: [...given, cwd], script: process.argv[1] });
    web.points(control.points);
  });

  process.on('exit', () => guarded(() => {
    for (const site of sites.values()) if (site.last) flush(site);
    if (coverage) coverage();
  }));
})();
