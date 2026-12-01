// node test/smoke.js [program.hnc]: run activate() against a stub of the vscode API, open the program, scroll it,
// flip the toggles, and print what the panel, the list and the inline times would show.
"use strict";
const Module = require("module");
const fs = require("fs");
const path = require("path");

const file = process.argv[2] || path.join(__dirname, "..", "examples", "demo.nc");
const text = fs.readFileSync(file, "utf8");
const lines = text.split(/\r?\n/);
const settings = { colorCode: true, explainCodes: true, inlineTimes: true, showTimesInList: true, followScroll: true, fileExtensions: [".hnc"], machineFile: "", recomputeDelayMs: 10 };
const handlers = {};
const on = (name) => (fn) => { (handlers[name] = handlers[name] || []).push(fn); return { dispose() {} }; };
const posted = [], decos = [], revealed = [], colors = {};
let statusBar = null;
const model = require("../model");
let hover = null;
class Emitter { constructor() { this.l = []; this.event = (f) => this.l.push(f); } fire(x) { this.l.forEach((f) => f(x)); } }
class Range { constructor(a, b, c, d) { this.start = { line: a, character: b }; this.end = { line: c, character: d }; } }
let webviewProvider, treeProvider;
const providers = {}, panels = [];
const mkWebview = () => { const w = { got: [], options: {}, cspSource: "vscode-resource:", asWebviewUri: (u) => "vscode-resource:" + u.fsPath,
  set html(h) { this.h = h; }, get html() { return this.h; }, postMessage: (m) => { w.got.push(m); return Promise.resolve(true); }, onDidReceiveMessage: (f) => { w.send = f; } }; return w; };
const doc = { uri: { toString: () => "file:///" + file, fsPath: file, scheme: "file" }, fileName: file, languageId: "gcode", version: 1,
  getText: () => text, lineCount: lines.length, lineAt: (i) => ({ text: lines[i] }) };
const editor = { document: doc, visibleRanges: [new Range(0, 0, 40, 0)], selection: { active: { line: 0 } },
  setDecorations: (t, o) => { if (t.o.gutterIconPath) decos.push(o); else colors[t.key] = o; }, viewColumn: 1 };
const treeView = { visible: true, message: "", reveal: (el) => { revealed.push(el.name); return Promise.resolve(); }, dispose() {} };
const commands = {};
const vscode = {
  EventEmitter: Emitter, Range, Position: class { constructor(l, c) { this.line = l; this.character = c; } },
  Selection: class { constructor(a) { this.active = a; } }, ThemeIcon: class { constructor(id) { this.id = id; } }, ThemeColor: class { constructor(id) { this.id = id; } },
  MarkdownString: class { constructor(v) { this.value = v || ""; } appendMarkdown(s) { this.value += s; } },
  TreeItem: class { constructor(label) { this.label = label; } }, TreeItemCollapsibleState: { None: 0 },
  OverviewRulerLane: { Left: 1 }, StatusBarAlignment: { Right: 2 }, ConfigurationTarget: { Global: 1 },
  TextEditorRevealType: { AtTop: 3, InCenterIfOutsideViewport: 2 }, ViewColumn: { Beside: -2 }, RelativePattern: class {}, Uri: { file: (p) => ({ fsPath: p }) },
  Hover: class { constructor(md) { this.md = md; } },
  languages: { registerHoverProvider: (sel, p) => { hover = p; return { dispose() {} }; }, createDiagnosticCollection: () => ({ set() {}, delete() {}, dispose() {} }) },
  workspace: {
    getConfiguration: () => ({ get: (k) => settings[k] ?? null, update: (k, v) => { settings[k] = v; handlers.cfg.forEach((f) => f({ affectsConfiguration: (s) => s === "ncOps" || ("ncOps." + k).startsWith(s) })); return Promise.resolve(); } }),
    workspaceFolders: [], createFileSystemWatcher: () => ({ onDidChange() {}, onDidCreate() {}, dispose() {} }),
    onDidChangeTextDocument: on("docChange"), onDidCloseTextDocument: on("close"), onDidChangeConfiguration: on("cfg"),
  },
  window: {
    activeTextEditor: editor, visibleTextEditors: [editor],
    createTextEditorDecorationType: (o) => ({ o, key: (o.color ? o.color.id : "") + (o.fontWeight ? "Bold" : ""), dispose() {} }),
    createTreeView: (id, o) => { treeProvider = o.treeDataProvider; return treeView; },
    createStatusBarItem: () => (statusBar = { show() {}, hide() {}, dispose() {} }),
    createOutputChannel: () => ({ appendLine() {}, clear() {}, show() {}, dispose() {} }),
    registerWebviewViewProvider: (id, p) => { providers[id] = p; if (id === "ncOps.timeline") webviewProvider = p; return { dispose() {} }; },
    createWebviewPanel: (id, title) => { const w = mkWebview(); panels.push({ id, title, w }); return { webview: w, visible: true, reveal() {}, onDidChangeViewState() {}, onDidDispose() {}, set iconPath(v) {} }; },
    onDidChangeActiveTextEditor: on("active"), onDidChangeVisibleTextEditors: on("visible"),
    onDidChangeTextEditorVisibleRanges: on("scroll"), onDidChangeTextEditorSelection: on("sel"),
    showTextDocument: () => Promise.resolve(editor),
  },
  commands: { registerCommand: (id, f) => { commands[id] = f; return { dispose() {} }; }, executeCommand: (id, ...a) => commands[id] && commands[id](...a) },
};
const origLoad = Module._load;
Module._load = function (req, ...rest) { return req === "vscode" ? vscode : origLoad.call(this, req, ...rest); };

