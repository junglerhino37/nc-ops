"use strict";
const vscode = require("vscode");
const fs = require("fs");
const os = require("os");
const path = require("path");
const model = require("./model.js");
const calibrate = require("./calibrate.js");
const { Viewer } = require("./viewer.js");
const hl = require("./highlight.js");
const nccheck = require("./nccheck.js");

const cache = new Map(); // uri -> {version, result}
let machine = { params: {}, source: "built-in defaults", file: null };
let machineWatcher = null;

function cfg() { return vscode.workspace.getConfiguration("ncOps"); }

function isNc(doc) {
  if (!doc || doc.uri.scheme === "output") return false;
  if (doc.languageId === "gcode") return true;
  if (doc.isUntitled && /(NC OPS TEST)/.test(doc.lineAt(Math.min(1, doc.lineCount - 1)).text)) return true;
  const ext = path.extname(doc.fileName).toLowerCase();
  return (cfg().get("fileExtensions") || []).map((e) => e.toLowerCase()).includes(ext);
}

function ncEditor() {
  const e = vscode.window.activeTextEditor;
  if (e && isNc(e.document)) return e;
  return vscode.window.visibleTextEditors.find((x) => isNc(x.document));
}

// ---------- machine numbers: built-in defaults, an optional machine JSON, then settings ----------

function findMachineFile() {
  let set = (cfg().get("machineFile") || "").trim();
  if (!set) return null;
  const ws = (vscode.workspace.workspaceFolders || [])[0];
  set = set.replace(/^~(?=$|[\\/])/, os.homedir()).replace(/\$\{workspaceFolder\}/g, ws ? ws.uri.fsPath : "");
  try { return fs.statSync(set).isFile() ? set : null; } catch { return null; }
}

function loadMachine() {
  const file = findMachineFile();
  const params = {};
  let source = "built-in defaults (Hurco VM10Ui)";
  if (file) {
    try {
      const d = JSON.parse(fs.readFileSync(file, "utf8"));
      const mf = d.motion_fit || {}, fz = d.fusion_machining_time || {};
      const num = (v) => (typeof v === "number" && isFinite(v) ? v : undefined);
      params.rapidIpm = num(d.rapid_ipm);
      params.accelInS2 = num(mf.accel_in_s2);
      params.junctionDeviationIn = num(mf.junction_deviation_in);
      params.toolChangeS = num(mf.tool_change_s) ?? num(fz.tool_change_time_s);
      params.zHomeS = num(mf.op_change_same_tool_s) ?? num(mf.z_home_s);
      params.programStartS = num(mf.program_start_s);
      for (const k of Object.keys(params)) if (params[k] === undefined) delete params[k];
      source = path.basename(file);
    } catch (e) {
      source = `built-in defaults (could not read ${path.basename(file)}: ${e.message})`;
    }
  }
  // explicit user settings win over the machine file
  const c = cfg();
  for (const [key, setting] of [["rapidIpm", "motion.rapidIpm"], ["accelInS2", "motion.accelInS2"],
    ["junctionDeviationIn", "motion.junctionDeviationIn"], ["toolChangeS", "motion.toolChangeS"],
    ["zHomeS", "motion.zHomeS"], ["programStartS", "motion.programStartS"]]) {
    const v = c.get(setting);
    if (typeof v === "number") { params[key] = v; source = source + " + settings"; }
  }
  machine = { params, source: source.replace(/( \+ settings)+/, " + settings"), file };
  if (machineWatcher) { machineWatcher.dispose(); machineWatcher = null; }
  if (file) {
    machineWatcher = vscode.workspace.createFileSystemWatcher(
      new vscode.RelativePattern(vscode.Uri.file(path.dirname(file)), path.basename(file)));
    const reload = () => { loadMachine(); cache.clear(); refreshAll(); };
    machineWatcher.onDidChange(reload);
    machineWatcher.onDidCreate(reload);
  }
}

let headerWarned = false;
function opHeaderRegex() {
  const s = (cfg().get("opHeaderPattern") || "").trim();
  if (!s) return null;
  try { return new RegExp(s); } catch (e) {
    if (!headerWarned) { headerWarned = true; vscode.window.showWarningMessage(`NC Ops: ncOps.opHeaderPattern is not a valid regular expression (${e.message}); using the default rule.`); }
    return null;
  }
}

function result(doc) {
  if (!isNc(doc)) return null;
  const key = doc.uri.toString();
  const hit = cache.get(key);
  if (hit && hit.version === doc.version) return hit.result;
  const r = model.analyze(doc.getText(), machine.params, { opHeader: opHeaderRegex() });
  cache.set(key, { version: doc.version, result: r });
  return r;
}

// ---------- the bookmark list ----------

