'use strict';
// Real VS Code + real Next.js (Turbopack, or webpack with OCN_WEBPACK) + real browser.
const vscode = require('vscode');
const assert = require('assert');
const browser = require('../browser');
const { scenario, wait } = require('./common');

exports.run = scenario(async ({ shown, until, hold, terminal, keep, logpoint, open, cleanup }) => {
  const webpack = process.env.OCN_WEBPACK;
  const port = webpack ? 5190 : 5189;
  const URL = `http://localhost:${port}/`;
  const [PAGE, COUNTER, ROUTE] = ['app/page.jsx', 'app/counter.jsx', 'app/api/price/route.js'];
  keep(COUNTER);
  const editor = await open(COUNTER);
  if (!webpack) await open(PAGE, { viewColumn: vscode.ViewColumn.Beside, preserveFocus: true });
  terminal(`npm run dev -- -p ${port}${webpack ? ' --webpack' : ''}`);
  await until(() => fetch(URL).then(() => true, () => false), 'Next.js');
  const page = await browser.open(URL);
  cleanup.push(() => page.close());
  const click = () => page.eval('document.querySelector("button").click()');
  const text = () => page.eval('document.querySelector("button")?.textContent');

  await until(async () => await text() === 'Total 80', 'first page');
  await until(() => shown(PAGE)[5] === "server items [ 'Tea', 'Coffee' ]", 'server log');
  const hydrated = () => page.eval('Object.keys(document.querySelector("button") || {}).some((k) => k.startsWith("__react"))').catch(() => false);
  await until(hydrated, 'hydration');
  await click();
  await until(() => shown(COUNTER)[11] && shown(COUNTER)[9] && shown(ROUTE)[3], 'click');
  assert.deepStrictEqual(shown(COUNTER), { 8: 'adding 2', 9: 'GET /api/price?qty=2 200 T', 11: '{ qty: 2, total: 160 }' });
  assert.strictEqual(shown(ROUTE)[3], 'price for 2');
  assert.strictEqual(await page.eval('document.querySelector("nextjs-portal")?.shadowRoot?.querySelector("[data-nextjs-dialog]") ? 1 : 0'), 0); // no hydration error
  await hold();

  // Hot reload, twice: new values land on the new lines.
  for (const [total, line] of [['3', 9], ['4', 10]]) {
    await editor.edit((e) => e.insert(new vscode.Position(4, 0), '  // a new line\n'));
    await editor.document.save();
    await wait(2500);
    await click();
    await until(() => shown(COUNTER)[line] === `adding ${total}` && shown(COUNTER)[line + 3]?.includes(`qty: ${total}`), `hot reload ${total}`);
    assert.deepStrictEqual(Object.keys(shown(COUNTER)).map(Number), [line, line + 1, line + 3]);
  }

  // Logpoints in server code, and (Turbopack) in browser code.
  logpoint(ROUTE, 4, 'qty={qty}');
  if (!webpack) {
    await page.eval('window.before = 1');
    logpoint(COUNTER, 14, 'got {data.total}');
    await until(() => page.eval('window.before === undefined && !!document.querySelector("button")').catch(() => false), 'reload for the logpoint');
  }
  await until(hydrated, 'hydration after the reload');
  await wait(700);
  await click();
  await until(() => shown(ROUTE)[4] && (webpack || shown(COUNTER)[14]), 'logpoints');
  assert.match(shown(ROUTE)[4], webpack ? /^qty=5$/ : /^qty=2$/);
  if (!webpack) assert.strictEqual(shown(COUNTER)[14], 'got 160');
});
