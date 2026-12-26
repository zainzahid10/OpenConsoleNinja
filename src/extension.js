'use strict';
const vscode = require('vscode');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { Reader } = require('./reader');
const { Values, inlineText, alive } = require('./values');
const { toCode } = require('./points');
const { Viewer } = require('./viewer');

const POLL_MS = 150;
const KEEP = 2000; // events in the Log Viewer
const LEVELS = ['normal', 'warn', 'error', 'network', 'point'];

// Folders that windows left behind when they crashed.
function removeOld() {
  for (const name of fs.readdirSync(os.tmpdir()).filter((n) => n.startsWith('open-console-ninja-'))) {
    try {
      const old = path.join(os.tmpdir(), name);
      const { pid } = JSON.parse(fs.readFileSync(path.join(old, 'session.json'), 'utf8'));
      if (!alive(pid)) fs.rmSync(old, { recursive: true, force: true });
    } catch { /* not ours, or still in use */ }
  }
}

function activate(context) {
  removeOld();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'open-console-ninja-'));
  const reader = new Reader(dir);
  const values = new Values();
  const coverage = new Map(); // file key -> {covered, partial, uncovered}
  const log = vscode.window.createOutputChannel('OpenConsoleNinja');
  let history = [];
  let nextId = 1;
  const setting = (name) => vscode.workspace.getConfiguration('openConsoleNinja').get(name);

  // Every new terminal in this window loads hook.js into its Node programs.
  const env = context.environmentVariableCollection;
  env.persistent = false;
  env.description = 'Shows runtime values next to your code';
  function applyEnabled() {
    env.clear();
    if (setting('enabled')) {
      env.replace('OCN_DIR', dir);
      env.prepend('NODE_OPTIONS', `--require "${path.join(__dirname, 'hook.js').replace(/\\/g, '/')}" `);
    }
    status();
  }

  // ---- Drawing ----

  const style = (color) => vscode.window.createTextEditorDecorationType({
    after: { margin: '0 0 0 2em', color: new vscode.ThemeColor(color) },
    rangeBehavior: vscode.DecorationRangeBehavior.ClosedClosed,
  });
  const styles = {
    normal: style('editorCodeLens.foreground'), warn: style('editorWarning.foreground'), error: style('editorError.foreground'),
    network: style('charts.blue'), point: style('charts.purple'),
  };
  const bar = (color) => vscode.window.createTextEditorDecorationType({
    gutterIconPath: vscode.Uri.parse(`data:image/svg+xml;base64,${Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16"><rect x="5" y="3" width="6" height="10" rx="2" fill="${color}"/></svg>`).toString('base64')}`),
    gutterIconSize: 'contain',
    overviewRulerLane: vscode.OverviewRulerLane.Left,
  });
  const bars = { covered: bar('#3fb950'), partial: bar('#d29922'), uncovered: bar('#6e7681') };

  const styleOf = (v) => (v.level === 'error' ? 'error' : v.level === 'warn' ? 'warn' : v.kind === 'network' || v.kind === 'point' ? v.kind : 'normal');
  const visible = (v) => (v.kind !== 'network' || setting('showNetwork')) && (v.kind !== 'error' || setting('showErrors'));

  function hover(shown) {
    const md = new vscode.MarkdownString();
    md.isTrusted = { enabledCommands: ['openConsoleNinja.showLogs'] };
    for (const v of shown) {
      md.appendCodeblock(v.detail || v.text, v.kind === 'log' || v.kind === 'point' ? 'javascript' : 'text');
      const older = (v.history || []).slice(1);
      if (older.length) {
        md.appendMarkdown('**Earlier values**\n');
        md.appendCodeblock(older.map((h) => `${new Date(h.time).toLocaleTimeString()}  ${inlineText({ text: h.text }, 120)}`).join('\n'), 'text');
      }
    }
    return md.appendMarkdown('[Open Log Viewer](command:openConsoleNinja.showLogs)');
  }

  function draw(editor) {
    const doc = editor.document;
    if (doc.uri.scheme !== 'file') return;
    const groups = Object.fromEntries(LEVELS.map((l) => [l, []]));
    const on = setting('enabled');
    for (const [line, value] of on ? values.get(doc.uri.fsPath) : []) {
      if (line >= doc.lineCount) continue;
      value.code ??= doc.lineAt(line).text;
      const shown = [value, value.also].filter((v) => v && visible(v));
      if (!shown.length) continue;
      const end = doc.lineAt(line).range.end;
      groups[styleOf(shown[0])].push({
        range: new vscode.Range(end, end),
        hoverMessage: hover(shown),
        renderOptions: { after: { contentText: `→ ${shown.map((v) => inlineText(v, setting('maxLength'))).join('  |  ')}` } },
      });
    }
    for (const name of LEVELS) editor.setDecorations(styles[name], groups[name]);

    const lines = (on && setting('codeCoverage') && coverage.get(Values.key(doc.uri.fsPath))) || {};
    for (const name of Object.keys(bars)) {
      editor.setDecorations(bars[name], (lines[name] || []).filter((n) => n <= doc.lineCount).map((n) => new vscode.Range(n - 1, 0, n - 1, 0)));
    }
  }
  const drawAll = () => vscode.window.visibleTextEditors.forEach(draw);

  // ---- Log Viewer and status bar ----

  const viewer = new Viewer({
    all: () => history,
    clear,
    open: async ({ file, line }) => {
      if (!file) return;
      const at = new vscode.Range(Math.max(line - 1, 0), 0, Math.max(line - 1, 0), 0);
      await vscode.window.showTextDocument(vscode.Uri.file(file), { selection: at, preview: true });
    },
  });
  const item = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Right, 50);
  item.command = 'openConsoleNinja.menu';
  item.name = 'OpenConsoleNinja';
  function status() {
    const errors = history.filter((e) => e.kind === 'error').length;
    const on = setting('enabled');
    item.text = !on ? '$(debug-pause) Ninja' : errors ? `$(eye) Ninja $(error) ${errors}` : '$(eye) Ninja';
    item.tooltip = on ? `OpenConsoleNinja: ${history.length} events, ${errors} errors` : 'OpenConsoleNinja is paused';
    item.show();
  }

  function clear() {
    values.clear();
    coverage.clear();
    history = [];
    viewer.refresh();
    status();
    drawAll();
    save();
  }

  // ---- For AI agents: mcp.js reads this folder ----

  let saving = null;
  function save() {
    saving ??= setTimeout(() => {
      saving = null;
      try {
        const file = path.join(dir, 'history.json');
        fs.writeFileSync(file + '.new', JSON.stringify(history.slice(-1000)), { mode: 0o600 });
        fs.renameSync(file + '.new', file);
      } catch (e) { log.appendLine(`Could not save history: ${e.message}`); }
    }, 500);
  }
  function saveSession() {
    const folders = (vscode.workspace.workspaceFolders || []).map((f) => f.uri.fsPath);
    fs.writeFileSync(path.join(dir, 'session.json'), JSON.stringify({ pid: process.pid, folders }), { mode: 0o600 });
  }

  // ---- Events from the user's programs ----

  const isDirty = (key) => vscode.workspace.textDocuments.some((d) => d.isDirty && Values.key(d.uri.fsPath) === key);

  function receive(events) {
    // Line numbers are those of the saved file. While a file has unsaved
    // changes they may be off, so better no value than one on a wrong line.
    const unsaved = new Set(vscode.workspace.textDocuments.filter((d) => d.isDirty).map((d) => Values.key(d.uri.fsPath)));
    const fresh = [];
    for (const e of events) {
      const known = e.file && !unsaved.has(Values.key(e.file));
      if (e.kind === 'coverage') { if (known) coverage.set(Values.key(e.file), e); continue; }
      if (known) values.add(e);
      fresh.push({ id: nextId++, kind: e.kind, level: e.level, file: e.file, line: e.line, text: e.text, detail: e.detail, time: e.time });
    }
    if (fresh.length) {
      history = [...history, ...fresh].slice(-KEEP);
      viewer.add(fresh);
      status();
      save();
    }
    drawAll();
  }

  const timer = setInterval(() => {
    let events = [];
    try { events = reader.read(); } catch (e) { return void log.appendLine(`Could not read values: ${e.message}`); }
    if (events.length) receive(events);
  }, POLL_MS);

  // ---- Logpoints and coverage: hook.js reads control.json ----

  let points = [];
  let written = '';
  function control() {
    const next = points.filter((p) => isDirty(Values.key(p.file))); // their lines are not saved yet
    for (const b of vscode.debug.breakpoints) {
      if (!b.enabled || !b.logMessage || !b.location || b.location.uri.scheme !== 'file') continue;
      const file = b.location.uri.fsPath;
      if (isDirty(Values.key(file))) continue;
      try { next.push({ id: b.id, file, line: b.location.range.start.line + 1, code: toCode(b.logMessage) }); } catch (e) {
        log.appendLine(`Logpoint in ${file} is not valid: ${e.message}`);
      }
    }
    points = next;
    const text = JSON.stringify({ points, coverage: setting('codeCoverage') });
    if (text === written) return;
    written = text;
    const file = path.join(dir, 'control.json');
    fs.writeFileSync(file + '.new', text, { mode: 0o600 });
    fs.renameSync(file + '.new', file);
  }

  function toggleLogpoint() {
    const editor = vscode.window.activeTextEditor;
    if (!editor) return;
    const { document, selection } = editor;
    const range = selection.isEmpty ? document.getWordRangeAtPosition(selection.active) : selection;
    const text = range && document.getText(range).trim();
    const there = vscode.debug.breakpoints.filter((b) => b.logMessage && b.location
      && b.location.uri.toString() === document.uri.toString() && b.location.range.start.line === selection.active.line);
    if (there.length) return vscode.debug.removeBreakpoints(there);
    if (!text) return void vscode.window.showInformationMessage('Select a value first, then add a logpoint.');
    const at = new vscode.Location(document.uri, new vscode.Position(selection.active.line, 0));
    vscode.debug.addBreakpoints([new vscode.SourceBreakpoint(at, true, undefined, undefined, `${text.replace(/[{}]/g, '')}: {${text}}`)]);
  }

  const change = (name, value) => vscode.workspace.getConfiguration('openConsoleNinja').update(name, value, vscode.ConfigurationTarget.Global);
  const NEW_TERMINAL = 'This applies to programs started from a new terminal.';
  async function toggle(name, on, off) {
    const value = !setting(name);
    await change(name, value);
    vscode.window.showInformationMessage(`${value ? on : off} ${NEW_TERMINAL}`);
  }

  const mcp = path.join(__dirname, 'mcp.js');
  async function copyMcp() {
    await vscode.env.clipboard.writeText(JSON.stringify({ mcpServers: { 'open-console-ninja': { command: 'node', args: [mcp] } } }, null, 2));
    vscode.window.showInformationMessage('MCP configuration copied. Paste it into the settings of your AI tool.');
  }

  async function menu() {
    const items = [
      { label: '$(list-flat) Open Log Viewer', id: 'showLogs' },
      { label: '$(clear-all) Clear values', id: 'clear' },
      { label: setting('enabled') ? '$(debug-pause) Pause' : '$(play) Resume', id: 'toggle' },
      { label: `$(checklist) Turn code coverage ${setting('codeCoverage') ? 'off' : 'on'}`, id: 'toggleCoverage' },
      { label: '$(copy) Copy MCP configuration for AI tools', id: 'copyMcp' },
      { label: '$(gear) Settings', id: 'settings' },
    ];
    const picked = await vscode.window.showQuickPick(items, { title: 'OpenConsoleNinja' });
    if (picked) vscode.commands.executeCommand('openConsoleNinja.' + picked.id);
  }

  const commands = {
    clear, menu, copyMcp,
    showLogs: () => vscode.commands.executeCommand('openConsoleNinja.logs.focus'),
    toggle: () => toggle('enabled', 'OpenConsoleNinja is on.', 'OpenConsoleNinja is paused.'),
    toggleCoverage: () => toggle('codeCoverage', 'Code coverage is on.', 'Code coverage is off.'),
    toggleLogpoint,
    settings: () => vscode.commands.executeCommand('workbench.action.openSettings', 'openConsoleNinja'),
  };

  applyEnabled();
  saveSession();
  control();
  save();

  context.subscriptions.push(
    ...Object.values(styles), ...Object.values(bars), item, log,
    ...Object.entries(commands).map(([name, run]) => vscode.commands.registerCommand('openConsoleNinja.' + name, run)),
    vscode.window.registerWebviewViewProvider('openConsoleNinja.logs', viewer, { webviewOptions: { retainContextWhenHidden: true } }),
    vscode.window.onDidChangeVisibleTextEditors(drawAll),
    vscode.workspace.onDidChangeWorkspaceFolders(saveSession),
    vscode.debug.onDidChangeBreakpoints(control),
    vscode.workspace.onDidSaveTextDocument(control),
    vscode.workspace.onDidChangeConfiguration((e) => {
      if (!e.affectsConfiguration('openConsoleNinja')) return;
      if (e.affectsConfiguration('openConsoleNinja.enabled')) applyEnabled();
      control();
      drawAll();
    }),
    vscode.workspace.onDidChangeTextDocument((e) => {
      const file = e.document.uri.fsPath;
      if (!e.contentChanges.length || e.document.uri.scheme !== 'file') return;
      const hadCoverage = coverage.delete(Values.key(file));
      if (!values.get(file).size) { if (hadCoverage) drawAll(); return; }
      const lineAt = (n) => (n >= 0 && n < e.document.lineCount ? e.document.lineAt(n).text : undefined);
      for (const c of e.contentChanges) values.edit(file, c.range.start.line, c.range.end.line, c.text, lineAt);
      drawAll();
    }),
    { dispose() {
      clearInterval(timer);
      clearTimeout(saving);
      reader.close();
      fs.rmSync(dir, { recursive: true, force: true });
    } },
  );

  // VS Code 1.101 and later can offer the MCP server to its own AI chat.
  if (vscode.lm && vscode.lm.registerMcpServerDefinitionProvider) {
    context.subscriptions.push(vscode.lm.registerMcpServerDefinitionProvider('openConsoleNinja', {
      provideMcpServerDefinitions: () => [new vscode.McpStdioServerDefinition('OpenConsoleNinja', process.execPath, [mcp, dir], { ELECTRON_RUN_AS_NODE: '1' })],
    }));
  }

  return { values, coverage, dir, history: () => history, viewer }; // used by the tests
}

module.exports = { activate };
