'use strict';
const { randomBytes } = require('crypto');

// The Log Viewer panel. All text is set with textContent, never as HTML.
class Viewer {
  constructor(app) {
    this.app = app; // {all, clear, open}
    this.view = null;
  }

  resolveWebviewView(view) {
    this.view = view;
    view.webview.options = { enableScripts: true, localResourceRoots: [] };
    view.webview.onDidReceiveMessage((m) => {
      if (m.type === 'ready') this.refresh();
      if (m.type === 'clear') this.app.clear();
      if (m.type === 'open') this.app.open(m);
    });
    view.onDidDispose(() => { this.view = null; });
    view.webview.html = page(randomBytes(16).toString('hex'));
  }

  refresh() { this.view?.webview.postMessage({ type: 'all', events: this.app.all() }); }
  add(events) { this.view?.webview.postMessage({ type: 'add', events }); }
}

const page = (nonce) => `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'nonce-${nonce}'; script-src 'nonce-${nonce}'">
<style nonce="${nonce}">
  body { padding: 0; margin: 0; display: flex; flex-direction: column; height: 100vh; font: var(--vscode-font-size) var(--vscode-font-family); color: var(--vscode-foreground); }
  header { display: flex; gap: 4px; padding: 4px 8px; align-items: center; border-bottom: 1px solid var(--vscode-panel-border); }
  button { background: none; border: 0; border-radius: 3px; padding: 3px 8px; color: inherit; font: inherit; cursor: pointer; }
  button:hover { background: var(--vscode-toolbar-hoverBackground); }
  button[aria-pressed=true] { background: var(--vscode-button-background); color: var(--vscode-button-foreground); }
  input { flex: 1; min-width: 60px; padding: 3px 6px; color: var(--vscode-input-foreground); background: var(--vscode-input-background); border: 1px solid var(--vscode-input-border, transparent); font: inherit; }
  main { overflow: auto; flex: 1; font-family: var(--vscode-editor-font-family); font-size: var(--vscode-editor-font-size); }
  summary { display: flex; gap: 12px; padding: 2px 8px; cursor: pointer; white-space: nowrap; }
  summary:hover { background: var(--vscode-list-hoverBackground); }
  time { opacity: .6; }
  .text { flex: 1; overflow: hidden; text-overflow: ellipsis; }
  .place { color: var(--vscode-textLink-foreground); padding: 0; }
  .warn .text { color: var(--vscode-editorWarning-foreground); }
  .error .text { color: var(--vscode-editorError-foreground); }
  pre { margin: 0; padding: 4px 8px 8px 24px; white-space: pre-wrap; word-break: break-word; font: inherit; }
  #empty { padding: 16px; opacity: .7; font-family: var(--vscode-font-family); }
</style>
</head>
<body>
<header>
  <button data-kind="all" aria-pressed="true">All</button>
  <button data-kind="log" aria-pressed="false">Logs</button>
  <button data-kind="error" aria-pressed="false">Errors</button>
  <button data-kind="network" aria-pressed="false">Network</button>
  <input id="search" type="search" placeholder="Filter" aria-label="Filter">
  <button id="clear">Clear</button>
</header>
<main><div id="empty">No values yet. Open a new terminal and run your program.</div><div id="list"></div></main>
<script nonce="${nonce}">
  const api = acquireVsCodeApi();
  const list = document.getElementById('list');
  const empty = document.getElementById('empty');
  const main = document.querySelector('main');
  const search = document.getElementById('search');
  const ROWS = 500;
  let events = [];
  let kind = 'all';
  const make = (tag, className, text) => Object.assign(document.createElement(tag), { className, textContent: text });
  const kindOf = (e) => (e.level === 'error' && e.kind !== 'network' ? 'error' : e.kind === 'point' ? 'log' : e.kind);
  const wanted = (e) => (kind === 'all' || kindOf(e) === kind)
    && (!search.value || (e.text + ' ' + e.file).toLowerCase().includes(search.value.toLowerCase()));

  function row(e) {
    const out = make('details', e.level, '');
    const head = make('summary', '', '');
    const place = make('button', 'place', e.file ? e.file.split(/[\\\\/]/).pop() + ':' + e.line : '');
    place.onclick = (event) => { event.preventDefault(); api.postMessage({ type: 'open', file: e.file, line: e.line }); };
    head.append(make('time', '', new Date(e.time).toLocaleTimeString()), make('span', 'text', e.text.replace(/\\s+/g, ' ')), place);
    out.append(head, make('pre', '', e.detail || e.text));
    return out;
  }
  function show(fresh, replace) {
    const atEnd = main.scrollHeight - main.scrollTop - main.clientHeight < 40;
    if (replace) list.replaceChildren();
    list.append(...fresh.filter(wanted).slice(-ROWS).map(row));
    while (list.children.length > ROWS) list.firstChild.remove();
    empty.hidden = events.length > 0;
    if (atEnd || replace) main.scrollTop = main.scrollHeight;
  }
  addEventListener('message', ({ data }) => {
    if (data.type === 'all') { events = data.events; show(events, true); }
    if (data.type === 'add') { events = events.concat(data.events).slice(-2000); show(data.events, false); }
  });
  for (const b of document.querySelectorAll('[data-kind]')) b.onclick = () => {
    kind = b.dataset.kind;
    for (const o of document.querySelectorAll('[data-kind]')) o.setAttribute('aria-pressed', o === b);
    show(events, true);
  };
  search.oninput = () => show(events, true);
  document.getElementById('clear').onclick = () => api.postMessage({ type: 'clear' });
  api.postMessage({ type: 'ready' });
</script>
</body>
</html>`;

module.exports = { Viewer };