class OpsTree {
  constructor() {
    this._ev = new vscode.EventEmitter();
    this.onDidChangeTreeData = this._ev.event;
    this.items = [];
    this.doc = null;
  }
  refresh() { this._ev.fire(); }
  getParent() { return undefined; }
  getTreeItem(op) {
    const showTime = cfg().get("showTimesInList");
    // the time leads the label so a narrow panel cuts the name, not the time
    const label = showTime ? `${model.dur(op.seconds)}  ${op.name}` : op.name;
    const it = new vscode.TreeItem(showTime ? { label, highlights: [[0, model.dur(op.seconds).length]] } : label,
      vscode.TreeItemCollapsibleState.None);
    it.id = `${this.doc ? this.doc.uri.toString() : ""}#${op.index}:${op.line}`;
    it.iconPath = new vscode.ThemeIcon(op.toolChange ? "bookmark" : "circle-small-filled");
    const tool = op.tool ? `T${op.tool}` : "";
    const ck = checkResults(this.doc), ca = ck && ck.ops.get(op.name);
    it.description = tool + (ca ? `  ·  ${Math.round(ca.airPct)}% air` + (ca.events ? `  ·  ⚠ ${ca.events}` : "") : "");
    const md = new vscode.MarkdownString(undefined, true);
    md.appendMarkdown(`**${op.name}**\n\n`);
    md.appendMarkdown(`$(clock) ${model.dur(op.seconds)}  ·  starts at runtime ${model.hms(op.start)}, ends ${model.hms(op.start + op.seconds)}\n\n`);
    md.appendMarkdown(`feed ${model.dur(op.feedS)}  ·  rapid ${model.dur(op.rapidS)}  ·  tool change / Z home ${model.dur(op.fixed)}\n\n`);
    if (op.tool) md.appendMarkdown(`T${op.tool}${op.toolDesc ? ` — ${op.toolDesc}` : ""}${op.toolChange ? "" : " (no tool change)"}\n\n`);
    if (ca) md.appendMarkdown(`$(shield) NC Check: cut ${ca.cutCm3.toFixed(1)} cm³, air at feed ${Math.round(ca.airPct)}% (${model.dur(ca.airS)} of ${model.dur(ca.feedS)})${ca.events ? `, **${ca.events} move${ca.events === 1 ? "" : "s"} with problems**` : ""}${ck.stale ? " (the check is older than the file)" : ""}\n\n`);
    md.appendMarkdown(`line ${op.line + 1}`);
    it.tooltip = md;
    it.command = { command: "ncOps.goto", title: "Go to operation", arguments: [op.line] };
    return it;
  }
  getChildren(el) {
    if (el) return [];
    return this.items;
  }
}

// ---------- the panel that follows the scroll ----------

class TimelineView {
  constructor(ctx) { this.ctx = ctx; this.view = null; this.last = null; }
  resolveWebviewView(view) {
    this.view = view;
    view.webview.options = { enableScripts: true };
    view.webview.html = html(view.webview);
    view.webview.onDidReceiveMessage((m) => {
      if (m.type === "goto") vscode.commands.executeCommand("ncOps.goto", m.line);
      if (m.type === "ready") { this.last = null; update(true); }
      if (m.type === "calibrate") vscode.commands.executeCommand("ncOps.calibrate");
    });
    view.onDidChangeVisibility(() => { if (view.visible) { this.last = null; update(true); } });
  }
  post(state) {
    if (!this.view || !this.view.visible) return;
    this.view.webview.postMessage(state);
  }
}

