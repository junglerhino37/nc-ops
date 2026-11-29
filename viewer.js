"use strict";
// The Toolpath view: the program's moves in 3D, in the NC Ops sidebar and, larger, in an editor tab. The drawing is in
// media/toolpath.js (WebGL, in the webview); this side sends it the geometry and the editor's line, and goes to the
// line of a move that's clicked.
const vscode = require("vscode");
const path = require("path");
const model = require("./model.js");

class Viewer {
  /** hooks: {doc(): the NC document shown, line(): the editor's line, goto(line), reveal(line): show a line without
   *  taking focus (playback), opHeader(): RegExp|null, params(): the machine numbers} */
  constructor(ctx, hooks) {
    this.ctx = ctx; this.hooks = hooks;
    this.views = new Map();   // live webviews (the sidebar view and the editor tab) -> is it visible
    this.panel = null;
    this.geo = null;          // {key, msg}
    this.sent = new WeakMap(); // webview -> key of the program it has
    this.sentCheck = new WeakMap(); // webview -> key of the check marks it has
    this.lastLine = null;
  }

  // the sidebar view
  resolveWebviewView(view) {
    this.attach(view.webview, false, () => view.visible);
    view.onDidChangeVisibility(() => { if (view.visible) this.push(true); });
    view.onDidDispose(() => this.views.delete(view.webview));
  }

  // the editor tab: "open large"
  open() {
    if (this.panel) { this.panel.reveal(undefined, true); return; }
    const p = vscode.window.createWebviewPanel("ncOps.toolpathPanel", "Toolpath", { viewColumn: vscode.ViewColumn.Beside, preserveFocus: true },
      { enableScripts: true, retainContextWhenHidden: true, localResourceRoots: [vscode.Uri.file(this.ctx.asAbsolutePath("media"))] });
    p.iconPath = vscode.Uri.file(this.ctx.asAbsolutePath(path.join("media", "ops.svg")));
    this.panel = p;
    this.attach(p.webview, true, () => p.visible);
    p.onDidChangeViewState(() => { if (p.visible) this.push(true); });
    p.onDidDispose(() => { this.views.delete(p.webview); this.panel = null; });
  }

  attach(webview, isPanel, visible) {
    webview.options = { enableScripts: true, localResourceRoots: [vscode.Uri.file(this.ctx.asAbsolutePath("media"))] };
    webview.html = html(webview, this.ctx, isPanel);
    this.views.set(webview, visible);
    webview.onDidReceiveMessage((m) => {
      if (m.type === "ready") { this.sent.delete(webview); this.sentCheck.delete(webview); this.push(true); }
      else if (m.type === "goto") this.hooks.goto(m.line);
      else if (m.type === "reveal") this.hooks.reveal(m.line);
      else if (m.type === "openLarge") this.open();
      else if (m.type === "runCheck" && this.hooks.runCheck) this.hooks.runCheck();
      else if (m.type === "maximize") maximize();
      else if (m.type === "peek") {
        const doc = this.hooks.doc();
        if (doc && m.line >= 0 && m.line < doc.lineCount) webview.postMessage({ type: "peek", line: m.line, text: doc.lineAt(m.line).text.trim().slice(0, 160) });
      }
    });
  }

  get active() { for (const vis of this.views.values()) if (vis()) return true; return false; }

  /** Send the program (when it changed) and the editor's line to every visible view. */
  push(force) {
    if (!this.views.size) return;
    const doc = this.hooks.doc();
    for (const [w, vis] of this.views) {
      if (!vis()) continue;
      if (!doc) {
        if (this.sent.get(w) !== "empty") { w.postMessage({ type: "empty" }); this.sent.set(w, "empty"); }
        continue;
      }
      const g = this.geometry(doc);
      if (this.sent.get(w) !== g.key) { w.postMessage(g.msg); this.sent.set(w, g.key); force = true; }
      // NC Check's findings, by line (after the program, so the view can place them)
      const ck = this.hooks.check ? this.hooks.check(doc) : null, ckKey = g.key + "|" + (ck ? ck.key + ck.stale : "none");
      if (this.sentCheck.get(w) !== ckKey) { w.postMessage({ type: "check", marks: ck ? ck.marks : [], stale: !!(ck && ck.stale), total: ck ? ck.total : 0, checked: !!ck }); this.sentCheck.set(w, ckKey); }
    }
    const line = doc ? this.hooks.line() : -1;
    if (doc && (force || line !== this.lastLine)) {
      this.lastLine = line;
      for (const [w, vis] of this.views) if (vis()) w.postMessage({ type: "cursor", line });
    }
  }

