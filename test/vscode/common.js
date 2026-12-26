'use strict';
// Shared by the scenarios that run inside a real VS Code window.
const vscode = require('vscode');
const fs = require('fs');
const path = require('path');

const wait = (ms) => new Promise((r) => setTimeout(r, ms));

exports.wait = wait;
exports.scenario = (body) => async () => {
  const cleanup = [];
  let out = 'PASS';
  try {
    const app = await vscode.extensions.getExtension('open-console-ninja.open-console-ninja').activate();
    const root = vscode.workspace.workspaceFolders[0].uri.fsPath;
    // {line: text}, lines from 1; "a | b" when a line has two kinds of value.
    const shown = (f) => Object.fromEntries([...app.values.get(path.join(root, f))].sort((a, b) => a[0] - b[0])
      .map(([l, v]) => [l + 1, [v, v.also].filter(Boolean).map((e) => e.text.replace(/\s+/g, ' ').replace(/\d+ms/, 'T')).join(' | ')]));
    const until = async (check, what) => {
      for (let i = 0; i < 120; i++) { if (await check()) return; await wait(150); }
      throw new Error(`Timed out: ${what}\n${JSON.stringify([...app.values.files].map(([k, m]) => [k, [...m].map(([l, v]) => [l + 1, v.text])]))}`);
    };
    const hold = async () => { if (process.env.OCN_HOLD) { fs.writeFileSync(process.env.OCN_RESULT, 'READY'); await wait(+process.env.OCN_HOLD); } };
    const terminal = (command) => {
      const t = vscode.window.createTerminal('test');
      cleanup.push(async () => { t.sendText('\u0003'); await wait(500); t.dispose(); });
      t.show(true);
      t.sendText(command);
      return t;
    };
    const keep = (f) => { const p = path.join(root, f); const text = fs.readFileSync(p); cleanup.push(() => fs.writeFileSync(p, text)); };
    const logpoint = (f, line, message) => {
      const b = new vscode.SourceBreakpoint(new vscode.Location(vscode.Uri.file(path.join(root, f)), new vscode.Position(line - 1, 0)), true, undefined, undefined, message);
      vscode.debug.addBreakpoints([b]);
      return b;
    };
    const open = (f, options) => vscode.window.showTextDocument(vscode.Uri.file(path.join(root, f)), options);
    await body({ app, root, shown, until, hold, terminal, keep, logpoint, open, cleanup });
  } catch (e) { out = 'FAIL ' + e.stack; }
  for (const f of cleanup.reverse()) try { await f(); } catch (e) { out += '\ncleanup: ' + e.message; }
  fs.writeFileSync(process.env.OCN_RESULT, out);
};
