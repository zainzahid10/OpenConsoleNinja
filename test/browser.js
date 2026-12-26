'use strict';
// A hidden Edge or Chrome with an empty profile, for the tests.
const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const EXES = [process.env.BROWSER_EXE,
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', 'C:/Program Files/Google/Chrome/Application/chrome.exe',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/usr/bin/google-chrome', '/usr/bin/chromium'];
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

exports.open = async (url) => {
  const exe = EXES.find((e) => e && fs.existsSync(e));
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'ocn-browser-'));
  const p = spawn(exe, ['--headless=new', '--remote-debugging-port=0', '--no-first-run', `--user-data-dir=${profile}`, 'about:blank'], { stdio: 'ignore' });
  const exited = new Promise((r) => p.on('exit', r));
  let port;
  for (let i = 0; i < 100 && !port; i++) {
    await wait(100);
    try { port = fs.readFileSync(path.join(profile, 'DevToolsActivePort'), 'utf8').split('\n')[0]; } catch { /* not yet */ }
  }
  const page = (await (await fetch(`http://127.0.0.1:${port}/json`)).json()).find((t) => t.type === 'page');
  const ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((r, j) => { ws.onopen = r; ws.onerror = j; });
  let id = 0;
  const calls = new Map();
  ws.onmessage = (m) => { const d = JSON.parse(m.data); calls.get(d.id)?.(d.result || d); };
  const call = (method, params = {}) => new Promise((r) => { calls.set(++id, r); ws.send(JSON.stringify({ id, method, params })); });
  await call('Page.navigate', { url });
  return {
    call,
    eval: async (expression) => (await call('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true })).result?.value,
    close: async () => {
      call('Browser.close');
      await Promise.race([exited, wait(5000)]);
      p.kill();
      try { fs.rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); } catch { /* still locked */ }
    },
  };
};
