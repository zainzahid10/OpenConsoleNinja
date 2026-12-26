'use strict';
// Loaded by hook.js inside a Vite or Next.js dev server. Adds client.js to the
// pages it serves and turns what the browser sends back into the same events
// as Node's. Nothing in the user's project is changed on disk.
const http = require('http');
const https = require('https');
const fs = require('fs');
const path = require('path');
const { createRequire } = require('module');
const { pathToFileURL } = require('url');
const { createHash, randomBytes, timingSafeEqual } = require('crypto');
const { SourceMap, openMap, mapOf, locate, LIBRARY } = require('./maps.js');

const PREFIX = '/__ocn/';
const MAX_BODY = 40 * 1024 * 1024;
const LEVELS = new Set(['log', 'info', 'debug', 'warn', 'error']);
const KINDS = new Set(['log', 'error', 'network']);

// Which dev server is this process, if any?
function serverKind([, script = '']) {
  if (/[\\/]vite([\\/]bin[\\/]vite)?(\.js)?$/.test(script)) return 'vite';
  if (/[\\/]next[\\/]dist[\\/]server[\\/]lib[\\/]start-server(\.js)?$/.test(script)) return 'next';
  return null;
}

function addScript(html, token, kind) {
  const tag = `<script src="${PREFIX}client.js?k=${token}" data-kind="${kind}"></script>`;
  const at = /<head(\s[^>]*)?>/i.exec(html) || /<!doctype[^>]*>/i.exec(html);
  const i = at ? at.index + at[0].length : 0;
  return html.slice(0, i) + tag + html.slice(i);
}

// ---- Logpoints in browser code ----

// The start of the statement to put a logpoint before: the first one at or
// after `offset` on the same line, or else the one around it.
function statementAt(ast, offset, lineEnd) {
  let after = Infinity;
  let around = -1;
  (function walk(node) {
    for (const key in node) {
      const value = node[key];
      if (!value || typeof value !== 'object') continue;
      if (Array.isArray(value)) {
        const statements = (key === 'body' && node.type !== 'ClassBody') || key === 'consequent';
        for (const child of value) {
          if (!child || typeof child.type !== 'string') continue;
          if (statements) {
            if (child.start >= offset && child.start < lineEnd) after = Math.min(after, child.start);
            if (child.start <= offset && child.end > offset) around = Math.max(around, child.start);
          }
          walk(child);
        }
      } else if (typeof value.type === 'string') walk(value);
    }
  })(ast);
  return after < Infinity ? after : around;
}

// Adds the logpoints to code that is about to be sent to the browser. Line
// numbers stay the same.
function addPoints(code, points, find, parse) {
  const starts = [0];
  for (let i = code.indexOf('\n'); i >= 0; i = code.indexOf('\n', i + 1)) starts.push(i + 1);
  const found = points.map((p) => [p, find(p)]).filter(([, at]) => at);
  if (!found.length) return code;
  const ast = parse(code);
  const inserts = found.map(([p, at]) => {
    const start = starts[at.line];
    return [statementAt(ast, start + at.column, starts[at.line + 1] ?? code.length), `globalThis.__ocnPoint?.(${JSON.stringify(p.id)},()=>${p.code.replace(/\n/g, ' ')});`];
  });
  for (const [at, text] of inserts.filter(([at]) => at >= 0).sort((a, b) => b[0] - a[0])) code = code.slice(0, at) + text + code.slice(at);
  return code;
}

async function findParser(kind, roots, script) {
  if (kind === 'next') return createRequire(script)('next/dist/compiled/acorn').parse;
  const vite = await import(pathToFileURL(createRequire(roots.at(-1) + path.sep).resolve('vite')).href)
    .catch(() => import(pathToFileURL(createRequire(script).resolve('vite')).href));
  return vite.parseAst;
}

// ---- The server ----