function html(webview) {
  const nonce = Math.random().toString(36).slice(2) + Date.now().toString(36);
  return `<!doctype html><html><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'nonce-${nonce}';">
<style>
  body { padding: 0 8px 8px; font-family: var(--vscode-font-family); font-size: var(--vscode-font-size); color: var(--vscode-foreground); }
  .here { position: sticky; top: 0; background: var(--vscode-sideBar-background); padding: 8px 0 6px; z-index: 2;
          border-bottom: 1px solid var(--vscode-panel-border, var(--vscode-widget-border, transparent)); }
  .rt { font-size: 1.9em; font-variant-numeric: tabular-nums; font-weight: 600; line-height: 1.1; }
  .muted { color: var(--vscode-descriptionForeground); }
  .small { font-size: 0.9em; }
  .opname { margin-top: 4px; font-weight: 600; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .bar { height: 4px; background: var(--vscode-editorWidget-border, rgba(128,128,128,.3)); border-radius: 2px; margin: 5px 0 3px; overflow: hidden; }
  .bar > i { display: block; height: 100%; background: var(--vscode-progressBar-background); }
  ul { list-style: none; margin: 6px 0 0; padding: 0; }
  li { padding: 4px 6px; border-radius: 3px; cursor: pointer; border-left: 2px solid transparent; }
  li:hover { background: var(--vscode-list-hoverBackground); }
  li.cur { background: var(--vscode-list-activeSelectionBackground); color: var(--vscode-list-activeSelectionForeground);
           border-left-color: var(--vscode-focusBorder); }
  li.done { opacity: .6; }
  .row { display: flex; gap: 6px; align-items: baseline; }
  .row .n { flex: 1; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .row .t { font-variant-numeric: tabular-nums; }
  .mini { height: 3px; margin-top: 3px; background: var(--vscode-progressBar-background); opacity: .55; border-radius: 2px; }
  .foot { margin-top: 10px; }
  .fit { margin-top: 8px; } .fit a { color: var(--vscode-textLink-foreground); cursor: pointer; text-decoration: none; }
  .empty { padding: 12px 0; }
</style></head><body>
<div id="root" class="empty muted">Open a posted NC program (.hnc, .nc …) to see its operations.</div>
<script nonce="${nonce}">
  const vscode = acquireVsCodeApi();
  const root = document.getElementById('root');
  let lastKey = '';
  const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c]));
  window.addEventListener('message', (ev) => {
    const s = ev.data;
    if (!s || !s.ops) { root.className = 'empty muted'; root.textContent = 'Open a posted NC program (.hnc, .nc …) to see its operations.'; lastKey=''; return; }
    root.className = '';
    const key = s.file + '|' + s.version;
    if (key !== lastKey) {   // rebuild the list only when the program changes
      lastKey = key;
      const max = Math.max(1, ...s.ops.map(o => o.seconds));
      root.innerHTML = '<div class="here"><div class="rt" id="rt"></div><div class="muted small" id="blk"></div>'
        + '<div class="opname" id="on"></div><div class="bar"><i id="pb"></i></div><div class="muted small" id="od"></div></div>'
        + '<ul id="ops">' + s.ops.map((o, i) => '<li data-line="' + o.line + '" id="op' + i + '" title="' + esc(o.name) + '">'
        + '<div class="row"><span class="n">' + esc(o.name) + '</span><span class="t">' + esc(o.dur) + '</span></div>'
        + '<div class="row muted small"><span class="n">' + esc(o.tool) + '</span><span class="t">@ ' + esc(o.startHms) + '</span></div>'
        + '<div class="mini" style="width:' + (100 * o.seconds / max).toFixed(1) + '%"></div></li>').join('') + '</ul>'
        + '<div class="foot muted small" id="ft"></div>'
        + '<div class="fit small"><a id="fitLink">Times off on your machine? Fit them to it</a></div>';
      document.getElementById('fitLink').addEventListener('click', () => vscode.postMessage({type: 'calibrate'}));
      document.querySelectorAll('li').forEach(li => li.addEventListener('click', () => vscode.postMessage({type: 'goto', line: +li.dataset.line})));
    }
    document.getElementById('rt').textContent = s.hereHms;
    document.getElementById('blk').textContent = (s.block ? s.block + '  ·  ' : '') + 'line ' + s.line + '  ·  predicted runtime at the top of the view';
    const cur = s.current >= 0 ? s.ops[s.current] : null;
    document.getElementById('on').textContent = cur ? cur.name : 'Program start';
    document.getElementById('pb').style.width = (cur ? 100 * s.intoOp / Math.max(1, cur.seconds) : 0).toFixed(1) + '%';
    document.getElementById('od').textContent = cur
      ? s.intoDur + ' into ' + cur.dur + '  ·  ' + s.leftDur + ' left in op  ·  ends ' + cur.endHms
      : '';
    document.getElementById('ft').textContent = 'Program ' + s.totalDur + '  ·  ' + s.ops.length + ' ops  ·  ' + s.toolChanges + ' tool changes  ·  ' + s.zHomes + ' Z homes. Model: ' + s.model;
    document.querySelectorAll('li').forEach((li, i) => { li.classList.toggle('cur', i === s.current); li.classList.toggle('done', i < s.current); });
    if (cur && s.follow) { const el = document.getElementById('op' + s.current); if (el) el.scrollIntoView({block: 'nearest'}); }
  });
  vscode.postMessage({type: 'ready'});
</script></body></html>`;
}

// ---------- decorations ----------

let headerDeco = null;
function makeDecos(ctx) {
  if (headerDeco) headerDeco.dispose();
  headerDeco = vscode.window.createTextEditorDecorationType({
    isWholeLine: true,
    backgroundColor: new vscode.ThemeColor("editor.rangeHighlightBackground"),
    overviewRulerColor: new vscode.ThemeColor("editorOverviewRuler.infoForeground"),
    overviewRulerLane: vscode.OverviewRulerLane.Left,
    gutterIconPath: ctx.asAbsolutePath(path.join("media", "bookmark.svg")),
    gutterIconSize: "70%",
  });
}

