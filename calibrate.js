"use strict";
// "Fit the times to my machine": a wizard in an editor tab. The user types the run times the control showed (the end of a
// program they ran, and optionally the start of an op or an M0 stop), or first makes a short test program and runs it.
// fit.js back-solves the machine numbers; one click saves them to the user's settings.
const vscode = require("vscode");
const path = require("path");
const model = require("./model.js");
const { fit, parseTime, makeTestProgram } = require("./fit.js");

const REPO = "https://github.com/junglerhino37/nc-ops";
const KEYS = [
  ["accelInS2", "motion.accelInS2", "Acceleration", "in/s²"],
  ["junctionDeviationIn", "motion.junctionDeviationIn", "Corner tolerance", "in"],
  ["toolChangeS", "motion.toolChangeS", "Tool change (M6)", "s"],
  ["zHomeS", "motion.zHomeS", "Z home + reorient (M140)", "s"],
  ["programStartS", "motion.programStartS", "Cycle start to first move", "s"],
  ["rapidIpm", "motion.rapidIpm", "Rapid", "in/min"],
];

let panel = null;
// "Try it with example readings": a made-up machine, so a new user sees the whole flow before running anything
const EXAMPLE_MACHINE = { rapidIpm: 1000, accelInS2: 70, junctionDeviationIn: 0.002, toolChangeS: 9, zHomeS: 0, programStartS: 2 };

async function openProgram(text) {
  let d;
  try { d = await vscode.workspace.openTextDocument({ content: text, language: "gcode" }); }
  catch { d = await vscode.workspace.openTextDocument({ content: text }); }   // no G-code language installed
  await vscode.window.showTextDocument(d, { viewColumn: vscode.ViewColumn.Beside, preview: false, preserveFocus: true });
  return d;
}

