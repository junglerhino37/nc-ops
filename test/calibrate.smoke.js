// node test/calibrate.smoke.js: the wizard's message handling against a stub of the VS Code API.
// Example readings -> fit -> save is refused; typed readings on the demo program -> fit -> save writes the settings;
// copy puts a machine file on the clipboard; share opens a GitHub issue URL; bad times get a plain message.
"use strict";
const Module = require("module");
const assert = require("assert");
const fs = require("fs");
const path = require("path");

const settings = {}, posted = [], opened = [];
let clip = "", handler = null;
const mkDoc = (text, name) => ({ getText: () => text, fileName: name, isClosed: false, isUntitled: !name.includes("."), languageId: "gcode",
  uri: { scheme: "untitled", toString: () => name }, lineCount: text.split(/\r?\n/).length, lineAt: (i) => ({ text: text.split(/\r?\n/)[i] }) });
const demo = mkDoc(fs.readFileSync(path.join(__dirname, "..", "examples", "demo.nc"), "utf8"), "C:/nc/demo.nc");
const vscode = {
  ViewColumn: { Active: -1, Beside: -2 }, ConfigurationTarget: { Global: 1 }, Uri: { file: (p) => ({ fsPath: p }), parse: (u) => u },
  window: {
    createWebviewPanel: () => ({ webview: { set html(h) { this._h = h; }, postMessage: (m) => { posted.push(m); return Promise.resolve(true); }, onDidReceiveMessage: (f) => { handler = f; } },
      reveal() {}, onDidDispose() {}, set iconPath(v) {} }),
    showTextDocument: () => Promise.resolve(), onDidChangeActiveTextEditor: () => ({ dispose() {} }), showInformationMessage: () => {},
  },
  workspace: {
    openTextDocument: (o) => Promise.resolve(mkDoc(o.content, "Untitled-1")),
    getConfiguration: () => ({ update: (k, v) => { settings[k] = v; return Promise.resolve(); }, get: (k) => settings[k] }),
  },
  env: { clipboard: { writeText: (t) => { clip = t; return Promise.resolve(); } }, openExternal: (u) => { opened.push(u); return Promise.resolve(true); } },
};
const orig = Module._load;
Module._load = function (r, ...a) { return r === "vscode" ? vscode : orig.call(this, r, ...a); };
const model = require("../model.js");
const calibrate = require("../calibrate.js");

(async () => {
  calibrate.open({ extensionPath: path.join(__dirname, "..") }, { ncDocument: () => demo, isNc: () => true, params: () => ({ ...model.DEFAULTS }), opHeader: () => null });
  const send = async (m) => { posted.length = 0; await handler(m); return posted; };
  const last = (type) => [...posted].reverse().find((m) => m.type === type);

  let out = await send({ type: "ready" });
  const st = last("state");
  assert.strictEqual(st.file.name, "demo.nc");
  assert.deepStrictEqual(st.where.filter((w) => w.key.startsWith("op")).map((w) => w.label), ["Start of “Face1”", "Start of “Pocket1”", "Start of “Contour finish”", "Start of “Parallel finish”", "Start of “Drill1”"]);
  assert.strictEqual(st.where[st.where.length - 1].key, "end");
  console.log("state ok:", st.where.length, "places to read the clock");

  // example readings: the test program opens, rows come filled, the fit runs, saving is refused
  out = await send({ type: "example" });
  const fill = last("fill");
  assert.ok(fill && fill.example && fill.rows.length === 6, "six example stops");
  assert.ok(last("state").file.isTest);
  out = await send({ type: "fit", rows: fill.rows, example: true });
  const ex = last("result");
  assert.ok(ex, JSON.stringify(last("error")));
  console.log(`example fit: a ${ex.res.params.accelInS2}, tool change ${ex.res.params.toolChangeS} s, error ${(ex.res.rmsBefore * 100).toFixed(1)} % -> ${(ex.res.rmsAfter * 100).toFixed(2)} %`);
  assert.ok(Math.abs(ex.res.params.accelInS2 - 70) < 12 && Math.abs(ex.res.params.toolChangeS - 9) < 2, "the made-up machine comes back");
  out = await send({ type: "save" });
  assert.match(last("error").message, /example numbers/);
  assert.strictEqual(Object.keys(settings).length, 0, "example never saved");
  console.log("example ok: fitted, not saved");

  // typed readings on the demo program (a machine a bit faster than the defaults)
  calibrate.open; // same panel; point it back at demo.nc
  await send({ type: "refresh" });
  const machine = { ...model.DEFAULTS, accelInS2: 80, toolChangeS: 20, programStartS: 4 };
  const sim = model.analyze(demo.getText(), machine);
  const ops = sim.ops;
  const rows = [{ key: "op" + ops[2].line, time: model.hms(sim.lineStart[ops[2].line]) }, { key: "op" + ops[4].line, time: model.hms(sim.lineStart[ops[4].line]) }, { key: "end", time: model.hms(sim.total) }];
  await send({ type: "fit", rows });
  const r = last("result").res;
  console.log("typed fit:", JSON.stringify({ a: r.params.accelInS2, tc: r.params.toolChangeS, start: r.params.programStartS }), r.points.map((p) => `${model.hms(p.real)}~${model.hms(p.after)}`).join(" "));
  r.points.forEach((p) => assert.ok(Math.abs(p.after - p.real) <= 2, `${p.label} within 2 s`));
  await send({ type: "save" });
  assert.strictEqual(settings["motion.accelInS2"], r.params.accelInS2);
  assert.strictEqual(settings["motion.toolChangeS"], r.params.toolChangeS);
  assert.ok(!("motion.rapidIpm" in settings), "rapid is not overwritten by a fit");
  assert.ok(last("saved"));
  await send({ type: "copy" });
  assert.strictEqual(JSON.parse(clip).motion_fit.accel_in_s2, r.params.accelInS2);
  await send({ type: "share", machine: "Haas VF-2, NGC" });
  assert.match(opened[0], /^https:\/\/github\.com\/junglerhino37\/nc-ops\/issues\/new\?/);
  assert.match(decodeURIComponent(opened[0]), /Haas VF-2, NGC/);
  console.log("save, copy, share ok");

  // mistakes get plain messages
  await send({ type: "fit", rows: [{ key: "end", time: "soon" }] });
  assert.match(last("error").message, /isn't a time/);
  await send({ type: "fit", rows: [{ key: "end", time: "" }] });
  assert.match(last("error").message, /at least one run time/);
  await send({ type: "fit", rows: [{ key: "op" + ops[4].line, time: "0:09:00" }, { key: "end", time: "0:08:00" }] });
  assert.match(last("error").message, /not later than/);
  await send({ type: "saveRapid", value: "1400" });
  assert.strictEqual(settings["motion.rapidIpm"], 1400);
  console.log("calibrate smoke ok");
})().catch((e) => { console.error(e); process.exit(1); });
