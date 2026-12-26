'use strict';
// Real VS Code + real Vite + real browser: the way a React user works.
const vscode = require('vscode');
const assert = require('assert');
const browser = require('../browser');
const { scenario, wait } = require('./common');
const URL = 'http://localhost:5188/';

exports.run = scenario(async ({ app, shown, until, hold, terminal, keep, logpoint, open, cleanup }) => {
  const [APP, BILL] = ['src/App.jsx', 'src/bill.js'];
  keep(APP);
  const editor = await open(APP);
  terminal('npm run dev -- --port 5188 --strictPort');
  await until(() => fetch(URL).then(() => true, () => false), 'Vite');
  const page = await browser.open(URL);
  cleanup.push(() => page.close());
  const click = () => page.eval('document.querySelector("button").click()');

  await until(() => shown(APP)[7] && shown(APP)[10] && shown(BILL)[2], 'first render');
  assert.deepStrictEqual(shown(APP), { 7: 'total 80', 10: "{ name: 'Tea', qty: 1 }" });
  assert.deepStrictEqual(shown(BILL), { 2: 'bill 80 1' });
  await click();
  await until(() => shown(APP)[7] === 'total 160' && shown(APP)[10].includes('qty: 2') && shown(APP)[14], 'click');
  assert.deepStrictEqual(shown(APP), { 7: 'total 160', 10: "{ name: 'Tea', qty: 2 }", 14: 'click click' });
  await hold();

  // Unsaved edit: the page still runs the old code, so no value may move to a wrong line.
  await editor.edit((e) => e.insert(new vscode.Position(4, 0), '  // a new line\n  // and another\n'));
  await click();
  await until(() => shown(BILL)[2] === 'bill 80 3', 'second click');
  await wait(400);
  assert.deepStrictEqual(Object.keys(shown(APP)), ['9', '12', '16']);

  // Saved: hot reload, and new values land on the new lines.
  await editor.document.save();
  await until(() => shown(APP)[9] === 'total 240', 'hot reload');
  await click();
  await until(() => shown(APP)[9] === 'total 320' && shown(APP)[12].includes('qty: 4'), 'third click');
  assert.deepStrictEqual(shown(APP), { 9: 'total 320', 12: "{ name: 'Tea', qty: 4 }", 16: 'click click' });

  // Reload: values of the old page (the click) go away.
  await page.call('Page.reload');
  await until(() => shown(APP)[9] === 'total 80' && shown(APP)[12]?.includes('qty: 1'), 'reload');
  assert.deepStrictEqual(shown(APP), { 9: 'total 80', 12: "{ name: 'Tea', qty: 1 }" });

  // Logpoint: the page reloads by itself and shows it; removed, it is gone.
  await page.eval('window.before = 1');
  const point = logpoint(APP, 17, 'qty was {qty}');
  await until(() => page.eval('window.before === undefined && !!document.querySelector("button")').catch(() => false), 'reload for the logpoint');
  await click();
  await until(() => shown(APP)[17], 'logpoint');
  assert.strictEqual(shown(APP)[17], 'qty was 1');
  assert.strictEqual(shown(APP)[16], 'click click');
  vscode.debug.removeBreakpoints([point]);

  // An error thrown in an event handler, and a request.
  await editor.edit((e) => e.replace(editor.document.lineAt(16).range, "    fetch('/missing.json'); null.x;"));
  await editor.document.save();
  await wait(1200);
  await click();
  await until(() => /TypeError/.test(shown(APP)[17]) && /GET/.test(shown(APP)[17]), 'error and request');
  assert.match(shown(APP)[17], /TypeError: Cannot read properties of null/);
  assert.match(shown(APP)[17], /GET \/missing\.json 200 T/); // Vite answers with the page itself
  assert.ok(app.history().some((e) => e.kind === 'error' && /App\.jsx/.test(e.detail)));
});