function open(ctx, deps) {
  if (panel) { panel.reveal(); panel.post(); return; }
  const p = vscode.window.createWebviewPanel("ncOps.calibrate", "Fit the times to my machine", vscode.ViewColumn.Active,
    { enableScripts: true, retainContextWhenHidden: true });
  p.iconPath = vscode.Uri.file(path.join(ctx.extensionPath, "media", "icon.png"));
  let doc = deps.ncDocument();
  let last = null;
  const state = () => {
    if (!doc || doc.isClosed) doc = deps.ncDocument();
    const params = deps.params();
    if (!doc) return { type: "state", file: null, params, keys: KEYS };
    const r = model.analyze(doc.getText(), params, { opHeader: deps.opHeader() });
    const lines = doc.getText().split(/\r?\n/);
    const where = [];
    r.ops.forEach((o) => where.push({ key: "op" + o.line, line: o.line, label: `Start of “${o.name}”`, pred: r.lineStart[o.line] }));
    let k = 0;
    lines.forEach((l, i) => { if (/\bM0?0\b/.test(l.replace(/\(.*?\)/g, ""))) where.push({ key: "m0" + i, line: i, label: `Stop ${++k} (M0, line ${i + 1})${opName(r, i)}`, pred: r.lineStart[i], stop: true }); });
    where.sort((a, b) => a.line - b.line);
    where.push({ key: "end", line: r.nLines, label: "End of the program", pred: r.total });
    const isTest = /\((NC OPS|SOFTJAW TIMING) TEST\)/.test(lines.slice(0, 3).join(" "));
    return { type: "state", file: { name: path.basename(doc.fileName) || "Untitled", total: r.total, ops: r.ops.length, isTest }, where, params, keys: KEYS };
  };
  const opName = (r, i) => { const k = model.opAt(r, i); return k >= 0 ? ` after “${r.ops[k].name}”` : ""; };
  p.post = () => p.webview.postMessage(state());
  p.webview.html = html(p.webview);
  p.webview.onDidReceiveMessage(async (m) => {
    try {
      if (m.type === "ready" || m.type === "refresh") { doc = deps.ncDocument() || doc; p.post(); }
      if (m.type === "example") {
        const tp = makeTestProgram({ units: "in", tools: [1, 2] });
        const d = await openProgram(tp.text);
        doc = d;
        p.post();
        const sim = model.analyze(tp.text, EXAMPLE_MACHINE);
        p.webview.postMessage({ type: "fill", example: true, rows: tp.stops.map((s) => ({ key: "m0" + s.line, time: model.hms(sim.lineStart[s.line]) })) });
      }
      if (m.type === "makeTest") {
        const tp = makeTestProgram({ units: m.units, wcs: m.wcs, box: parseFloat(m.box), feed: parseFloat(m.feed), tools: m.toolChanges ? [m.t1, m.t2].map((x) => parseInt(x, 10)) : null });
        const d = await openProgram(tp.text);
        doc = d;
        p.post();
      }
      if (m.type === "fit") {
        if (!doc) throw new Error("Open the posted program you ran first.");
        const st = state();
        const readings = [];
        for (const row of m.rows) {
          const w = st.where.find((x) => x.key === row.key);
          const s = parseTime(row.time);
          if (!w || !String(row.time || "").trim()) continue;
          if (!isFinite(s)) throw new Error(`“${row.time}” isn't a time. Type it the way the control shows it, like 0:12:25.`);
          readings.push({ line: w.line, seconds: s, label: w.label });
        }
        if (!readings.length) throw new Error("Type at least one run time from the control: the end of the program is enough to start.");
        p.webview.postMessage({ type: "busy" });
        await new Promise((r) => setTimeout(r, 30));
        const res = fit(doc.getText(), readings, deps.params(), { parseOpts: { opHeader: deps.opHeader() } });
        last = res;
        res.example = !!m.example;
        p.webview.postMessage({ type: "result", res, keys: KEYS, file: path.basename(doc.fileName) || "Untitled" });
      }
      if (m.type === "save" && last && last.example) {
        throw new Error("Those are example numbers from a made-up machine, so they weren't saved. Type your own run times and work them out again.");
      }
      if (m.type === "save" && last) {
        const c = vscode.workspace.getConfiguration("ncOps");
        for (const [k, setting] of KEYS) if (k !== "rapidIpm") await c.update(setting, last.params[k], vscode.ConfigurationTarget.Global);
        p.webview.postMessage({ type: "saved" });
        vscode.window.showInformationMessage("SoftJaw G Code Editor: your machine's numbers are saved. Every program's times now use them.");
      }
      if (m.type === "saveRapid") {
        const v = parseFloat(m.value);
        if (!(v > 0)) throw new Error("Type the rapid rate in inches per minute, from the machine's spec sheet.");
        await vscode.workspace.getConfiguration("ncOps").update("motion.rapidIpm", v, vscode.ConfigurationTarget.Global);
        p.post();
      }
      if (m.type === "copy" && last) {
        const P = last.params;
        const json = JSON.stringify({ rapid_ipm: P.rapidIpm, motion_fit: { accel_in_s2: P.accelInS2, junction_deviation_in: P.junctionDeviationIn,
          tool_change_s: P.toolChangeS, op_change_same_tool_s: P.zHomeS, program_start_s: P.programStartS } }, null, 2);
        await vscode.env.clipboard.writeText(json);
        p.webview.postMessage({ type: "copied" });
      }
      if (m.type === "share" && last) {
        const P = last.params;
        const machine = String(m.machine || "").trim() || "(machine and control)";
        const body = [`Machine: ${machine}`, "", "| Number | Value |", "|---|---|",
          ...KEYS.map(([k, , label, unit]) => `| ${label} | ${P[k]} ${unit} |`), "",
          `Fitted from ${last.points.length} run time${last.points.length > 1 ? "s" : ""} on the control; error ${(last.rmsBefore * 100).toFixed(1)} % before, ${(last.rmsAfter * 100).toFixed(1)} % after.`,
          "", "_Made with the SoftJaw G Code Editor's calibration wizard._"].join("\n");
        const url = `${REPO}/issues/new?labels=machine&title=${encodeURIComponent("Machine numbers: " + machine)}&body=${encodeURIComponent(body)}`;
        vscode.env.openExternal(vscode.Uri.parse(url));
      }
    } catch (e) {
      p.webview.postMessage({ type: "error", message: e.message || String(e) });
    }
  });
  const sub = vscode.window.onDidChangeActiveTextEditor((e) => { if (e && deps.isNc(e.document)) { doc = e.document; p.post(); } });
  p.onDidDispose(() => { sub.dispose(); panel = null; });
  panel = p;
}

