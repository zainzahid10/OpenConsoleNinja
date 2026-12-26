'use strict';
// Reads source maps in both directions: running code <-> the user's file.
// Lines and columns are 0-based here.
const fs = require('fs');
const path = require('path');
const { fileURLToPath } = require('url');

const DIGITS = new Uint8Array(128);
[...'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'].forEach((c, i) => { DIGITS[c.charCodeAt(0)] = i; });

// -> lines[generatedLine] = [[column, source, originalLine], ...]
function decode(mappings) {
  const lines = [];
  let source = 0;
  let line = 0;
  for (const row of mappings.split(';')) {
    const out = [];
    let column = 0;
    for (const part of row ? row.split(',') : []) {
      const n = [];
      let value = 0;
      let shift = 0;
      for (let i = 0; i < part.length; i++) {
        const d = DIGITS[part.charCodeAt(i)];
        value += (d & 31) << shift;
        shift += 5;
        if (!(d & 32)) { n.push(value & 1 ? -(value >>> 1) : value >>> 1); value = shift = 0; }
      }
      column += n[0];
      if (n.length < 4) continue;
      source += n[1];
      line += n[2];
      out.push([column, source, line]);
    }
    lines.push(out);
  }
  return lines;
}

class SourceMap {
  constructor(json) {
    // Bundlers join many small maps; each is decoded only when it is needed.
    this.parts = (json.sections || [{ offset: { line: 0, column: 0 }, map: json }]).map(({ offset, map }) => ({ ...offset, map, lines: null }));
  }

  lines(part) {
    part.lines ??= decode(part.map.mappings || '');
    return part.lines;
  }

  source(part, i) {
    const name = part.map.sources[i];
    return part.map.sourceRoot && name ? part.map.sourceRoot.replace(/\/?$/, '/') + name : name;
  }

  // Where did this place in the running code come from?
  original(line, column) {
    const part = this.parts.findLast((p) => p.line < line || (p.line === line && p.column <= column));
    if (!part) return null;
    const row = this.lines(part)[line - part.line];
    if (!row || !row.length) return null;
    const at = line === part.line ? column - part.column : column;
    const hit = row.findLast((s) => s[0] <= at) || row[0];
    const source = this.source(part, hit[1]);
    return source ? { source, line: hit[2] } : null;
  }

  // Where does this line of the user's file start in the running code?
  generated(isFile, line) {
    for (const part of this.parts) {
      const wanted = new Set(part.map.sources.flatMap((_, i) => (isFile(this.source(part, i)) ? [i] : [])));
      if (!wanted.size) continue;
      const rows = this.lines(part);
      for (let l = 0; l < rows.length; l++) {
        const hit = rows[l].find((s) => wanted.has(s[1]) && s[2] === line);
        if (hit) return { line: l + part.line, column: hit[0] + (l === 0 ? part.column : 0) };
      }
    }
    return null;
  }
}

// `link` is what follows "sourceMappingURL=" in the generated file.
function openMap(link, file) {
  if (link.startsWith('data:')) {
    const comma = link.indexOf(',');
    const data = link.slice(comma + 1);
    return new SourceMap(JSON.parse(link.slice(0, comma).includes('base64') ? Buffer.from(data, 'base64').toString('utf8') : decodeURIComponent(data)));
  }
  return new SourceMap(JSON.parse(fs.readFileSync(path.resolve(path.dirname(file), decodeURIComponent(link)), 'utf8')));
}

const known = new Map(); // file -> {checked, mtime, map}

// The map of a generated file on disk, or null. Dev servers rewrite these
// files while running, so the file time is looked at again every second.
function mapOf(file) {
  const now = Date.now();
  let k = known.get(file);
  if (k && now - k.checked < 1000) return k.map;
  let mtime = 0;
  try { mtime = fs.statSync(file).mtimeMs; } catch { /* not on disk */ }
  if (!k || k.mtime !== mtime) {
    k = { mtime, map: null };
    try {
      const link = /\/\/[#@] sourceMappingURL=(\S+)\s*$/.exec(fs.readFileSync(file, 'utf8'));
      if (link) k.map = openMap(link[1], file);
    } catch { /* no usable map */ }
    known.set(file, k);
  }
  k.checked = now;
  return k.map;
}

// Webpack in development keeps every module as eval("...") inside its files.
// Finds the map of one such module ("webpack-internal:///...") in `files`.
const evals = new Map(); // url -> {checked, stamp, map}
function evalMapOf(url, files) {
  const now = Date.now();
  let k = evals.get(url);
  if (k && now - k.checked < 1000) return k.map;
  for (const file of k ? [k.file, ...files] : files) {
    let mtime;
    try { mtime = fs.statSync(file).mtimeMs; } catch { continue; }
    if (k && k.file === file && k.mtime === mtime) break;
    const text = fs.readFileSync(file, 'utf8');
    const end = text.indexOf(`//# sourceURL=${url}\\n`);
    if (end < 0) continue;
    const link = text.slice(text.lastIndexOf('sourceMappingURL=', end) + 17, end).replace(/\\n$/, '');
    try { k = { file, mtime, map: openMap(link, file) }; break; } catch { /* look further */ }
  }
  k ??= { map: null };
  k.checked = now;
  evals.set(url, k);
  return k.map;
}

const LIBRARY = /[\\/]node_modules[\\/]/;
const existing = new Map();
const exists = (file) => {
  if (!existing.get(file)) existing.set(file, fs.existsSync(file));
  return existing.get(file);
};

// Turn a source name from a map into a file on disk, or null.
function locate(source, folder, roots) {
  const inProject = /^turbopack:\/{2,3}\[project\]\/(.*)/.exec(source) || /^webpack(?:-internal)?:\/\/[^/]*\/(?:\([^)]*\)\/)?(?:\.\/)?(.*)/.exec(source);
  let tries;
  if (source.startsWith('file:')) {
    try { tries = [fileURLToPath(source)]; } catch { return null; }
  } else if (inProject) {
    tries = roots.map((r) => path.join(r, inProject[1].split('?')[0]));
  } else {
    tries = [path.resolve(folder, source)];
  }
  return tries.find((f) => !LIBRARY.test(f) && exists(f)) || null;
}

module.exports = { SourceMap, openMap, mapOf, evalMapOf, locate, exists, LIBRARY };
