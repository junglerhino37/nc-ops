// node test/smoke.js [program.hnc]: run activate() against a stub of the vscode API, open the program, scroll it,
// flip the toggles, and print what the panel, the list and the inline times would show.
"use strict";
const Module = require("module");
const fs = require("fs");
const path = require("path");

const file = process.argv[2] || path.join(__dirname, "..", "examples", "demo.nc");
const text = fs.readFileSync(file, "utf8");
const lines = text.split(/\r?\n/);
const settings = { inlineTimes: true, showTimesInList: true, followScroll: true, fileExtensions: [".hnc"], machineFile: "", recomputeDelayMs: 10 };
const handlers = {};
const on = (name) => (fn) => { (handlers[name] = handlers[name] || []).push(fn); return { dispose() {} }; };
const posted = [], decos = [], revealed = [];
class Emitter { constructor() { this.l = []; this.event = (f) => this.l.push(f); } fire(x) { this.l.forEach((f) => f(x)); } }
class Range { constructor(a, b, c, d) { this.start = { line: a, character: b }; this.end = { line: c, character: d }; } }
let webviewProvider, treeProvider;
const doc = { uri: { toString: () => "file:///" + file, fsPath: file, scheme: "file" }, fileName: file, languageId: "gcode", version: 1,
  getText: () => text, lineCount: lines.length, lineAt: (i) => ({ text: lines[i] }) };
const editor = { document: doc, visibleRanges: [new Range(0, 0, 40, 0)], selection: { active: { line: 0 } },
  setDecorations: (t, o) => decos.push(o), viewColumn: 1 };
const treeView = { visible: true, message: "", reveal: (el) => { revealed.push(el.name); return Promise.resolve(); }, dispose() {} };
const commands = {};
const vscode = {
  EventEmitter: Emitter, Range, Position: class { constructor(l, c) { this.line = l; this.character = c; } },
  Selection: class {}, ThemeIcon: class { constructor(id) { this.id = id; } }, ThemeColor: class { constructor(id) { this.id = id; } },
  MarkdownString: class { constructor() { this.value = ""; } appendMarkdown(s) { this.value += s; } },
  TreeItem: class { constructor(label) { this.label = label; } }, TreeItemCollapsibleState: { None: 0 },
  OverviewRulerLane: { Left: 1 }, StatusBarAlignment: { Right: 2 }, ConfigurationTarget: { Global: 1 },
  TextEditorRevealType: { AtTop: 3 }, RelativePattern: class {}, Uri: { file: (p) => ({ fsPath: p }) },
  workspace: {
    getConfiguration: () => ({ get: (k) => settings[k] ?? null, update: (k, v) => { settings[k] = v; handlers.cfg.forEach((f) => f({ affectsConfiguration: (s) => s === "ncOps" || ("ncOps." + k).startsWith(s) })); return Promise.resolve(); } }),
    workspaceFolders: [], createFileSystemWatcher: () => ({ onDidChange() {}, onDidCreate() {}, dispose() {} }),
    onDidChangeTextDocument: on("docChange"), onDidCloseTextDocument: on("close"), onDidChangeConfiguration: on("cfg"),
  },
  window: {
    activeTextEditor: editor, visibleTextEditors: [editor],
    createTextEditorDecorationType: () => ({ dispose() {} }),
    createTreeView: (id, o) => { treeProvider = o.treeDataProvider; return treeView; },
    createStatusBarItem: () => ({ show() {}, hide() {}, dispose() {} }),
    registerWebviewViewProvider: (id, p) => { webviewProvider = p; return { dispose() {} }; },
    onDidChangeActiveTextEditor: on("active"), onDidChangeVisibleTextEditors: on("visible"),
    onDidChangeTextEditorVisibleRanges: on("scroll"), onDidChangeTextEditorSelection: on("sel"),
    showTextDocument: () => Promise.resolve(editor),
  },
  commands: { registerCommand: (id, f) => { commands[id] = f; return { dispose() {} }; }, executeCommand: (id, ...a) => commands[id] && commands[id](...a) },
};
const origLoad = Module._load;
Module._load = function (req, ...rest) { return req === "vscode" ? vscode : origLoad.call(this, req, ...rest); };

const ext = require("../extension.js");
ext.activate({ subscriptions: [], asAbsolutePath: (p) => path.join(__dirname, "..", p) });
// the webview resolves and says ready
let msgHandler;
webviewProvider.resolveWebviewView({ visible: true, onDidChangeVisibility() {},
  webview: { options: {}, set html(h) { this.h = h; }, postMessage: (m) => posted.push(m), onDidReceiveMessage: (f) => (msgHandler = f) } });
msgHandler({ type: "ready" });

const items = treeProvider.getChildren().map((op) => treeProvider.getTreeItem(op));
console.log("list:", treeView.message);
for (const it of items) console.log("  ", (it.label.label || it.label).padEnd(50), it.description);
const inline = decos[decos.length - 1];
console.log("inline:", inline.map((d) => d.renderOptions && d.renderOptions.after.contentText.trim()).join(" | "));

async function scrollTo(line) {
  editor.visibleRanges = [new Range(line, 0, line + 40, 0)];
  handlers.scroll.forEach((f) => f({ textEditor: editor }));
  await new Promise((r) => setTimeout(r, 60));
  const s = posted[posted.length - 1];
  console.log(`scroll to line ${line + 1}: ${s.block} runtime ${s.hereHms}, op ${s.current + 1} ${s.current >= 0 ? s.ops[s.current].name : "-"}, ${s.intoDur} in, ${s.leftDur} left`);
}
(async () => {
  for (const l of [0, Math.floor(lines.length / 3), Math.floor(lines.length * 2 / 3), lines.length - 5]) await scrollTo(l);
  const lastOp = lines.map((x, i) => [x, i]).filter(([x]) => /^\([^T ]/.test(x)).pop();
  await scrollTo(lastOp[1] - 4);
  console.log("tree followed:", revealed.join(" -> "));
  await commands["ncOps.toggleInline"]();
  const off = decos[decos.length - 1];
  console.log("inline after toggle:", off.every((d) => !d.renderOptions) ? "off (bookmark highlight only)" : "STILL ON");
  await commands["ncOps.toggleListTimes"]();
  { const it = treeProvider.getTreeItem(treeProvider.getChildren()[0]); console.log("list after toggle:", it.label.label || it.label, "|", it.description); }
  console.log("model:", posted[posted.length - 1].model);
  console.log("smoke ok");
})().catch((e) => { console.error(e); process.exit(1); });
