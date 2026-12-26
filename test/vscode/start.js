'use strict';
// node test/vscode/start.js [node|react|next|webpack] [shot.png]
// Uses the installed VS Code with its own empty profile, so your windows,
// settings and extensions are not touched.
const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const root = path.join(__dirname, '..', '..');
const code = process.env.VSCODE_EXE || path.join(process.env.LOCALAPPDATA || '', 'Programs', 'Microsoft VS Code', 'Code.exe');
const kind = process.argv[2] || 'node';
const scenario = kind === 'webpack' ? 'next' : kind;
const shot = process.argv[3];
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ocn-vscode-'));
const result = path.join(tmp, 'result.txt');
fs.mkdirSync(path.join(tmp, 'user', 'User'), { recursive: true });
fs.writeFileSync(path.join(tmp, 'user', 'User', 'settings.json'), JSON.stringify({
  'workbench.startupEditor': 'none', 'telemetry.telemetryLevel': 'off', 'update.mode': 'none',
  'chat.disableAIFeatures': true, 'workbench.secondarySideBar.defaultVisibility': 'hidden',
}));
const read = () => { try { return fs.readFileSync(result, 'utf8'); } catch { return ''; } };
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

async function screenshot(port, file) {
  const page = (await (await fetch(`http://127.0.0.1:${port}/json`)).json()).find((t) => t.type === 'page' && t.url.includes('workbench'));
  const ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((r, j) => { ws.onopen = r; ws.onerror = j; });
  const reply = new Promise((r) => { ws.onmessage = (m) => r(JSON.parse(m.data)); });
  ws.send(JSON.stringify({ id: 1, method: 'Page.captureScreenshot', params: { format: 'png' } }));
  const { result: image, error } = await reply;
  if (image) fs.writeFileSync(file, Buffer.from(image.data, 'base64'));
  else console.log('no screenshot: ' + error.message);
  ws.close();
}

(async () => {
  const env = { ...process.env, OCN_RESULT: result };
  delete env.ELECTRON_RUN_AS_NODE;
  if (kind === 'webpack') env.OCN_WEBPACK = '1';
  if (shot) env.OCN_HOLD = '6000';
  const args = [path.join(root, 'example-' + scenario), `--extensionDevelopmentPath=${process.env.OCN_EXTENSION || root}`, `--extensionTestsPath=${path.join(__dirname, scenario + '.js')}`,
    `--user-data-dir=${path.join(tmp, 'user')}`, `--extensions-dir=${path.join(tmp, 'ext')}`, '--disable-workspace-trust', '--skip-welcome', '--skip-release-notes'];
  const port = 9377 + ['node', 'react', 'next', 'webpack'].indexOf(kind);
  if (shot) args.push(`--remote-debugging-port=${port}`);
  const p = spawn(code, args, { env, stdio: 'ignore' });
  const exited = new Promise((r) => p.on('exit', r));
  let taken = !shot;
  const deadline = Date.now() + 90000;
  while (Date.now() < deadline && !/^(PASS|FAIL)/.test(read())) {
    if (!taken && read() === 'READY') { taken = true; await wait(1500); await screenshot(port, shot); }
    await wait(200);
  }
  if (shot && !/^PASS/.test(read())) await screenshot(port, shot).catch(() => {}); // what was on screen when it failed
  const text = read() || 'FAIL: no answer';
  await Promise.race([exited, wait(10000)]);
  p.kill();
  console.log(text);
  await wait(500);
  try { fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 20, retryDelay: 300 }); } catch { console.log('temp folder left behind: ' + tmp); }
  process.exit(text === 'PASS' ? 0 : 1);
})();
