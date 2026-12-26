'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

test('MCP server answers over stdio', () => {
  const dir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'ocn mcp-')));
  const e = { kind: 'log', level: 'log', file: 'C:\\p\\a.js', line: 3, text: 'hello', time: 1 };
  fs.writeFileSync(path.join(dir, 'history.json'), JSON.stringify([e, { ...e, kind: 'error', level: 'error', text: 'Error: x', detail: 'Error: x\n  at f', time: 2 }]));
  const ask = (id, method, params) => JSON.stringify({ jsonrpc: '2.0', id, method, params });
  const input = [ask(1, 'initialize', { protocolVersion: '2025-06-18' }), JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }), ask(2, 'tools/list'),
    ask(3, 'tools/call', { name: 'get_runtime_events', arguments: { file: 'p/a.js', kind: 'log' } }), ask(4, 'tools/call', { name: 'get_runtime_errors' }), ask(5, 'nope'), 'broken'].join('\n') + '\n';
  const p = spawnSync(process.execPath, [path.join(__dirname, '..', 'src', 'mcp.js'), dir], { input, encoding: 'utf8' });
  fs.rmSync(dir, { recursive: true, force: true });
  const out = p.stdout.trim().split('\n').map((l) => JSON.parse(l));
  assert.equal(out.length, 6);
  assert.equal(out[0].result.serverInfo.name, 'open-console-ninja');
  assert.deepEqual(out[1].result.tools.map((t) => t.name), ['get_runtime_events', 'get_runtime_errors']);
  assert.match(out[2].result.content[0].text, /log\/log C:\\p\\a\.js:3\nhello$/);
  assert.match(out[3].result.content[0].text, /at f$/);
  assert.equal(out[4].error.code, -32601);
  assert.equal(out[5].error.code, -32700);
});
