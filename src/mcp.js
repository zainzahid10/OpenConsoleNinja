#!/usr/bin/env node
'use strict';
// An MCP server (stdio) that lets AI agents read the runtime values that
// OpenConsoleNinja collected in the open VS Code windows. It only reads.
// node mcp.js [session folder]
const fs = require('fs');
const os = require('os');
const path = require('path');

const given = process.argv[2];
const json = (file) => { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; } };
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } };
const norm = (p) => { const n = p.replace(/\\/g, '/').replace(/\/$/, ''); return process.platform === 'win32' ? n.toLowerCase() : n; };

function sessions() {
  if (given) return [given];
  const all = fs.readdirSync(os.tmpdir()).filter((n) => n.startsWith('open-console-ninja-')).map((n) => path.join(os.tmpdir(), n))
    .map((dir) => ({ dir, ...json(path.join(dir, 'session.json')) })).filter((s) => s.pid && alive(s.pid));
  // Prefer the windows that have this project open.
  const cwd = norm(process.cwd());
  const here = all.filter((s) => s.folders.some((f) => (cwd + '/').startsWith(norm(f) + '/') || norm(f).startsWith(cwd + '/')));
  return (here.length ? here : all).map((s) => s.dir);
}

function read({ kind, file, search, limit = 50 } = {}, kinds) {
  const events = sessions().flatMap((dir) => json(path.join(dir, 'history.json')) || []).sort((a, b) => a.time - b.time)
    .filter((e) => (!kinds || kinds(e)) && (!kind || e.kind === kind)
      && (!file || norm(e.file).includes(norm(file))) && (!search || `${e.text} ${e.detail || ''}`.toLowerCase().includes(String(search).toLowerCase())))
    .slice(-Math.min(Math.max(+limit || 50, 1), 500));
  if (!events.length) return 'No matching runtime events. The program must be started from a new VS Code terminal while OpenConsoleNinja is on.';
  return events.map((e) => `[${new Date(e.time).toISOString()}] ${e.kind}/${e.level} ${e.file ? `${e.file}:${e.line}` : '(no source line)'}\n${e.detail || e.text}`).join('\n\n');
}

const filter = {
  file: { type: 'string', description: 'Only events from files whose path contains this text' },
  search: { type: 'string', description: 'Only events that contain this text' },
  limit: { type: 'number', description: 'How many of the newest events to return (default 50, at most 500)' },
};
const readOnly = { readOnlyHint: true, openWorldHint: false };
const tools = [
  { name: 'get_runtime_events', run: (a) => read(a), annotations: readOnly,
    description: 'Newest runtime values from the running app, with the source file and line: console output, logpoints, errors and network requests.',
    inputSchema: { type: 'object', properties: { ...filter, kind: { type: 'string', enum: ['log', 'point', 'error', 'network'] } } } },
  { name: 'get_runtime_errors', run: (a) => read(a, (e) => e.level === 'error'), annotations: readOnly,
    description: 'Newest errors from the running app: uncaught errors with their stack, console.error output and failed network requests.',
    inputSchema: { type: 'object', properties: filter } },
];

function answer({ method, params = {} }) {
  if (method === 'initialize') return { protocolVersion: params.protocolVersion || '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'open-console-ninja', version: require('../package.json').version } };
  if (method === 'ping') return {};
  if (method === 'tools/list') return { tools: tools.map(({ run, ...t }) => t) };
  if (method === 'tools/call') {
    const tool = tools.find((t) => t.name === params.name);
    if (!tool) throw Object.assign(new Error(`Unknown tool: ${params.name}`), { code: -32602 });
    try { return { content: [{ type: 'text', text: tool.run(params.arguments || {}) }] }; } catch (e) {
      return { content: [{ type: 'text', text: e.message }], isError: true };
    }
  }
  throw Object.assign(new Error(`Unknown method: ${method}`), { code: -32601 });
}

const reply = (message) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...message }) + '\n');
require('readline').createInterface({ input: process.stdin }).on('line', (line) => {
  let message;
  try { message = JSON.parse(line); } catch { return reply({ id: null, error: { code: -32700, message: 'Not valid JSON' } }); }
  if (message.id === undefined) return; // a notification
  try { reply({ id: message.id, result: answer(message) }); } catch (e) { reply({ id: message.id, error: { code: e.code || -32603, message: e.message } }); }
});