function decorate(editor) {
  const r = result(editor.document);
  if (!r) return;
  const inline = cfg().get("inlineTimes");
  const opts = r.ops.map((op) => {
    const range = new vscode.Range(op.line, 0, op.line, 0);
    if (!inline) return { range };
    const parts = [`⏱ ${model.dur(op.seconds)}`, `@ ${model.hms(op.start)}`];
    if (op.toolChange) parts.push(`T${op.tool} change`);
    return {
      range,
      renderOptions: {
        after: {
          contentText: "   " + parts.join("  ·  "),
          color: new vscode.ThemeColor("editorCodeLens.foreground"),
          fontStyle: "italic",
        },
      },
    };
  });
  editor.setDecorations(headerDeco, opts);
  colorize(editor);
}

// ---------- color-coded G-code ----------

const CLASSES = {
  rapid: "ncOps.rapid", cut: "ncOps.cutting", setup: "ncOps.setupCode", mcode: "ncOps.mCode", stop: "ncOps.stop",
  tool: "ncOps.tool", feed: "ncOps.feed", speed: "ncOps.speed", block: "ncOps.blockNumber", comment: "ncOps.comment",
};
let colorDecos = null;
function makeColorDecos() {
  if (colorDecos) for (const d of Object.values(colorDecos)) d.dispose();
  colorDecos = {};
  for (const [cls, color] of Object.entries(CLASSES)) {
    for (const bold of [false, true]) {
      const o = { color: new vscode.ThemeColor(color) };
      if (bold) o.fontWeight = "bold";
      if (cls === "comment") o.fontStyle = "italic";
      if (cls === "stop") { o.backgroundColor = new vscode.ThemeColor("ncOps.stopBackground"); o.borderRadius = "2px"; }
      colorDecos[cls + (bold ? "Bold" : "")] = vscode.window.createTextEditorDecorationType(o);
    }
  }
}

const modeCache = new Map(); // uri -> {version, modes, units}
function modesOf(doc) {
  const key = doc.uri.toString();
  const hit = modeCache.get(key);
  if (hit && hit.version === doc.version) return hit;
  const text = doc.getText();
  const lines = text.split(/\r?\n/);
  const u = /\bG\s*(20|21)\b/.exec(text.replace(/\([^)]*\)/g, ""));
  const v = { version: doc.version, modes: hl.scanModes(lines), units: u && u[1] === "21" ? "mm" : "in" };
  modeCache.set(key, v);
  return v;
}

const COLOR_MARGIN = 200; // lines above and below the view, so a scroll doesn't show uncolored lines
function colorize(editor) {
  if (!colorDecos) return;
  const doc = editor.document;
  const by = {};
  for (const k of Object.keys(colorDecos)) by[k] = [];
  if (cfg().get("colorCode") && isNc(doc)) {
    const { modes } = modesOf(doc);
    const vr = editor.visibleRanges && editor.visibleRanges.length ? editor.visibleRanges : [new vscode.Range(0, 0, 100, 0)];
    let lo = Infinity, hi = -1;
    for (const r of vr) { lo = Math.min(lo, r.start.line); hi = Math.max(hi, r.end.line); }
    lo = Math.max(0, lo - COLOR_MARGIN); hi = Math.min(doc.lineCount - 1, hi + COLOR_MARGIN);
    for (let i = lo; i <= hi; i++) {
      const text = doc.lineAt(i).text;
      for (const p of hl.classify(text, modes[i])) by[p.cls].push(new vscode.Range(i, p.start, i, p.end));
    }
  }
  for (const [k, d] of Object.entries(colorDecos)) editor.setDecorations(d, by[k]);
}

const hoverProvider = {
  provideHover(doc, pos) {
    if (!isNc(doc) || !cfg().get("explainCodes")) return undefined;
    const { modes, units } = modesOf(doc);
    const md = hl.explain(doc.lineAt(pos.line).text, pos.character, modes[pos.line], units);
    return md ? new vscode.Hover(new vscode.MarkdownString(md)) : undefined;
  },
};

// ---------- NC Check: run it on the program, show what it finds ----------

const checks = new Map(); // program path -> results (nccheck.readResults), or null when there are none
let diags = null, checkOut = null, checkJob = null, extCtx = null;
const wsFolder = () => { const w = (vscode.workspace.workspaceFolders || [])[0]; return w ? w.uri.fsPath : ""; };

function checkResults(doc) {
  if (!doc || doc.isUntitled || !doc.fileName) return null;
  if (!checks.has(doc.fileName)) loadCheck(doc);
  return checks.get(doc.fileName) || null;
}

