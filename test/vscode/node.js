'use strict';
const vscode = require('vscode');
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const { scenario, wait } = require('./common');

exports.run = scenario(async ({ app, shown, until, hold, terminal, logpoint, open }) => {
  const editor = await open('shop.js');
  const config = vscode.workspace.getConfiguration('openConsoleNinja');
  await config.update('codeCoverage', true, vscode.ConfigurationTarget.Global);
  await vscode.commands.executeCommand('openConsoleNinja.showLogs');
  const point = logpoint('shop.js', 10, 'item: {item.name}');
  await wait(300);
  const t = terminal('node shop.js');
  await until(() => Object.keys(shown('shop.js')).length === 7 && app.coverage.size, 'first run');
  assert.deepStrictEqual(shown('shop.js'), {
    6: 'Shop is open', 10: 'item: Samosa', 11: 'Samosa 200', 14: '440', 15: "{ name: 'Tea', price: 80, qty: 3 }",
    17: 'Discount: 44', 19: "Out of stock: { name: 'Biscuit', qty: 0 }",
  });
  const lines = [...app.coverage.values()][0];
  assert.deepStrictEqual([lines.partial, lines.uncovered], [[18], []]);
  assert.strictEqual(app.values.get(editor.document.uri.fsPath).get(10).history.length, 2);
  await vscode.commands.executeCommand('workbench.action.closePanel');
  await vscode.commands.executeCommand('openConsoleNinja.showLogs');
  await hold();

  // What an AI agent sees.
  const call = JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'get_runtime_errors' } }) + '\n';
  await wait(600);
  const mcp = spawnSync(process.execPath, [path.join(__dirname, '../../src/mcp.js')], { input: call, encoding: 'utf8', cwd: path.dirname(editor.document.uri.fsPath), env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' } });
  assert.match(JSON.parse(mcp.stdout).result.content[0].text, /shop\.js:19\nOut of stock/);

  // Values follow their code while typing.
  vscode.debug.removeBreakpoints([point]);
  await editor.edit((e) => e.insert(new vscode.Position(0, 0), '// a new line\n'));
  assert.deepStrictEqual(Object.keys(shown('shop.js')), ['7', '11', '12', '15', '16', '18', '20']);
  await editor.edit((e) => e.insert(new vscode.Position(14, 0), '/* changed */ '));
  assert.deepStrictEqual(Object.keys(shown('shop.js')), ['7', '11', '12', '16', '18', '20']);
  await vscode.commands.executeCommand('workbench.action.files.revert');

  t.sendText('npm run --silent shop');
  await until(() => shown('shop.js')[14] === '440', 'run through npm');
  assert.strictEqual(shown('shop.js')[10], undefined); // the logpoint is gone
  await vscode.commands.executeCommand('openConsoleNinja.clear');
  assert.deepStrictEqual([shown('shop.js'), app.history().length], [{}, 0]);

  // Selection -> logpoint, and off again.
  const at = editor.document.lineAt(10).text.indexOf('item.name');
  editor.selection = new vscode.Selection(10, at, 10, at + 9);
  await vscode.commands.executeCommand('openConsoleNinja.toggleLogpoint');
  await until(() => vscode.debug.breakpoints.some((b) => b.logMessage === 'item.name: {item.name}'), 'logpoint from selection');
  await vscode.commands.executeCommand('openConsoleNinja.toggleLogpoint');
  await until(() => !vscode.debug.breakpoints.length, 'logpoint removed');

  // Paused: a new terminal gets nothing.
  await config.update('enabled', false, vscode.ConfigurationTarget.Global);
  await wait(500);
  const done = path.join(app.dir, 'done.txt');
  terminal(`node shop.js; node -e "require('fs').writeFileSync(process.argv[1], 'x')" "${done}"`);
  await until(() => fs.existsSync(done), 'run while paused');
  await wait(400);
  assert.deepStrictEqual(shown('shop.js'), {});
});