  geometry(doc) {
    const params = this.hooks.params ? this.hooks.params() : {};
    const key = doc.uri.toString() + "@" + doc.version + "@" + JSON.stringify(params);
    if (this.geo && this.geo.key === key) return this.geo;
    const t = model.toolpath(doc.getText(), { opHeader: this.hooks.opHeader(), params });
    const msg = {
      type: "program", key, file: doc.uri.toString(), n: t.n,
      // typed arrays go to the webview as binary
      pos: t.pos, rapid: t.rapid, end: t.end, line: t.line, frame: t.frame, t0: t.t0, dt: t.dt, total: t.total,
      frames: t.frames.map((f) => ({ O: f.O, R: f.R, line: f.line })),
      ops: t.ops.map((o) => ({ name: o.name, line: o.line, tool: o.tool ? "T" + o.tool : "", toolDesc: o.tool && t.tools[o.tool] ? t.tools[o.tool] : "", start: o.start, seconds: o.seconds })),
    };
    this.geo = { key, msg };
    return this.geo;
  }
}

function maximize() {
  // VS Code 1.85+: maximize the editor group; older: the sidebar-hiding maximize
  vscode.commands.executeCommand("workbench.action.toggleMaximizeEditorGroup").then(undefined,
    () => vscode.commands.executeCommand("workbench.action.maximizeEditor").then(undefined, () => {}));
}

function html(webview, ctx, isPanel) {
  const nonce = Math.random().toString(36).slice(2) + Date.now().toString(36);
  const js = webview.asWebviewUri(vscode.Uri.file(ctx.asAbsolutePath(path.join("media", "toolpath.js"))));
  return `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'nonce-${nonce}' ${webview.cspSource};">
<style>${CSS}</style></head><body data-panel="${isPanel ? 1 : 0}">
<div class="bar">
  <span class="grp">
    <button id="fit" title="Fit the view (F)">Fit</button><button id="v-iso" title="Isometric (I)">Iso</button><button id="v-top" title="Top (T)">Top</button><button id="v-front" title="Front">Front</button><button id="v-right" title="Right">Right</button>
  </span>
  <span class="grp">
    <label title="Cutting moves (G1/G2/G3)"><input type="checkbox" id="feed">Cutting</label>
    <label title="Rapids (G0)"><input type="checkbox" id="rapid">Rapids</label>
    <label title="The programmed point at the end of each line"><input type="checkbox" id="points">Points</label>
  </span>
  <span class="grp">
    <select id="others" title="The other operations, beside the one the editor is in">
      <option value="dim">Other ops: faint</option><option value="hide">Other ops: hidden</option><option value="show">All ops</option>
    </select>
    <label title="Leave out what comes after the editor's line"><input type="checkbox" id="upto">Up to here</label>
    <select id="color" title="Color the moves by"><option value="op">Color: op</option><option value="tool">Color: tool</option><option value="move">Color: move</option></select>
    <label title="What each color means"><input type="checkbox" id="legendOn">Legend</label>
    <label id="marksLbl" title="NC Check's findings: crashes, gouges, rapids through material, vise contact" style="display:none"><input type="checkbox" id="marksOn">Problems</label>
    <button id="runCheck" title="Check this program with NC Check: replays it against a voxel model of the stock">✓ Check</button>
  </span>
  <span class="grp play">
    <button id="play" class="primary" title="Play the program from the line (space)">▶ Play</button><button id="stop" title="Stop: back to following the editor">■</button>
    <input id="from" type="number" min="1" placeholder="from line" title="The line to play from (Enter plays). Empty: the editor's line">
    <input id="speed" type="range" min="0" max="9" step="1" title="Speed: 1× is real time, as the model predicts it"><span id="speedLbl" class="muted">20×</span>
    <label title="Move the editor along with the playback"><input type="checkbox" id="follow">Editor follows</label>
  </span>
  <button id="big" class="big" title="${isPanel ? "Maximize this tab" : "Open large, in an editor tab"}">${isPanel ? "⛶ Maximize" : "⛶ Open large"}</button>
</div>
<div class="stage">
  <canvas id="gl"></canvas>
  <div id="empty" class="empty">Open a posted NC program to see its toolpath.</div>
  <div id="tip" class="tip"></div>
  <div id="legend" class="legend"></div>
  <div class="foot"><span id="here"></span><span id="info"></span></div>
  <div class="help">drag: spin · right-drag or shift-drag: pan · scroll: zoom · click a move: go to its line</div>
</div>
<script nonce="${nonce}" src="${js}"></script>
</body></html>`;
}

