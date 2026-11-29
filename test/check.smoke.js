// node test/check.smoke.js: NC Ops as NC Check's front end, against a stub of the VS Code API and the real NC Check
// (beside this repo, or NC_CHECK=path). The check command runs NC Check on NC Check's oops.nc example, then: the
// Problems panel has an error on each flagged line, the ops list shows air time, the toolpath view gets a mark per
// line, and the stock viewer opens. Skips when NC Check isn't set up here.
"use strict";
const Module = require("module");
const assert = require("assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const nc = require("../nccheck.js");

const folder = process.env.NC_CHECK || path.join(__dirname, "..", "..", "nc-check");
if (!nc.isNcCheckFolder(folder) || !nc.pythonFor(folder)) { console.log("skip: no NC Check set up at " + folder); process.exit(0); }

// a program with its bundle beside it, as a user would have it
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "ncops-front-"));
const ex = path.join(folder, "examples", "five-sides");
fs.mkdirSync(path.join(tmp, "bundle"));
for (const f of fs.readdirSync(ex)) if (!f.endsWith(".nc")) fs.copyFileSync(path.join(ex, f), path.join(tmp, "bundle", f));
const file = path.join(tmp, "oops.nc");
fs.copyFileSync(path.join(ex, "oops.nc"), file);
const text = fs.readFileSync(file, "utf8"), lines = text.split(/\r?\n/);

const settings = { inlineTimes: true, showTimesInList: true, followScroll: true, fileExtensions: [".nc"], recomputeDelayMs: 10, colorCode: true,
  "check.folder": folder, "check.voxel": 1, "check.useGpu": false };
const handlers = {}, commands = {}, diagSets = [], panels = [], messages = [];
const on = (name) => (fn) => { (handlers[name] = handlers[name] || []).push(fn); return { dispose() {} }; };
class Emitter { constructor() { this.l = []; this.event = (f) => this.l.push(f); } fire(x) { this.l.forEach((f) => f(x)); } }
class Range { constructor(a, b, c, d) { this.start = { line: a, character: b }; this.end = { line: c, character: d }; } }
const doc = { uri: { toString: () => "file:///" + file, fsPath: file, scheme: "file" }, fileName: file, languageId: "gcode", version: 1,
  isUntitled: false, isDirty: false, isClosed: false, getText: () => text, lineCount: lines.length,
  lineAt: (i) => ({ text: lines[i], range: new Range(i, 0, i, lines[i].length) }) };
const editor = { document: doc, visibleRanges: [new Range(0, 0, 40, 0)], selection: { active: { line: 0 } }, setDecorations() {}, viewColumn: 1 };
let treeProvider, toolpathProvider;
const mkWebview = () => { const w = { got: [], options: {}, cspSource: "vscode-resource:", asWebviewUri: (u) => "vscode-resource:" + u.fsPath,
  set html(h) { this.h = h; }, get html() { return this.h; }, postMessage: (m) => { w.got.push(m); return Promise.resolve(true); }, onDidReceiveMessage: (f) => { w.send = f; } }; return w; };