function start({ kind, send, run, roots, script: main }) {
  const token = randomBytes(16).toString('hex');
  const client = fs.readFileSync(path.join(__dirname, 'client.js'));
  const maps = new Map(); // page + url -> SourceMap or null
  const files = new Map(); // url path -> file on disk or null
  const served = new Set(); // url paths of scripts the pages use
  const live = new Set(); // sockets of open pages
  const same = (a, b) => (process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b);
  let points = [];
  let parse = null;

  // The file on disk that a url path stands for, or null.
  function fileFor(pathname) {
    if (files.has(pathname)) return files.get(pathname);
    let tries = roots.map((r) => path.join(r, pathname));
    if (pathname.startsWith('/@fs/')) {
      const rest = pathname.slice(4);
      tries = [path.normalize(/^\/[a-z]:/i.test(rest) ? rest.slice(1) : rest)];
    } else if (kind === 'next') {
      const rest = pathname.startsWith('/_next/static/') ? pathname.slice(7) : null;
      tries = rest ? roots.flatMap((r) => [path.join(r, '.next', 'dev', rest), path.join(r, '.next', rest)]) : [];
    }
    const file = tries.find((f) => { try { return fs.statSync(f).isFile(); } catch { return false; } }) || null;
    if (file) files.set(pathname, file);
    return file;
  }

  // Browser position -> the user's file and line, or null for library code.
  function resolve(page, { url, line, column }) {
    const u = new URL(url.replace(/#\d+$/, ''));
    const file = u.protocol.startsWith('http') ? fileFor(decodeURIComponent(u.pathname)) : null;
    const hit = maps.get(`${page} ${url}`)?.original(line - 1, column - 1);
    if (hit) {
      const original = locate(hit.source, file ? path.dirname(file) : roots.at(-1), roots);
      if (original) return { file: original, line: hit.line + 1 };
    }
    return file && kind === 'vite' && !LIBRARY.test(file) ? { file, line } : null;
  }

  function receive(body) {
    const { page, maps: sent, events } = JSON.parse(body);
    for (const [url, map] of Object.entries(sent)) maps.set(`${page} ${url}`, map && new SourceMap(map));
    for (const e of events) {
      if (!LEVELS.has(e.level)) continue;
      let at;
      if (e.kind === 'point') at = points.find((p) => p.id === e.id);
      else if (KINDS.has(e.kind)) for (const f of e.frames) { at = resolve(page, f); if (at) break; }
      if (!at) continue;
      send({
        run: `${run}-${page}`, pid: process.pid, page: true, kind: e.kind, level: e.level, file: at.file, line: at.line,
        count: e.count, text: String(e.text), detail: e.detail && String(e.detail), time: e.time,
      });
    }
  }

  const allowed = (url) => {
    const given = Buffer.from(url.searchParams.get('k') || '');
    return given.length === token.length && timingSafeEqual(given, Buffer.from(token));
  };

  function own(req, res, url) {
    if (!allowed(url)) return void res.writeHead(403).end();
    if (url.pathname === PREFIX + 'client.js') {
      return void res.writeHead(200, { 'Content-Type': 'text/javascript', 'Cache-Control': 'no-store' }).end(client);
    }
    const parts = [];
    let size = 0;
    req.on('data', (d) => { if ((size += d.length) > MAX_BODY) req.destroy(); else parts.push(d); });
    req.on('end', () => {
      try { receive(Buffer.concat(parts).toString('utf8')); } catch { /* damaged message */ }
      res.writeHead(204).end();
    });
  }

  // A WebSocket that only ever says "reload".
  function connect(req, socket, url) {
    if (!allowed(url)) return void socket.end('HTTP/1.1 403 Forbidden\r\n\r\n');
    const accept = createHash('sha1').update(req.headers['sec-websocket-key'] + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64');
    socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`);
    live.add(socket);
    const gone = () => { live.delete(socket); socket.destroy(); };
    socket.on('data', (d) => { if ((d[0] & 15) === 8) gone(); }).on('error', gone).on('end', gone).on('close', gone);
  }

  // Lets `change` rewrite the start of a text response as it is sent.
  function rewrite(res, type, change) {
    const { write, end } = res;
    const first = (body, rest, last) => {
      res.write = write;
      res.end = end;
      if (typeof body !== 'string' && !(body instanceof Uint8Array)) return body;
      if (res.getHeader('content-encoding') || !type.test(String(res.getHeader('content-type')))) return body;
      const sized = res.hasHeader('content-length');
      if (sized && (res.headersSent || !last)) return body;
      const text = typeof body === 'string' && typeof rest[0] === 'string' ? Buffer.from(body, rest.shift()) : body;
      const changed = change(Buffer.from(text).toString('utf8'), last);
      if (changed === null) return Buffer.from(text);
      if (!res.headersSent) res.removeHeader('etag');
      if (sized) res.setHeader('Content-Length', Buffer.byteLength(changed));
      return changed;
    };
    const safe = (body, rest, last) => { try { return first(body, rest, last); } catch { return body; } };
    res.write = function (body, ...rest) { body = safe(body, rest, false); return res.write(body, ...rest); };
    res.end = function (body, ...rest) { body = safe(body, rest, true); return res.end(body, ...rest); };
  }

  const mapInside = (code, file) => {
    const link = /\/\/[#@] sourceMappingURL=(\S+)\s*$/.exec(code);
    return link ? openMap(link[1], file) : null;
  };
  const finder = (map, file) => (p) => {
    if (!map) return same(p.file, file) ? { line: p.line - 1, column: 0 } : null;
    return map.generated((s) => s && s.includes(path.basename(p.file)) && same(locate(s, path.dirname(file), roots) || '', p.file), p.line - 1);
  };

  // -> true when the request has been answered here.
  function script(req, res, pathname) {
    served.add(pathname);
    if (!points.length || !parse) return false;
    const file = fileFor(pathname);
    if (!file || LIBRARY.test(file)) return false;
    if (kind === 'vite') {
      if (!points.some((p) => same(p.file, file))) return false;
      rewrite(res, /javascript/i, (code, last) => {
        if (!last) return null;
        res.setHeader('Cache-Control', 'no-store');
        return addPoints(code, points, finder(mapInside(code, file), file), parse);
      });
      return false;
    }
    const map = mapOf(file);
    if (!map || !points.some(finder(map, file))) return false;
    const code = addPoints(fs.readFileSync(file, 'utf8'), points, finder(map, file), parse);
    res.writeHead(200, { 'Content-Type': 'application/javascript; charset=UTF-8', 'Cache-Control': 'no-store' }).end(code);
    return true;
  }

  function watch(req, res) {
    if (req.method !== 'GET') return false;
    if (/text\/html/.test(req.headers.accept || '')) {
      delete req.headers['if-none-match']; // a cached page would not have the script
      delete req.headers['accept-encoding']; // compressed pages cannot be changed
      rewrite(res, /^text\/html/i, (html, last) => (last || /<head|<!doctype/i.test(html) ? addScript(html, token, kind) : null));
      return false;
    }
    if (req.headers['sec-fetch-dest'] !== 'script') return false;
    const pathname = decodeURIComponent(new URL(req.url, 'http://x').pathname);
    if (served.pointed) delete req.headers['if-none-match']; // logpoints may have come or gone
    return script(req, res, pathname);
  }

  for (const Server of [http.Server, https.Server]) {
    const emit = Server.prototype.emit;
    Server.prototype.emit = function (name, req, res, ...rest) {
      if (name === 'request' || name === 'upgrade') {
        try {
          if (req.url.startsWith(PREFIX)) {
            (name === 'request' ? own : connect)(req, res, new URL(req.url, 'http://x'));
            return true;
          }
          if (name === 'request' && watch(req, res)) return true;
        } catch { /* never disturb the dev server */ }
      }
      return emit.call(this, name, req, res, ...rest);
    };
  }

  // Does an open page use any of these files?
  function used(list) {
    for (const pathname of served) {
      const file = fileFor(pathname);
      if (!file) continue;
      if (kind === 'vite' ? list.some((p) => same(p.file, file)) : mapOf(file) && list.some(finder(mapOf(file), file))) return true;
    }
    return false;
  }

  return {
    async points(next) {
      const key = (p) => `${p.file}:${p.line}:${p.code}`;
      const before = new Set(points.map(key));
      const now = new Set(next.map(key));
      const changed = [...next.filter((p) => !before.has(key(p))), ...points.filter((p) => !now.has(key(p)))];
      points = next;
      if (!changed.length) return;
      served.pointed = true;
      try { parse ??= await findParser(kind, roots, main); } catch { return; }
      if (used(changed)) for (const socket of live) socket.write(Buffer.from('\x81\x06reload', 'latin1'));
    },
  };
}

module.exports = { serverKind, start, addScript, addPoints };
