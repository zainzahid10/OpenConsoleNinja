'use strict';
const fs = require('fs');
const path = require('path');

// Reads the .jsonl files that hook.js writes, from where the last read ended.
class Reader {
  constructor(dir) {
    this.dir = dir;
    this.files = new Map(); // name -> {fd, rest}
  }

  read() {
    const events = [];
    const names = fs.readdirSync(this.dir).filter((n) => n.endsWith('.jsonl')).sort();
    for (const name of names) {
      let f = this.files.get(name);
      if (f === null) continue; // finished with this one
      if (!f) this.files.set(name, (f = { fd: fs.openSync(path.join(this.dir, name), 'r'), rest: Buffer.alloc(0) }));

      const chunk = Buffer.alloc(1024 * 1024);
      const n = fs.readSync(f.fd, chunk, 0, chunk.length, null);
      if (n > 0) {
        const data = Buffer.concat([f.rest, chunk.subarray(0, n)]);
        const end = data.lastIndexOf(10) + 1;
        f.rest = Buffer.from(data.subarray(end));
        for (const line of data.subarray(0, end).toString('utf8').split('\n')) {
          if (!line) continue;
          try { events.push(JSON.parse(line)); } catch { /* damaged line */ }
        }
      } else if (names.some((o) => o > name && o.slice(0, -12) === name.slice(0, -12))) {
        // The program moved on to a newer part, so this one can go.
        fs.closeSync(f.fd);
        this.files.set(name, null);
        fs.rmSync(path.join(this.dir, name), { force: true });
      }
    }
    return events;
  }

  close() {
    for (const f of this.files.values()) if (f) fs.closeSync(f.fd);
    this.files.clear();
  }
}

module.exports = { Reader };