const vscode = {
  EventEmitter: Emitter, Range, Position: class { constructor(l, c) { this.line = l; this.character = c; } }, Selection: class {},
  ThemeIcon: class { constructor(id) { this.id = id; } }, ThemeColor: class { constructor(id) { this.id = id; } },
  MarkdownString: class { constructor(v) { this.value = v || ""; } appendMarkdown(s) { this.value += s; } },
  TreeItem: class { constructor(label) { this.label = label; } }, TreeItemCollapsibleState: { None: 0 }, Hover: class {},
  OverviewRulerLane: { Left: 1 }, StatusBarAlignment: { Right: 2 }, ConfigurationTarget: { Global: 1 }, ViewColumn: { Beside: -2 },
  TextEditorRevealType: { AtTop: 3 }, RelativePattern: class {}, Uri: { file: (p) => ({ fsPath: p }), parse: (u) => u },
  Diagnostic: class { constructor(range, message, severity) { this.range = range; this.message = message; this.severity = severity; } },
  DiagnosticSeverity: { Error: 0, Warning: 1 }, ProgressLocation: { Notification: 15 },
  languages: { registerHoverProvider: () => ({ dispose() {} }), createDiagnosticCollection: () => ({ set: (u, l) => diagSets.push(l), delete() {}, dispose() {} }) },
  env: { openExternal: () => Promise.resolve(true) },
  workspace: {
    getConfiguration: () => ({ get: (k) => settings[k] ?? null, update: (k, v) => { settings[k] = v; return Promise.resolve(); } }),
    workspaceFolders: [], createFileSystemWatcher: () => ({ onDidChange() {}, onDidCreate() {}, dispose() {} }), textDocuments: [doc],
    onDidChangeTextDocument: on("docChange"), onDidCloseTextDocument: on("close"), onDidChangeConfiguration: on("cfg"),
  },
  window: {
    activeTextEditor: editor, visibleTextEditors: [editor],
    createTextEditorDecorationType: (o) => ({ o, dispose() {} }),
    createTreeView: (id, o) => { treeProvider = o.treeDataProvider; return { visible: true, message: "", reveal: () => Promise.resolve(), dispose() {} }; },
    createStatusBarItem: () => ({ show() {}, hide() {}, dispose() {} }),
    createOutputChannel: () => ({ appendLine() {}, clear() {}, show() {}, dispose() {} }),
    createWebviewPanel: (id, title) => { const w = mkWebview(); const p = { id, title, webview: w, reveal() {}, onDidDispose() {}, onDidChangeViewState() {}, visible: true }; panels.push(p); return p; },
    registerWebviewViewProvider: (id, p) => { if (id === "ncOps.toolpath") toolpathProvider = p; return { dispose() {} }; },
    onDidChangeActiveTextEditor: on("active"), onDidChangeVisibleTextEditors: on("visible"),
    onDidChangeTextEditorVisibleRanges: on("scroll"), onDidChangeTextEditorSelection: on("sel"),
    showTextDocument: () => Promise.resolve(editor),
    withProgress: (o, cb) => cb({ report() {} }, { isCancellationRequested: false, onCancellationRequested() {} }),
    showInformationMessage: (m) => { messages.push(m); return Promise.resolve(undefined); },
    showWarningMessage: (m, ...b) => { messages.push(m); return Promise.resolve(b.includes("Open the stock viewer") ? "Open the stock viewer" : undefined); },
    showErrorMessage: (m) => { messages.push("ERROR " + m); return Promise.resolve(undefined); },
    showOpenDialog: () => Promise.resolve(undefined),
  },
  commands: { registerCommand: (id, f) => { commands[id] = f; return { dispose() {} }; }, executeCommand: (id, ...a) => Promise.resolve(commands[id] && commands[id](...a)) },
};
const orig = Module._load;
Module._load = function (r, ...a) { return r === "vscode" ? vscode : orig.call(this, r, ...a); };
const ext = require("../extension.js");
const state = {};
ext.activate({ subscriptions: [], asAbsolutePath: (p) => path.join(__dirname, "..", p),
  workspaceState: { get: (k) => state[k], update: (k, v) => { state[k] = v; return Promise.resolve(); } } });
const tv = mkWebview();
toolpathProvider.resolveWebviewView({ visible: true, webview: tv, onDidChangeVisibility() {}, onDidDispose() {} });
tv.send({ type: "ready" });

(async () => {
  assert.ok(tv.got.some((m) => m.type === "check" && !m.checked), "no check yet");
  await commands["ncOps.check"]();
  assert.ok(!messages.some((m) => m.startsWith("ERROR")), messages.join("\n"));
  assert.match(messages.find((m) => /NC Check found/.test(m)) || "", /NC Check found 10 problems on 6 lines/);
  assert.strictEqual(state["ncOps.bundle:" + file], path.join(tmp, "bundle"), "the bundle beside the program was found and remembered");
  // the Problems panel: an error on each flagged line
  const diags = diagSets[diagSets.length - 1];
  const at = (n) => lines.findIndex((l) => l.startsWith(n + " "));
  const on_ = (n) => diags.filter((d) => d.range.start.line === at(n)).map((d) => d.message);
  assert.deepStrictEqual(on_("N11"), ["Rapid through material (T1, 531 voxels at 1 mm)"]);
  assert.ok(on_("N14").some((m) => /^Gouges the part/.test(m)) && on_("N14").some((m) => /^Holder hits stock/.test(m)), on_("N14"));
  assert.ok(on_("N18").some((m) => /^Tool touches the vise/.test(m)), on_("N18"));
  // the ops list: air and problems
  const items = treeProvider.getChildren().map((o) => treeProvider.getTreeItem(o));
  const m3 = items.find((it) => /Mistake 3/.test(it.label.label || it.label));
  assert.match(m3.description, /T1  ·  100% air  ·  ⚠ 3/);
  assert.match(m3.tooltip.value, /NC Check: cut 0\.0 cm³, air at feed 100%/);
  // the toolpath view: one mark per flagged line
  const ck = tv.got.filter((m) => m.type === "check").pop();
  assert.ok(ck.checked && ck.total === 10 && ck.marks.length === 6, JSON.stringify(ck).slice(0, 300));
  assert.ok(ck.marks.find((k) => k.line === at("N14")).types.includes("gouge"));
  // the stock viewer opened (the warning's button)
  await new Promise((r) => setTimeout(r, 20));
  const sp = panels.find((p) => p.id === "ncOps.stock");
  assert.ok(sp && /NC Check · in-stock simulation/.test(sp.webview.html), "the stock viewer");
  // clearing the results
  await commands["ncOps.clearCheck"]();
  const ck2 = tv.got.filter((m) => m.type === "check").pop();
  assert.ok(!ck2.checked && ck2.marks.length === 0);
  console.log(`check front end ok: ${diags.length} problems on ${new Set(diags.map((d) => d.range.start.line)).size} lines, ${ck.marks.length} marks, stock viewer opened`);
  fs.rmSync(tmp, { recursive: true, force: true });
})().catch((e) => { console.error(e); process.exit(1); });
