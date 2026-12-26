// Runs in the browser, before the page's own code. Served by web.js.
(() => {
  'use strict';
  const me = document.currentScript;
  me.remove(); // frameworks compare the page with what they rendered
  if (window.__ocnPoint) return;

  const GAP_MS = 100; // per line: at most BURST values in this window
  const BURST = 20;
  const MAX_TEXT = 4000;
  const MAX_NODES = 400; // stop early on huge objects such as window
  const LIBRARY = /node_modules|\/@vite\/|\/@react-refresh|\/__ocn\/|next_dist_|(\[|%5B)turbopack/i;
  const self = me.src;
  const token = new URL(self).searchParams.get('k');
  const page = Math.random().toString(36).slice(2);
  const { fetch, setTimeout, clearTimeout, WebSocket, XMLHttpRequest: XHR } = window;
  const sites = new Map();
  const maps = new Map(); // script url -> source map, once it has arrived
  const latest = new Map(); // script url -> newest hot-reloaded version of it
  const versions = new Map(); // module path -> newest hot-reload time (Vite)
  const reported = new WeakSet(); // errors already shown
  const timers = new Map(); // console.time labels
  let queue = [];
  let newMaps = {};
  let timer = null;
  let busy = false;

  function guarded(fn) {
    if (busy) return undefined;
    busy = true;
    try { return fn(); } catch { return undefined; /* never disturb the page */ } finally { busy = false; }
  }

  function format(args) {
    let nodes = 0;
    const quote = (s) => `'${s.replace(/\\/g, '\\\\').replace(/'/g, "\\'").replace(/\n/g, '\\n')}'`;
    const key = (k) => (typeof k === 'symbol' ? `[${String(k)}]` : /^[\w$]+$/.test(k) ? k : quote(k));

    function show(v, depth, seen) {
      if (typeof v === 'string') return quote(v.length > 2000 ? v.slice(0, 2000) + '…' : v);
      if (typeof v === 'bigint') return `${v}n`;
      if (Object.is(v, -0)) return '-0';
      if (typeof v === 'function') return /^class\b/.test(Function.prototype.toString.call(v)) ? `[class ${v.name}]` : `[Function: ${v.name || 'anonymous'}]`;
      if (v === null || typeof v !== 'object') return String(v);
      if (v instanceof Error) return v.stack && v.stack.includes(v.message) ? v.stack : `${v.name}: ${v.message}`;
      if (v instanceof Date) return isNaN(v) ? 'Invalid Date' : v.toISOString();
      if (v instanceof RegExp) return String(v);
      if (v instanceof Element) return `<${v.localName}${v.id ? '#' + v.id : ''}${[...v.classList].map((c) => '.' + c).join('')}>`;
      if (typeof v.$$typeof === 'symbol' && 'type' in v && 'props' in v) {
        const t = v.type;
        return `<${typeof t === 'string' ? t : (t && (t.displayName || t.name)) || 'Component'} />`;
      }
      if (seen.includes(v)) return '[Circular]';
      const proto = Object.getPrototypeOf(v);
      const name = proto === null ? '[null]' : (proto.constructor && proto.constructor.name) || 'Object';
      if (depth > 3 || ++nodes > MAX_NODES) return Array.isArray(v) ? '[Array]' : `[${name}]`;

      const next = [...seen, v];
      const list = (items, one) => {
        const out = [];
        for (const item of items) {
          if (out.length === 50 || nodes > MAX_NODES) { out.push('…'); break; }
          out.push(one(item));
        }
        return out;
      };
      const wrap = (parts, open, close) => {
        if (!parts.length) return open + close;
        const flat = `${open} ${parts.join(', ')} ${close}`;
        if (flat.length <= 72 && !flat.includes('\n')) return flat;
        return `${open}\n${parts.join(',\n').replace(/^/gm, '  ')}\n${close}`;
      };
      if (Array.isArray(v) || ArrayBuffer.isView(v) && v.length !== undefined) {
        return (Array.isArray(v) ? '' : `${name}(${v.length}) `) + wrap(list(v, (x) => show(x, depth + 1, next)), '[', ']');
      }
      if (v instanceof Map) return `Map(${v.size}) ` + wrap(list(v, ([k, x]) => `${show(k, depth + 1, next)} => ${show(x, depth + 1, next)}`), '{', '}');
      if (v instanceof Set) return `Set(${v.size}) ` + wrap(list(v, (x) => show(x, depth + 1, next)), '{', '}');
      const keys = Reflect.ownKeys(v).filter((k) => Object.prototype.propertyIsEnumerable.call(v, k));
      const body = wrap(list(keys, (k) => {
        const d = Object.getOwnPropertyDescriptor(v, k);
        // Never run a getter: just looking must not change the app.
        return `${key(k)}: ${d && 'value' in d ? show(d.value, depth + 1, next) : '[Getter]'}`;
      }), '{', '}');
      return name === 'Object' ? body : `${name} ${body}`;
    }

    const rest = [...args];
    let text = '';
    if (typeof rest[0] === 'string' && rest.length > 1) {
      text = rest.shift().replace(/%([sdifoOc%])/g, (all, kind) => {
        if (kind === '%') return '%';
        if (!rest.length) return all;
        const v = rest.shift();
        if (kind === 'c') return ''; // styling only
        if (kind === 's') return typeof v === 'object' && v !== null ? show(v, 1, []) : String(v);
        if (kind === 'd') return String(typeof v === 'object' ? NaN : Number(v));
        if (kind === 'i') return String(parseInt(v, 10));
        if (kind === 'f') return String(parseFloat(v));
        return show(v, 0, []);
      });
      if (rest.length) text += ' ';
    }
    text += rest.map((v) => (typeof v === 'string' ? v : show(v, 0, []))).join(' ');
    return text.length > MAX_TEXT ? text.slice(0, MAX_TEXT) + '…' : text;
  }

  // ---- Where did this happen? ----

  function frame(row) {
    const m = /((?:https?|webpack-internal):\S+):(\d+):(\d+)\)?$/.exec(row.trim());
    return m && { url: latest.get(m[1]) || m[1], line: +m[2], column: +m[3] };
  }
  const frames = (stack) => String(stack).split('\n').map(frame).filter((f) => f && !LIBRARY.test(f.url)).slice(0, 8);

  // The place that logged. Vite, Next.js and some libraries wrap console.*
  // too, so everything up to the last wrapper is passed over.
  function callSite(stack) {
    const rows = stack.split('\n').filter((r) => !/\/(__ocn|@vite)\//.test(r) && !/^\w*Error\b/.test(r));
    const at = frame(rows[rows.findLastIndex((r) => /^\s*at console\./.test(r)) + 1] || '');
    return at && !LIBRARY.test(at.url) ? at : null;
  }

  // ---- Source maps ----

  function haveMap(url, map) {
    for (const m of map ? [map, ...(map.sections || []).map((s) => s.map)] : []) delete m.sourcesContent;
    maps.set(url, map);
    newMaps[url] = map;
    schedule();
  }

  function readMap(code) {
    const at = code.lastIndexOf('sourceMappingURL=data:application/json');
    if (at < 0) return null;
    const bytes = Uint8Array.from(atob(/base64,([\w+/=]+)/.exec(code.slice(at))[1]), (c) => c.charCodeAt(0));
    return JSON.parse(new TextDecoder().decode(bytes));
  }

  // The browser already has this file, so this reads its cached copy. That
  // copy is the exact version that is running, even after later edits.
  async function loadMap(url) {
    maps.set(url, undefined);
    let map = null;
    try {
      const code = await (await fetch(url, { cache: 'force-cache' })).text();
      map = readMap(code);
      const link = !map && /\/\/# sourceMappingURL=(\S+)\s*$/.exec(code);
      if (link) map = await (await fetch(new URL(link[1], url))).json();
    } catch { return maps.delete(url); } // try again with the next value
    haveMap(url, map);
  }

  function needMap(url) {
    if (maps.has(url)) return;
    if (url.startsWith('http')) loadMap(url);
    else haveMap(url, webpackMap(url));
  }

  let edition = 0;
  function newVersion(url, map) {
    const key = `${url}#${++edition}`;
    latest.set(url, key);
    haveMap(key, map);
  }

  // Next.js with webpack: every module is a function around eval("...").
  const PRE = 'webpack-internal:///';
  function webpackMap(url) {
    for (const [, modules] of window.webpackChunk_N_E || []) {
      const module = modules[url.slice(PRE.length)];
      if (module) return readMap(String(module));
    }
    return null;
  }

  if (me.dataset.kind === 'next') {
    let update;
    Object.defineProperty(window, 'webpackHotUpdate_N_E', {
      configurable: true,
      get: () => update && function (chunk, modules, ...rest) {
        try { for (const id in modules) newVersion(PRE + id, readMap(String(modules[id]))); } catch { /* old lines stay */ }
        return update.call(this, chunk, modules, ...rest);
      },
      set: (f) => { update = f; },
    });
    // Next.js with Turbopack: hot-reloaded modules go through eval(). Only its
    // own runtime gets the wrapper; a replaced eval works differently.
    const { eval: original } = window;
    const wrapped = (code) => {
      try {
        const url = /\n\/\/# sourceURL=(.*)/.exec(code);
        if (url) newVersion(url[1].trim(), readMap(code));
      } catch { /* old lines stay */ }
      return original(code);
    };
    let current = original;
    Object.defineProperty(window, 'eval', {
      configurable: true,
      // In webpack apps this must stay the real eval: their modules need it.
      get: () => (current === original && !window.webpackChunk_N_E
        && /\(?https?:\/\/\S+\/_next\/static\/chunks\/turbopack-[^/\s]*\.js[^/\s]*$/.test(String(new Error().stack).split('\n')[2]) ? wrapped : current),
      set: (f) => { current = f; },
    });
    // Next.js overwrites its map files after an edit, so take them early.
    window.addEventListener('load', () => {
      for (const { src } of document.scripts) if (/\/chunks\/.*\.js/.test(src) && !LIBRARY.test(src) && !/polyfills|webpack|main-app|app-pages-internals|turbopack-/.test(src)) needMap(src);
    });
  }

  // ---- Sending ----

  function send(leaving) {
    timer = null;
    const ready = [];
    const waiting = [];
    for (const e of queue) ((e.frames || []).some((f) => maps.has(f.url) && maps.get(f.url) === undefined) ? waiting : ready).push(e);
    queue = waiting;
    if (!ready.length) return;
    const body = JSON.stringify({ page, maps: newMaps, events: ready });
    newMaps = {};
    const url = new URL(`log?k=${token}`, self).href;
    // keepalive allows only 64 KB, so use it just for the last message.
    fetch(url, { method: 'POST', body, keepalive: leaving === true && body.length < 60000 }).catch(() => {});
  }
  function schedule() { timer ??= setTimeout(send, 20); }

  function flush(site) {
    clearTimeout(site.timer);
    site.timer = null;
    if (queue.length > 1000) queue.shift(); // the server is gone
    queue.push({ ...site.last, count: site.count });
    site.last = null;
    schedule();
  }

  const cut = (text) => (text.length > MAX_TEXT ? text.slice(0, MAX_TEXT) + '…' : text);

  function record(key, event) {
    for (const f of event.frames || []) needMap(f.url);
    let site = sites.get(key);
    if (!site) sites.set(key, (site = { count: 0, since: 0, sent: 0, timer: null, last: null }));
    const now = Date.now();
    if (now - site.since >= GAP_MS) { site.since = now; site.sent = 0; }
    site.count++;
    site.last = { ...event, time: now };
    if (site.sent++ < BURST) flush(site);
    else site.timer ??= setTimeout(() => site.last && flush(site), GAP_MS);
  }

  function recordLog(level, stack, text) {
    const at = callSite(stack);
    if (!at) return false;
    if (at.url.startsWith('http')) {
      const { pathname, searchParams } = new URL(at.url);
      const time = +searchParams.get('t') || 0;
      if (time < (versions.get(pathname) || 0)) return true; // old code after a hot reload
      versions.set(pathname, time);
    }
    record(`log:${at.url}:${at.line}:${at.column}`, { kind: 'log', level, frames: [at], text: text() });
    return true;
  }

  function recordError(error) {
    const isObject = error !== null && typeof error === 'object';
    if (isObject && reported.has(error)) return;
    if (isObject) reported.add(error);
    const isError = error instanceof Error;
    const at = isError ? frames(error.stack) : [];
    const text = isError ? cut(`${error.name}: ${error.message}`) : 'Uncaught ' + format([error]);
    record(`error:${at[0] && at[0].url}:${at[0] && at[0].line}`, { kind: 'error', level: 'error', frames: at, text, detail: format([error]) });
  }

  // ---- console.* ----

  const wrap = (name, level, text) => {
    const original = console[name];
    if (!original) return;
    console[name] = function (...args) {
      guarded(() => {
        if (recordLog(level, new Error().stack, () => text(args))) return;
        // Frameworks catch the user's errors and print them.
        const error = name === 'error' && args.find((a) => a instanceof Error);
        if (error) recordError(error);
      });
      return original.apply(this, args);
    };
  };
  for (const level of ['log', 'info', 'debug', 'warn', 'error']) wrap(level, level, format);
  wrap('table', 'log', (args) => format(args.slice(0, 1)));
  wrap('dir', 'log', (args) => format(args.slice(0, 1)));
  const elapsed = ([label = 'default', ...rest]) => format([`${label}: ${(performance.now() - timers.get(String(label))).toFixed(2)}ms`, ...rest]);
  wrap('timeLog', 'log', elapsed);
  wrap('timeEnd', 'log', elapsed);
  const { time } = console;
  if (time) console.time = function (label = 'default') { timers.set(String(label), performance.now()); return time.apply(this, arguments); };

  // ---- Errors ----

  window.addEventListener('error', (e) => { if (e.error != null) guarded(() => recordError(e.error)); });
  window.addEventListener('unhandledrejection', (e) => guarded(() => recordError(e.reason)));

  // ---- Network ----

  function recordRequest(at, method, url, started, status, sent, received) {
    const ms = Math.round(performance.now() - started);
    const ok = typeof status === 'number' && status < 400;
    const full = new URL(url, location.href);
    const short = (full.origin === location.origin ? full.pathname + full.search : full.href).slice(0, 300);
    const detail = [`${method} ${full.href}`, sent && `Request body:\n${sent}`, received && `Response body:\n${received}`].filter(Boolean).join('\n\n');
    record(`network:${at[0].url}:${at[0].line}`, { kind: 'network', level: ok ? 'info' : 'error', frames: at, text: `${method} ${short} ${status} ${ms}ms`, detail: cut(detail) });
  }
  const isText = (type) => /json|text|xml|javascript/i.test(type || '') && !/event-stream|x-component/i.test(type);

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

  window.fetch = function (input, init) {
    const at = guarded(() => frames(new Error().stack)) || [];
    const result = fetch.apply(this === undefined ? window : this, arguments);
    if (!at.length) return result;
    const started = performance.now();
    const isRequest = typeof input === 'object' && input !== null && 'url' in input;
    const method = String((init && init.method) || (isRequest && input.method) || 'GET').toUpperCase();
    const url = isRequest ? input.url : String(input);
    const sent = init && typeof init.body === 'string' ? init.body.slice(0, 2000) : '';
    result.then(async (response) => {
      const text = await readSome(response).catch(() => '');
      guarded(() => recordRequest(at, method, url, started, response.status, sent, text));
    }, (error) => guarded(() => recordRequest(at, method, url, started, `failed: ${(error && error.message) || error}`, sent)));
    return result;
  };

  if (XHR) {
    const { open, send: sendRequest } = XHR.prototype;
    const requests = new WeakMap();
    XHR.prototype.open = function (method, url) { requests.set(this, { method: String(method).toUpperCase(), url: String(url) }); return open.apply(this, arguments); };
    XHR.prototype.send = function (body) {
      guarded(() => {
        const r = requests.get(this);
        const at = frames(new Error().stack); // often a library such as axios, called by the user's code
        if (!r || !at.length) return;
        const started = performance.now();
        this.addEventListener('loadend', () => guarded(() => recordRequest(at, r.method, r.url, started, this.status || 'failed',
          typeof body === 'string' ? body.slice(0, 2000) : '', !this.responseType && isText(this.getResponseHeader('content-type')) ? this.responseText.slice(0, 2000) : '')));
      });
      return sendRequest.apply(this, arguments);
    };
  }

  // ---- Logpoints: web.js puts calls to this into the code ----

  window.__ocnPoint = (id, get) => guarded(() => {
    let text;
    try { text = get().map((p) => (typeof p === 'string' ? p : format(p))).join(''); } catch (e) { text = String(e); }
    record('point:' + id, { kind: 'point', level: 'log', id, text });
  });

  if (WebSocket) {
    const url = new URL(`live?k=${token}`, self);
    url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
    try { new WebSocket(url).onmessage = () => location.reload(); } catch { /* logpoints then need a manual reload */ }
  }

  window.addEventListener('pagehide', () => {
    for (const site of sites.values()) if (site.last) flush(site);
    send(true);
  });
})();
