'use strict';

const alive = (pid) => {
  try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; }
};

// The latest value for every line of every file. Lines are 0-based here.
class Values {
  constructor(isAlive = alive) {
    this.isAlive = isAlive;
    this.files = new Map(); // key -> Map(line -> value)
  }

  static key(file) {
    const p = file.replace(/\\/g, '/');
    return process.platform === 'win32' ? p.toLowerCase() : p;
  }

  add(event) {
    const key = Values.key(event.file);
    let lines = this.files.get(key);
    if (!lines) this.files.set(key, (lines = new Map()));
    // A new run (or a reloaded page) replaces what older ones left behind.
    for (const [line, v] of lines) {
      if (v.run !== event.run && ((v.page && event.page) || !this.isAlive(v.pid))) lines.delete(line);
    }
    // One line can both log and make a request: show the newest of two kinds.
    const before = lines.get(event.line - 1);
    const same = [before, before?.also].find((v) => v && v.kind === event.kind);
    const other = [before, before?.also].find((v) => v && v.kind !== event.kind);
    const history = [{ text: event.text, time: event.time }, ...(same?.history || [])].slice(0, 10);
    lines.set(event.line - 1, { ...event, history, also: other && { ...other, also: undefined } });
    return key;
  }

  get(file) {
    return this.files.get(Values.key(file)) || new Map();
  }

  // Keep values beside their code while the user types. lineAt(n) gives the
  // text of line n after the edit. A line whose code changed loses its value.
  edit(file, startLine, endLine, newText, lineAt) {
    const lines = this.get(file);
    if (!lines.size) return;
    const delta = newText.split('\n').length - 1 - (endLine - startLine);
    const moved = new Map();
    for (const [line, v] of lines) {
      if (line < startLine) moved.set(line, v);
      else if (line > endLine) moved.set(line + delta, v);
      else {
        const same = [startLine, endLine + delta].find((n) => lineAt(n) === v.code);
        if (same !== undefined) moved.set(same, v);
      }
    }
    this.files.set(Values.key(file), moved);
  }

  clear() {
    this.files.clear();
  }
}

// What is shown beside the line. Change this to change the look.
function inlineText(value, max = 100) {
  let text = value.text.replace(/\s+/g, ' ').trim() || '(empty)';
  if (text.length > max) text = text.slice(0, max - 1) + '…';
  return value.count > 1 ? `${text}  ×${value.count}` : text;
}

module.exports = { Values, inlineText, alive };