function loadCheck(doc) {
  const r = nccheck.readResults(nccheck.resultsFor(doc.fileName), doc.fileName);
  checks.set(doc.fileName, r);
  if (diags) {
    if (!r) diags.delete(doc.uri);
    else {
      const list = [];
      for (const [li, evs] of r.byLine) {
        if (li >= doc.lineCount) continue;
        for (const e of evs) {
          const d = new vscode.Diagnostic(doc.lineAt(li).range, e.text + (r.stale ? " (this check is older than the file)" : ""),
            e.sev === "error" ? vscode.DiagnosticSeverity.Error : vscode.DiagnosticSeverity.Warning);
          d.source = "NC Check"; d.code = e.type;
          list.push(d);
        }
      }
      diags.set(doc.uri, list);
    }
  }
  return r;
}

/** What the toolpath view marks: each line with problems. */
function checkMarks(doc) {
  const r = checkResults(doc);
  if (!r) return null;
  return { key: String(r.when), stale: r.stale, total: r.total,
    marks: [...r.byLine].map(([line, evs]) => ({ line, types: evs.map((e) => e.type), text: evs.map((e) => e.text) })) };
}

async function runCheck() {
  const ed = ncEditor();
  const doc = ed ? ed.document : tree.doc && !tree.doc.isClosed ? tree.doc : null;
  if (!doc) { vscode.window.showInformationMessage("NC Check: open a posted program first."); return; }
  if (doc.isUntitled) { vscode.window.showInformationMessage("NC Check reads the program from disk: save it first."); return; }
  if (doc.isDirty && !(await doc.save())) return;
  if (checkJob) { vscode.window.showInformationMessage("NC Check is already checking a program."); return; }
  // NC Check itself
  let folder = nccheck.expand(cfg().get("check.folder"), wsFolder());
  if (!nccheck.isNcCheckFolder(folder)) {
    const pick = await vscode.window.showInformationMessage(
      "NC Ops sends the program to NC Check, a free checker that replays it against a voxel model of the stock: crashes, gouges, rapids through material, vise contact and air cutting. Where is NC Check?",
      "Choose its folder…", "Get NC Check");
    if (pick === "Get NC Check") { vscode.env.openExternal(vscode.Uri.parse(nccheck.RELEASES)); return; }
    if (pick !== "Choose its folder…") return;
    const f = await vscode.window.showOpenDialog({ canSelectFolders: true, canSelectFiles: false, canSelectMany: false, openLabel: "Use this NC Check folder" });
    if (!f || !f.length) return;
    folder = f[0].fsPath;
    if (!nccheck.isNcCheckFolder(folder)) { vscode.window.showErrorMessage(`NC Check: there's no check.py in ${folder}. Pick the folder you unzipped NC Check into.`); return; }
    await cfg().update("check.folder", folder, vscode.ConfigurationTarget.Global);
  }
  const python = nccheck.pythonFor(folder, nccheck.expand(cfg().get("check.python"), wsFolder()));
  if (!python) {
    const pick = await vscode.window.showErrorMessage(`NC Check isn't set up yet: run setup.ps1 (Windows) or setup.sh (macOS, Linux) in ${folder} once.`, "How");
    if (pick) vscode.env.openExternal(vscode.Uri.parse(nccheck.RELEASES));
    return;
  }
  // the program's check bundle: remembered, beside the program, or picked
  const key = "ncOps.bundle:" + doc.fileName;
  let bundle = extCtx.workspaceState.get(key);
  if (!nccheck.isBundle(bundle)) bundle = nccheck.findBundle(doc.fileName);
  if (!bundle) {
    const f = await vscode.window.showOpenDialog({ canSelectFolders: true, canSelectFiles: false, canSelectMany: false,
      defaultUri: vscode.Uri.file(path.dirname(doc.fileName)), openLabel: "Use this check bundle",
      title: `The check bundle for ${path.basename(doc.fileName)}: the folder with bundle.json (Fusion: NC Check's ExportCheckBundle script)` });
    if (!f || !f.length) return;
    bundle = f[0].fsPath;
    if (!nccheck.isBundle(bundle)) { vscode.window.showErrorMessage(`NC Check: there's no bundle.json in ${bundle}.`); return; }
  }
  await extCtx.workspaceState.update(key, bundle);
  const out = nccheck.resultsFor(doc.fileName);
  checkOut.clear();
  checkOut.appendLine(`NC Check: ${doc.fileName}\n  bundle ${bundle}\n  results ${out}\n`);
  const res = await vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: `NC Check: ${path.basename(doc.fileName)}`, cancellable: true },
    (progress, token) => {
      const job = nccheck.run({ folder, python, bundle, programs: [doc.fileName], out, voxel: cfg().get("check.voxel") || 0.5, cpu: !cfg().get("check.useGpu") },
        (line) => { checkOut.appendLine(line); progress.report({ message: line.trim().slice(0, 90) }); });
      checkJob = job;
      token.onCancellationRequested(() => job.kill());
      return job.promise.then((r) => { checkJob = null; r.cancelled = token.isCancellationRequested; return r; });
    });
  if (res.cancelled) { vscode.window.showInformationMessage("NC Check stopped."); return; }
  if (!res.ok) {
    const pick = await vscode.window.showErrorMessage(`NC Check couldn't finish: ${res.message}`, "Show its output");
    if (pick) checkOut.show();
    return;
  }
  const r = loadCheck(doc);
  refreshAll();
  const airS = [...r.ops.values()].reduce((a, o) => a + o.airS, 0), feedS = [...r.ops.values()].reduce((a, o) => a + o.feedS, 0);
  const air = feedS ? ` Air at feed: ${Math.round(100 * airS / feedS)}% (${model.dur(airS)}).` : "";
  const buttons = r.viewer ? ["Open the stock viewer"] : [];
  const pick = r.total
    ? await vscode.window.showWarningMessage(`NC Check found ${r.total} problem${r.total === 1 ? "" : "s"} on ${r.byLine.size} line${r.byLine.size === 1 ? "" : "s"}.${air}`, "Show problems", ...buttons)
    : await vscode.window.showInformationMessage(`NC Check: clean. No crash, gouge, rapid through material or vise contact found at ${r.voxel} mm.${air}`, ...buttons);
  if (pick === "Show problems") vscode.commands.executeCommand("workbench.actions.view.problems");
  if (pick === "Open the stock viewer") openCheckViewer();
}