const ext = require("../extension.js");
ext.activate({ subscriptions: [], asAbsolutePath: (p) => path.join(__dirname, "..", p), workspaceState: { get() {}, update() { return Promise.resolve(); } } });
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
  // the toolpath view: geometry on ready, the editor line follows, a clicked move goes to its line, open large
  const tv = mkWebview();
  providers["ncOps.toolpath"].resolveWebviewView({ visible: true, webview: tv, onDidChangeVisibility() {}, onDidDispose() {} });
  if (!/toolpath.js/.test(tv.h) || !/Content-Security-Policy/.test(tv.h)) throw new Error("toolpath html");
  tv.send({ type: "ready" });
  const prog = tv.got.find((m) => m.type === "program");
  if (!prog || prog.n < 100 || prog.pos.length !== 6 * prog.n || prog.ops.length !== 5) throw new Error("no program sent: " + JSON.stringify(prog && prog.n));
  if (!prog.t0 || prog.t0.length !== prog.n || Math.abs(prog.total - 472.65) > 0.5 || !(prog.ops[1].seconds > 100)) throw new Error("playback times: " + prog.total);
  // playback: "reveal" moves the editor's cursor to the line, without the goto's focus change
  let revealed2 = null; editor.revealRange = (r) => { revealed2 = typeof r.start.line === "object" ? r.start.line.line : r.start.line; };
  tv.send({ type: "reveal", line: 300 });
  if (revealed2 !== 300 || editor.selection.active.line !== 300) throw new Error("reveal");
  editor.selection = { active: { line: 200 } }; editor.visibleRanges = [new Range(180, 0, 220, 0)];
  handlers.sel.forEach((f) => f({ textEditor: editor }));
  await new Promise((r) => setTimeout(r, 60));
  const curMsg = tv.got.filter((m) => m.type === "cursor").pop();
  if (!curMsg || curMsg.line !== 200) throw new Error("cursor not followed: " + JSON.stringify(curMsg));
  tv.send({ type: "peek", line: 200 });
  const pk = tv.got.filter((m) => m.type === "peek").pop();
  if (pk.text !== lines[200].trim()) throw new Error("peek");
  let went = null; const sd = vscode.window.showTextDocument;
  vscode.window.showTextDocument = () => Promise.resolve({ set selection(x) { went = x; }, revealRange() {} });
  tv.send({ type: "goto", line: prog.line[Math.floor(prog.n / 2)] });
  await new Promise((r) => setTimeout(r, 10));
  vscode.window.showTextDocument = sd;
  if (!went) throw new Error("goto from the toolpath did nothing");
  const n0 = tv.got.filter((m) => m.type === "program").length;
  tv.send({ type: "ready" });
  if (tv.got.filter((m) => m.type === "program").length !== n0 + 1) throw new Error("a reloaded view gets the program again");
  tv.send({ type: "openLarge" });
  if (panels.length !== 1 || panels[0].title !== "Toolpath" || !/data-panel="1"/.test(panels[0].w.h)) throw new Error("open large");
  panels[0].w.send({ type: "ready" });
  if (!panels[0].w.got.some((m) => m.type === "program")) throw new Error("the large view has no program");
  console.log("toolpath view: " + prog.n + " moves, follows the cursor, click goes to the line, opens large");
  // color-coded G-code: the rapid on N6 is red, the cut on N9 blue, comments, tools; hovers explain codes
  editor.visibleRanges = [new Range(0, 0, 40, 0)];
  await commands["ncOps.refresh"]();
  const at = (key, line) => (colors[key] || []).filter((r) => r.start.line === line).map((r) => lines[line].slice(r.start.character, r.end.character));
  const l6 = lines.findIndex((x) => x.startsWith("N6 ")), l9 = lines.findIndex((x) => x.startsWith("N9 ")), l7 = lines.findIndex((x) => x.startsWith("N7 "));
  if (at("ncOps.rapidBold", l6).join() !== "G0" || at("ncOps.rapid", l6).join(" ") !== "X-1.2 Y0. Z1.") throw new Error("rapid colors: " + at("ncOps.rapid", l6));
  if (at("ncOps.rapid", l7).join() !== "Z0.1") throw new Error("modal rapid");
  if (at("ncOps.cutting", l9).join(" ") !== "X7.2 Y0.") throw new Error("cut colors: " + at("ncOps.cutting", l9));
  if (!at("ncOps.toolBold", lines.findIndex((x) => / T1 M6/.test(x))).length) throw new Error("tool colors");
  const h = hover.provideHover(doc, { line: l7, character: 4 });
  if (!h || !/rapid/.test(h.md.value)) throw new Error("hover: " + JSON.stringify(h) + " line " + JSON.stringify(lines[l7]));
  const shown = "N6 rapid " + at("ncOps.rapid", l6).join(" ") + ", N9 cut " + at("ncOps.cutting", l9).join(" ");
  settings.colorCode = false; await commands["ncOps.refresh"]();
  if ((colors["ncOps.rapid"] || []).length) throw new Error("colors stay on when turned off");
  settings.colorCode = true;
  console.log("color-coded: " + shown + "; hover: " + h.md.value.slice(0, 40));
  // the runtime panel follows the highlighted line and says when the program ends; the go-to box
  editor.selection = { active: { line: 1254 } }; editor.visibleRanges = [new Range(1240, 0, 1280, 0)];
  handlers.sel.forEach((f) => f({ textEditor: editor }));
  await new Promise((r) => setTimeout(r, 60));
  const st = posted.filter((m) => m && m.ops).pop();
  if (st.line !== 1255 || !st.atCursor) throw new Error("runtime panel not at the highlighted line: " + st.line);
  if (Math.abs(st.leftProgramS - (472.65 - 325)) > 3 || !(st.leftOpS > 30 && st.leftOpS < 50)) throw new Error("time left: " + st.leftProgramS + " / " + st.leftOpS);
  const page = webviewProvider.view.webview.h;
  if (!/class="pos" id="ps' \+ i/.test(page) || !/ps\.style\.left/.test(page)) throw new Error("op position line missing");
  if (!/Program ends at/.test(page) || !/id="go"/.test(page) || !/setInterval\(tick, 1000\)/.test(page)) throw new Error("ends-at / go-to box missing");
  if (!/^\$\(clock\).*ends \d/.test(statusBar.text)) throw new Error("status bar: " + statusBar.text);
  let target = -1; const g0 = commands["ncOps.goto"]; commands["ncOps.goto"] = (l) => { target = l; };
  msgHandler({ type: "gotoText", text: "N9" });
  const n9 = lines.findIndex((x) => /^N9\b/.test(x));
  if (target !== n9 || n9 < 0) throw new Error("N9 -> " + target + ", expected " + n9);
  msgHandler({ type: "gotoText", text: "300" });
  if (target !== 299) throw new Error("line 300 -> " + target);
  msgHandler({ type: "gotoText", text: "N999999" });
  commands["ncOps.goto"] = g0;
  // dragging the op's line: the cursor goes to the line running at that point of the op
  const r0 = st.ops, k = st.current, o = r0[k];
  msgHandler({ type: "seek", op: k, frac: 0.5 });
  const sl = editor.selection.active.line, sst = posted.filter((m) => m && m.ops);
  msgHandler({ type: "seek", op: k, frac: 0 });
  if (editor.selection.active.line !== o.line) throw new Error("seek 0 -> " + editor.selection.active.line + ", expected the op line " + o.line);
  msgHandler({ type: "seek", op: k, frac: 1 });
  const last = k + 1 < r0.length ? r0[k + 1].line - 1 : lines.length - 1;
  if (!(sl > o.line && sl < editor.selection.active.line && editor.selection.active.line <= last)) throw new Error("seek 0.5 -> " + sl + ", 1 -> " + editor.selection.active.line + " in " + o.line + ".." + last);
  if (!/type: 'seek'/.test(page) || !/setPointerCapture/.test(page)) throw new Error("the op line is not draggable");
  console.log(`drag the op line: 0 -> line ${o.line + 1}, 0.5 -> line ${sl + 1}, 1 -> line ${editor.selection.active.line + 1}`);
  if (target !== 299 || !posted.some((m) => m && m.type === "gotoMiss")) throw new Error("a missing N number should say so");
  console.log(`runtime at line ${st.line}: ${model.dur(st.leftProgramS)} to go, op ${model.dur(st.leftOpS)}; status "${statusBar.text}"; go to N9 -> line ${n9 + 1}, line 300, N999999 not found`);
  console.log("smoke ok");
})().catch((e) => { console.error(e); process.exit(1); });