const CSS = `
  html, body { height: 100%; margin: 0; padding: 0; overflow: hidden; }
  body { display: flex; flex-direction: column; font-family: var(--vscode-font-family); font-size: var(--vscode-font-size);
         color: var(--vscode-foreground); background: var(--vscode-editor-background); }
  .bar { display: flex; flex-wrap: wrap; gap: 4px 10px; align-items: center; padding: 5px 6px;
         border-bottom: 1px solid var(--vscode-panel-border, var(--vscode-widget-border, transparent)); font-size: .92em; }
  .grp { display: inline-flex; flex-wrap: wrap; gap: 4px; align-items: center; }
  button { background: var(--vscode-button-secondaryBackground); color: var(--vscode-button-secondaryForeground);
           border: none; border-radius: 2px; padding: 2px 7px; cursor: pointer; font: inherit; }
  button:hover { background: var(--vscode-button-secondaryHoverBackground); }
  .big { margin-left: auto; }
  button.primary { background: var(--vscode-button-background); color: var(--vscode-button-foreground); min-width: 76px; }
  button.primary:hover { background: var(--vscode-button-hoverBackground); }
  button:disabled { opacity: .45; cursor: default; }
  #from { width: 92px; background: var(--vscode-input-background); color: var(--vscode-input-foreground);
          border: 1px solid var(--vscode-input-border, transparent); font: inherit; padding: 1px 4px; }
  #speed { width: 90px; accent-color: var(--vscode-focusBorder); }
  #speedLbl { min-width: 38px; font-variant-numeric: tabular-nums; }
  .legend { position: absolute; left: 6px; bottom: 22px; max-width: min(300px, 70%); max-height: 45%; overflow: auto; z-index: 2;
            padding: 5px 7px; border-radius: 3px; font-size: .88em; display: none;
            background: color-mix(in srgb, var(--vscode-editor-background) 82%, transparent);
            border: 1px solid var(--vscode-panel-border, var(--vscode-widget-border, transparent)); }
  .legend .lh { font-weight: 600; margin-bottom: 3px; color: var(--vscode-descriptionForeground); }
  .legend .row { display: flex; align-items: center; gap: 6px; padding: 1px 3px; border-radius: 2px; white-space: nowrap; }
  .legend .row[data-line] { cursor: pointer; }
  .legend .row[data-line]:hover { background: var(--vscode-list-hoverBackground); }
  .legend .row.cur { background: var(--vscode-list-inactiveSelectionBackground); font-weight: 600; }
  .legend .nm { flex: 1; overflow: hidden; text-overflow: ellipsis; }
  .legend .t { font-variant-numeric: tabular-nums; color: var(--vscode-descriptionForeground); }
  .legend .sw { display: inline-block; width: 12px; height: 3px; border-radius: 1px; flex: none; }
  .legend .sw.dot { width: 8px; height: 8px; border-radius: 50%; margin: 0 2px; }
  .legend .sw.dot.small { width: 5px; height: 5px; margin: 0 3.5px; }
  .legend .axes b { font-weight: 700; }
  label { display: inline-flex; align-items: center; gap: 3px; cursor: pointer; white-space: nowrap; }
  input[type=checkbox] { margin: 0; accent-color: var(--vscode-focusBorder); }
  select { background: var(--vscode-dropdown-background); color: var(--vscode-dropdown-foreground);
           border: 1px solid var(--vscode-dropdown-border, transparent); font: inherit; padding: 1px 2px; }
  .stage { position: relative; flex: 1; min-height: 160px; }
  canvas { position: absolute; inset: 0; width: 100%; height: 100%; display: block; cursor: grab; touch-action: none; }
  canvas:active { cursor: grabbing; }
  .empty { position: absolute; inset: 0; display: flex; align-items: center; justify-content: center; text-align: center;
           padding: 16px; color: var(--vscode-descriptionForeground); pointer-events: none; }
  .tip { position: absolute; display: none; max-width: 80%; pointer-events: none; z-index: 3; padding: 4px 7px;
         background: var(--vscode-editorHoverWidget-background); color: var(--vscode-editorHoverWidget-foreground);
         border: 1px solid var(--vscode-editorHoverWidget-border); border-radius: 3px; font-size: .92em; }
  .tip .bad { font-weight: 600; margin-top: 2px; }
  .tip .code { font-family: var(--vscode-editor-font-family); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .muted, .help, .foot { color: var(--vscode-descriptionForeground); }
  .foot { position: absolute; left: 6px; right: 6px; top: 4px; display: flex; justify-content: space-between; gap: 8px;
          font-size: .88em; pointer-events: none; }
  .foot span { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .help { position: absolute; left: 6px; right: 6px; bottom: 4px; font-size: .82em; pointer-events: none; opacity: .8;
          white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
`;

module.exports = { Viewer, html };