let stockPanel = null;
function openCheckViewer() {
  const ed = ncEditor(); const doc = ed ? ed.document : tree.doc;
  const r = doc ? (checks.delete(doc.fileName), checkResults(doc)) : null;
  if (!r || !r.viewer) { vscode.window.showInformationMessage("NC Check: no stock viewer for this program yet. Run the check first."); return; }
  if (!stockPanel) {
    stockPanel = vscode.window.createWebviewPanel("ncOps.stock", "NC Check: stock", vscode.ViewColumn.Beside, { enableScripts: true, retainContextWhenHidden: true });
    stockPanel.onDidDispose(() => { stockPanel = null; });
  }
  stockPanel.title = "Stock: " + path.basename(doc.fileName);
  stockPanel.webview.html = fs.readFileSync(r.viewer, "utf8");
  stockPanel.reveal(undefined, true);
}

function openCheckReport() {
  const ed = ncEditor(); const doc = ed ? ed.document : tree.doc;
  const r = doc ? checkResults(doc) : null;
  if (!r || !r.md) { vscode.window.showInformationMessage("NC Check: no report for this program yet. Run the check first."); return; }
  vscode.commands.executeCommand("markdown.showPreview", vscode.Uri.file(r.md));
}

function clearCheck() {
  const ed = ncEditor(); const doc = ed ? ed.document : tree.doc;
  if (!doc) return;
  checks.set(doc.fileName, null);
  if (diags) diags.delete(doc.uri);
  refreshAll();
}

// ---------- wiring ----------

let tree, treeView, timeline, status, viewer;
let lastCurrent = -2;

function topLine(editor, r) {
  const vr = editor.visibleRanges;
  if (!vr || !vr.length) return editor.selection.active.line;
  const top = vr[0].start.line;
  // an op header in the first few lines of the view counts as "here": a jump to an op leaves context lines above it
  const k = model.opAt(r, top + 5);
  if (k >= 0 && r.ops[k].line > top) return r.ops[k].line;
  return top;
}

// the toolpath follows the cursor while it is on screen, else the line at the top of the view (like the runtime panel)
function viewLine(editor, r) {
  const c = editor.selection.active.line;
  const vr = editor.visibleRanges || [];
  if (!vr.length || vr.some((x) => c >= x.start.line && c <= x.end.line)) return c;
  return topLine(editor, r);
}