function html(webview) {
  const nonce = Math.random().toString(36).slice(2) + Date.now().toString(36);
  return `<!doctype html><html><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'nonce-${nonce}';">
<style>
  body { font-family: var(--vscode-font-family); font-size: var(--vscode-font-size); color: var(--vscode-foreground); max-width: 860px; margin: 0 auto; padding: 18px 20px 40px; line-height: 1.45; }
  h1 { font-size: 1.6em; margin: 0 0 4px; } h2 { font-size: 1.15em; margin: 26px 0 8px; }
  .muted { color: var(--vscode-descriptionForeground); } .small { font-size: .92em; }
  .card { border: 1px solid var(--vscode-widget-border, rgba(128,128,128,.35)); border-radius: 6px; padding: 14px 16px; margin: 12px 0; background: var(--vscode-editorWidget-background); }
  .step { display: inline-block; min-width: 22px; height: 22px; border-radius: 11px; text-align: center; line-height: 22px; font-weight: 600; margin-right: 8px;
          background: var(--vscode-badge-background); color: var(--vscode-badge-foreground); }
  label { display: block; margin: 8px 0 3px; }
  input, select { font: inherit; color: var(--vscode-input-foreground); background: var(--vscode-input-background); border: 1px solid var(--vscode-input-border, transparent); padding: 4px 6px; border-radius: 3px; }
  input.time { width: 9em; font-variant-numeric: tabular-nums; } input.num { width: 6em; }
  select { max-width: 100%; }
  button { font: inherit; padding: 6px 14px; border: 0; border-radius: 3px; cursor: pointer; color: var(--vscode-button-foreground); background: var(--vscode-button-background); margin: 6px 8px 0 0; }
  button:hover { background: var(--vscode-button-hoverBackground); }
  button.secondary { color: var(--vscode-button-secondaryForeground); background: var(--vscode-button-secondaryBackground); }
  button.link { background: none; color: var(--vscode-textLink-foreground); padding: 0; margin: 0; }
  .row { display: flex; gap: 8px; align-items: center; margin: 6px 0; flex-wrap: wrap; }
  .row select { flex: 1 1 320px; }
  table { border-collapse: collapse; width: 100%; margin: 8px 0; font-variant-numeric: tabular-nums; }
  th, td { text-align: left; padding: 5px 8px; border-bottom: 1px solid var(--vscode-widget-border, rgba(128,128,128,.25)); }
  th { font-weight: 600; } td.n { text-align: right; } .good { color: var(--vscode-testing-iconPassed, #3fb950); } .bad { color: var(--vscode-errorForeground); }
  .warn { border-left: 3px solid var(--vscode-editorWarning-foreground); padding: 6px 10px; margin: 10px 0; background: var(--vscode-inputValidation-warningBackground, transparent); }
  .err { color: var(--vscode-errorForeground); margin-top: 8px; } .hidden { display: none; }
  details summary { cursor: pointer; margin: 6px 0; }
  .tabs { display: flex; gap: 6px; margin: 14px 0 0; } .tabs button { margin: 0; } .tabs button.off { color: var(--vscode-button-secondaryForeground); background: var(--vscode-button-secondaryBackground); }
</style></head><body>
<h1>Fit the times to your machine</h1>
<p class="muted">SoftJaw G Code Editor predicts run times from a few numbers about your machine: how fast it speeds up, how long a tool change takes. You don't need to know them. Run a program, write down the run time the control shows, type it here, and it works the numbers out.</p>

<div class="tabs"><button id="tabRun">I've run a program</button><button id="tabTest" class="off">Make a test program</button></div>

<div id="paneTest" class="card hidden">
  <p><span class="step">1</span><b>Make a 4-minute test program.</b> It moves only in X and Y with Z at machine home (G53 Z0), with no spindle. Five short sections each end at an M0 stop, so you can read the clock.</p>
  <div class="row"><label>Units <select id="units"><option value="in">inch</option><option value="mm">mm</option></select></label>
    <label>Work offset <input id="wcs" class="num" value="G54"></label>
    <label>Box size <input id="box" class="num" value="4"> <span id="boxU">in</span></label>
    <label>Feed <input id="feed" class="num" value="40"> <span id="feedU">in/min</span></label></div>
  <div class="row"><label><input type="checkbox" id="tc"> Include 4 tool changes, between tools T<input id="t1" class="num" value="1" style="width:3em"> and T<input id="t2" class="num" value="2" style="width:3em"></label></div>
  <div class="warn small">Air cut. The moves stay inside a box of that size around X0 Y0 of the work offset, with Z at machine home. Check that this clears your fixture, run it in your simulator first, and single-block the first moves. You run it at your own risk.</div>
  <button id="make">Create the test program</button>
  <p class="muted small">It opens beside this tab. Save it, send it to the machine, and run it at 100 % feed and rapid override. At every stop, write down the run time, then press Cycle Start. Then type the times below, under “I've run a program”.</p>
</div>

<div id="paneRun" class="card">
  <p><span class="step">1</span><b>The program you ran:</b> <span id="fileName" class="muted">open the posted program in the editor</span> <button class="link" id="refresh">(use the program in the editor)</button></p>
  <p><span class="step">2</span><b>The run times the control showed.</b> The total at the end is enough to start. Each extra reading, like the clock at the start of an operation or at an M0 stop, makes the numbers sharper.</p>
  <p class="small"><button class="link" id="example">Not run anything yet? Try it with example readings</button></p>
  <div id="exampleNote" class="warn small hidden">These are example times from a made-up machine, on the test program. To fit yours, run the test program (or any program) and type your own times over them.</div>
  <div id="rows"></div>
  <button class="secondary" id="add">+ Add another reading</button>
  <p class="small muted">Type times the way the control shows them, like <code>0:33:50</code> or <code>33:50</code>.</p>
  <label><input type="checkbox" id="ovr"> It ran at <b>100 % feed and rapid override</b>, with no feed hold. Time spent in a stop doesn't matter if the clock stops with it.</label>
  <p><span class="step">3</span><button id="go">Work out my machine's numbers</button> <span id="busy" class="muted hidden">Working it out…</span></p>
  <div id="err" class="err"></div>
  <details><summary class="muted small">Rapid rate (from the spec sheet): <span id="rapidNow"></span> in/min</summary>
    <div class="row"><input id="rapid" class="num"> in/min <button class="secondary" id="saveRapid">Set rapid rate</button></div>
    <p class="small muted">The rapid rate isn't fitted: your machine's spec sheet has it (X/Y rapid traverse).</p></details>
</div>

<div id="result" class="hidden">
  <h2>Your machine</h2>
  <table id="params"></table>
  <h2>Your readings</h2>
  <table id="points"></table>
  <div id="notes"></div>
  <button id="save">Use these numbers</button><button class="secondary" id="copy">Copy as a machine file</button>
  <span id="savedMsg" class="good hidden">Saved: every program's times now use them.</span>
  <div id="err2" class="err"></div>
  <div class="card small"><b>Share them?</b> Other people with the same machine can skip this. This opens a GitHub issue with these numbers; nothing is sent until you submit it there.
    <div class="row"><input id="machine" placeholder="Machine and control, e.g. Haas VF-2, NGC" style="flex:1 1 300px"><button class="secondary" id="share">Share on GitHub</button></div></div>
</div>

<script nonce="${nonce}">
  const vscode = acquireVsCodeApi();
  const $ = (id) => document.getElementById(id);
  let st = null;
  const hms = (s) => { s = Math.max(0, Math.round(s)); const h = Math.floor(s / 3600), m = Math.floor(s / 60) % 60, x = s % 60; return h + ':' + String(m).padStart(2, '0') + ':' + String(x).padStart(2, '0'); };
  const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c]));
  function tab(which) { $('paneRun').classList.toggle('hidden', which !== 'run'); $('paneTest').classList.toggle('hidden', which !== 'test');
    $('tabRun').classList.toggle('off', which !== 'run'); $('tabTest').classList.toggle('off', which !== 'test'); }
  $('tabRun').onclick = () => tab('run'); $('tabTest').onclick = () => tab('test');
  $('units').onchange = () => { const mm = $('units').value === 'mm'; $('box').value = mm ? 100 : 4; $('feed').value = mm ? 1000 : 40; $('boxU').textContent = mm ? 'mm' : 'in'; $('feedU').textContent = mm ? 'mm/min' : 'in/min'; };
  function options(sel) { return st.where.map((w) => '<option value="' + w.key + '"' + (w.key === sel ? ' selected' : '') + '>' + esc(w.label) + ' — now predicted ' + hms(w.pred) + '</option>').join(''); }
  function addRow(key, time) {
    const d = document.createElement('div'); d.className = 'row';
    d.innerHTML = '<select>' + options(key) + '</select><input class="time" placeholder="0:00:00" value="' + esc(time || '') + '"><button class="link">remove</button>';
    d.querySelector('button').onclick = () => d.remove();
    $('rows').appendChild(d);
  }
  function rebuild() {
    $('rows').innerHTML = '';
    if (!st.file) { $('fileName').textContent = 'open the posted program in the editor'; return; }
    $('fileName').textContent = st.file.name + ' · ' + st.file.ops + ' ops · now predicted ' + hms(st.file.total);
    if (st.file.isTest) { st.where.filter((w) => w.stop).forEach((w) => addRow(w.key, '')); tab('run'); }
    else addRow('end', '');
  }
  $('example').onclick = () => vscode.postMessage({ type: 'example' });
  $('add').onclick = () => { if (st && st.file) addRow(st.where[0].key, ''); };
  $('refresh').onclick = () => vscode.postMessage({ type: 'refresh' });
  $('make').onclick = () => vscode.postMessage({ type: 'makeTest', units: $('units').value, wcs: $('wcs').value, box: $('box').value, feed: $('feed').value, toolChanges: $('tc').checked, t1: $('t1').value, t2: $('t2').value });
  $('go').onclick = () => {
    $('err').textContent = '';
    if (!$('ovr').checked) { $('err').textContent = 'Tick the box once you know it ran at 100 % feed and rapid override. Otherwise the numbers come out wrong.'; return; }
    const rows = [...$('rows').children].map((d) => ({ key: d.querySelector('select').value, time: d.querySelector('input').value }));
    vscode.postMessage({ type: 'fit', rows, example: !$('exampleNote').classList.contains('hidden') && rows.every((r, i) => r.time === (window.__ex || [])[i]) });
  };
  $('save').onclick = () => vscode.postMessage({ type: 'save' });
  $('copy').onclick = () => vscode.postMessage({ type: 'copy' });
  $('share').onclick = () => vscode.postMessage({ type: 'share', machine: $('machine').value });
  $('saveRapid').onclick = () => vscode.postMessage({ type: 'saveRapid', value: $('rapid').value });
  window.addEventListener('message', (ev) => {
    const m = ev.data;
    if (m.type === 'state') { const sameFile = st && st.file && m.file && st.file.name === m.file.name && st.where.length === m.where.length; st = m; if (!sameFile) rebuild(); else $('fileName').textContent = st.file.name + ' · ' + st.file.ops + ' ops · now predicted ' + hms(st.file.total);
      $('rapidNow').textContent = st.params.rapidIpm; $('rapid').value = st.params.rapidIpm; }
    if (m.type === 'fill') { window.__ex = m.rows.map((r) => r.time); $('rows').innerHTML = ''; m.rows.forEach((r) => addRow(r.key, r.time)); $('ovr').checked = true;
      $('exampleNote').classList.toggle('hidden', !m.example); tab('run'); }
    if (m.type === 'busy') { $('busy').classList.remove('hidden'); }
    if (m.type === 'error') { $('busy').classList.add('hidden'); $('err').textContent = m.message; $('err2').textContent = $('result').classList.contains('hidden') ? '' : m.message; }
    if (m.type === 'copied') { $('copy').textContent = 'Copied'; setTimeout(() => $('copy').textContent = 'Copy as a machine file', 1500); }
    if (m.type === 'saved') { $('savedMsg').classList.remove('hidden'); }
    if (m.type === 'result') {
      $('busy').classList.add('hidden'); $('savedMsg').classList.add('hidden'); $('err').textContent = ''; $('err2').textContent = '';
      const r = m.res;
      $('params').innerHTML = '<tr><th>Number</th><th class="n">Before</th><th class="n">Fitted</th><th></th></tr>' + m.keys.map(([k, , label, unit]) =>
        '<tr><td>' + esc(label) + '</td><td class="n">' + r.base[k] + '</td><td class="n"><b>' + r.params[k] + '</b></td><td class="muted">' + unit + (k === 'rapidIpm' ? ' (not fitted)' : '') + '</td></tr>').join('');
      const pct = (p, v) => ((v - p.real) / p.real * 100);
      $('points').innerHTML = '<tr><th>Where</th><th class="n">Control</th><th class="n">Before</th><th class="n">Fitted</th></tr>' + r.points.map((p) =>
        '<tr><td>' + esc(p.label) + '</td><td class="n">' + hms(p.real) + '</td><td class="n">' + hms(p.before) + ' <span class="muted">(' + pct(p, p.before).toFixed(1) + ' %)</span></td><td class="n"><b>' + hms(p.after) + '</b> <span class="' + (Math.abs(pct(p, p.after)) < 1 ? 'good' : 'bad') + '">(' + pct(p, p.after).toFixed(1) + ' %)</span></td></tr>').join('')
        + '<tr><td colspan="2" class="muted">Average error</td><td class="n">' + (r.rmsBefore * 100).toFixed(1) + ' %</td><td class="n"><b>' + (r.rmsAfter * 100).toFixed(1) + ' %</b></td></tr>';
      $('notes').innerHTML = r.notes.map((n) => '<p class="small muted">' + esc(n) + '</p>').join('');
      $('result').classList.remove('hidden');
      $('result').scrollIntoView({ behavior: 'smooth' });
    }
  });
  vscode.postMessage({ type: 'ready' });
</script></body></html>`;
}

module.exports = { open, html };