function update(force) {
  const editor = ncEditor();
  // a webview (the calibration wizard) or another file in front: keep showing the last program
  if (!editor && tree.doc && !tree.doc.isClosed && !force) return;
  if (!editor && tree.doc && !tree.doc.isClosed) { tree.refresh(); return; }
  if (!editor) {
    tree.items = []; tree.doc = null; tree.refresh();
    treeView.message = "Open a posted NC program to list its operations.";
    timeline.post({});
    status.hide();
    viewer.push(force);
    return;
  }
  const doc = editor.document;
  const r = result(doc);
  if (tree.doc !== doc || tree.items !== r.ops || force) {
    tree.doc = doc; tree.items = r.ops; tree.refresh();
    const ck = checkResults(doc);
    treeView.message = `${path.basename(doc.fileName)}  ·  ${model.dur(r.total)} predicted  ·  ${r.ops.length} ops` +
      (ck ? `  ·  NC Check: ${ck.total ? `${ck.total} problem${ck.total === 1 ? "" : "s"}` : "clean"}${ck.stale ? " (older than the file)" : ""}` : "");
  }
  const line = topLine(editor, r);
  const cur = model.opAt(r, line);
  const here = r.lineStart[Math.min(line, r.nLines)];
  const text = doc.lineAt(Math.min(line, doc.lineCount - 1)).text;
  const bm = /^\s*N(\d+)/.exec(text);
  const op = cur >= 0 ? r.ops[cur] : null;
  const p = r.params;
  timeline.post({
    file: doc.uri.toString(), version: doc.version, line: line + 1, block: bm ? "N" + bm[1] : "",
    hereHms: model.hms(here), current: cur, follow: cfg().get("followScroll"),
    intoOp: op ? here - op.start : 0, intoDur: op ? model.dur(here - op.start) : "",
    leftDur: op ? model.dur(op.start + op.seconds - here) : "",
    totalDur: model.dur(r.total), toolChanges: r.toolChanges, zHomes: r.zHomes,
    model: `accel ${p.accelInS2} in/s², rapid ${p.rapidIpm} ipm, corner ${p.junctionDeviationIn} in, M6 ${p.toolChangeS} s, M140 ${p.zHomeS} s${p.programStartS ? `, start ${p.programStartS} s` : ""} (${machine.source})`,
    ops: r.ops.map((o) => ({
      name: o.name, line: o.line, seconds: o.seconds, dur: model.dur(o.seconds), startHms: model.hms(o.start),
      endHms: model.hms(o.start + o.seconds), tool: o.tool ? `T${o.tool}${o.toolDesc ? " " + o.toolDesc : ""}` : "",
    })),
  });
  status.text = `$(clock) ${model.dur(r.total)}` + (op ? `  ·  ${cur + 1}/${r.ops.length} ${model.dur(op.seconds)}` : "");
  status.tooltip = `NC Ops: predicted runtime ${model.hms(r.total)}. Here: ${model.hms(here)}. Click to turn the inline times ${cfg().get("inlineTimes") ? "off" : "on"}.`;
  status.show();
  if (cfg().get("followScroll") && treeView.visible && op && cur !== lastCurrent) {
    treeView.reveal(op, { select: true, focus: false }).then(undefined, () => {});
  }
  lastCurrent = cur;
  viewer.push(force);
}

function refreshAll() {
  for (const e of vscode.window.visibleTextEditors) if (isNc(e.document)) decorate(e);
  update(true);
}

function activate(ctx) {
  loadMachine();
  makeDecos(ctx);
  makeColorDecos();
  extCtx = ctx;
  diags = vscode.languages.createDiagnosticCollection("NC Check");
  checkOut = vscode.window.createOutputChannel("NC Check");
  ctx.subscriptions.push(diags, checkOut, { dispose: () => checkJob && checkJob.kill() });
  tree = new OpsTree();
  treeView = vscode.window.createTreeView("ncOps.ops", { treeDataProvider: tree, showCollapseAll: false });
  timeline = new TimelineView(ctx);
  status = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Right, 100);
  status.command = "ncOps.toggleInline";
  ctx.subscriptions.push(treeView, status, { dispose: () => { headerDeco && headerDeco.dispose(); machineWatcher && machineWatcher.dispose(); for (const d of Object.values(colorDecos || {})) d.dispose(); } });
  ctx.subscriptions.push(vscode.languages.registerHoverProvider([{ scheme: "file" }, { scheme: "untitled" }], hoverProvider));
  ctx.subscriptions.push(vscode.window.registerWebviewViewProvider("ncOps.timeline", timeline, { webviewOptions: { retainContextWhenHidden: true } }));
  viewer = new Viewer(ctx, {
    doc: () => { const ed = ncEditor(); if (ed) return ed.document; return tree.doc && !tree.doc.isClosed ? tree.doc : null; },
    line: () => { const ed = ncEditor(); return ed ? viewLine(ed, result(ed.document)) : -1; },
    goto: (line) => vscode.commands.executeCommand("ncOps.goto", line),
    reveal: (line) => {
      const ed = ncEditor();
      if (!ed || line < 0 || line >= ed.document.lineCount) return;
      const pos = new vscode.Position(line, 0);
      ed.selection = new vscode.Selection(pos, pos);
      ed.revealRange(new vscode.Range(pos, pos), vscode.TextEditorRevealType.InCenterIfOutsideViewport);
    },
    params: () => Object.assign({}, model.DEFAULTS, machine.params),
    opHeader: opHeaderRegex,
    check: checkMarks,
    runCheck: () => vscode.commands.executeCommand("ncOps.check"),
  });
  ctx.subscriptions.push(vscode.window.registerWebviewViewProvider("ncOps.toolpath", viewer, { webviewOptions: { retainContextWhenHidden: true } }));

  const goto = (line) => {
    const editor = ncEditor();
    const doc = editor ? editor.document : tree.doc;
    if (!doc || doc.isClosed) return;
    const pos = new vscode.Position(line, 0);
    vscode.window.showTextDocument(doc, { viewColumn: editor ? editor.viewColumn : undefined, preserveFocus: false }).then((ed) => {
      ed.selection = new vscode.Selection(pos, pos);
      ed.revealRange(new vscode.Range(pos, pos), vscode.TextEditorRevealType.AtTop);
    });
  };
  const step = (dir) => {
    const editor = ncEditor();
    if (!editor) return;
    const r = result(editor.document);
    const line = editor.selection.active.line;
    const ops = r.ops;
    const target = dir > 0 ? ops.find((o) => o.line > line) : [...ops].reverse().find((o) => o.line < line);
    if (target) goto(target.line);
  };
  const flip = (key) => cfg().update(key, !cfg().get(key), vscode.ConfigurationTarget.Global);

  ctx.subscriptions.push(
    vscode.commands.registerCommand("ncOps.goto", goto),
    vscode.commands.registerCommand("ncOps.nextOp", () => step(1)),
    vscode.commands.registerCommand("ncOps.prevOp", () => step(-1)),
    vscode.commands.registerCommand("ncOps.toggleInline", () => flip("inlineTimes")),
    vscode.commands.registerCommand("ncOps.toggleListTimes", () => flip("showTimesInList")),
    vscode.commands.registerCommand("ncOps.toggleFollow", () => flip("followScroll")),
    vscode.commands.registerCommand("ncOps.toggleColorCode", () => flip("colorCode")),
    vscode.commands.registerCommand("ncOps.refresh", () => { loadMachine(); cache.clear(); refreshAll(); }),
    vscode.commands.registerCommand("ncOps.openToolpath", () => viewer.open()),
    vscode.commands.registerCommand("ncOps.check", runCheck),
    vscode.commands.registerCommand("ncOps.openCheckViewer", openCheckViewer),
    vscode.commands.registerCommand("ncOps.openCheckReport", openCheckReport),
    vscode.commands.registerCommand("ncOps.clearCheck", clearCheck),
    vscode.commands.registerCommand("ncOps.showToolpath", () => vscode.commands.executeCommand("ncOps.toolpath.focus")),
    vscode.commands.registerCommand("ncOps.showTimeline", () => vscode.commands.executeCommand("ncOps.timeline.focus")),
    vscode.commands.registerCommand("ncOps.calibrate", () => calibrate.open(ctx, {
      ncDocument: () => { const ed = ncEditor(); if (ed) return ed.document; return vscode.workspace.textDocuments.find(isNc) || null; },
      isNc, params: () => Object.assign({}, model.DEFAULTS, machine.params), opHeader: opHeaderRegex,
    })),
  );

  let scrollTimer = null, editTimer = null, selTimer = null, colorTimer = null;
  ctx.subscriptions.push(
    vscode.window.onDidChangeActiveTextEditor((e) => {
      if (e && isNc(e.document)) { if (!e.document.isUntitled) checks.delete(e.document.fileName); decorate(e); }
      lastCurrent = -2; update(true);
    }),
    vscode.window.onDidChangeVisibleTextEditors((eds) => { for (const e of eds) if (isNc(e.document)) decorate(e); update(); }),
    vscode.window.onDidChangeTextEditorVisibleRanges((ev) => {
      if (!isNc(ev.textEditor.document)) return;
      if (!colorTimer) colorTimer = setTimeout(() => { colorTimer = null; colorize(ev.textEditor); }, 60);
      if (scrollTimer) return;
      scrollTimer = setTimeout(() => { scrollTimer = null; update(); }, 40);
    }),
    vscode.window.onDidChangeTextEditorSelection((ev) => {
      if (!isNc(ev.textEditor.document)) return;
      if (!ev.textEditor.visibleRanges.length) update();
      else if (!selTimer) selTimer = setTimeout(() => { selTimer = null; viewer.push(); }, 40);
    }),
    vscode.workspace.onDidChangeTextDocument((ev) => {
      if (!isNc(ev.document)) return;
      clearTimeout(editTimer);
      editTimer = setTimeout(() => {
        for (const e of vscode.window.visibleTextEditors) if (e.document === ev.document) decorate(e);
        update(true);
      }, cfg().get("recomputeDelayMs"));
    }),
    vscode.workspace.onDidCloseTextDocument((d) => { cache.delete(d.uri.toString()); modeCache.delete(d.uri.toString()); }),
    vscode.workspace.onDidChangeConfiguration((ev) => {
      if (!ev.affectsConfiguration("ncOps")) return;
      if (ev.affectsConfiguration("ncOps.motion") || ev.affectsConfiguration("ncOps.machineFile")) loadMachine();
      if (ev.affectsConfiguration("ncOps.opHeaderPattern")) headerWarned = false;
      cache.clear();
      refreshAll();
    }),
  );
  refreshAll();
}

function deactivate() {}

module.exports = { activate, deactivate };
