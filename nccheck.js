"use strict";
// NC Ops as a front end for NC Check (https://github.com/junglerhino37/nc-check): find NC Check and the program's check
// bundle, run the check on the program, and read its report into what the editor shows (problems by line, air time
// per op). Plain Node, no VS Code: extension.js wires it up.
const fs = require("fs");
const os = require("os");
const path = require("path");
const cp = require("child_process");

const RELEASES = "https://github.com/junglerhino37/nc-check#install";

// what each finding means, in a line
const KINDS = {
  "holder-in-stock": { sev: "error", title: "Holder hits stock" },
  "body-in-stock": { sev: "error", title: "Neck or shank hits stock" },
  "gouge": { sev: "error", title: "Gouges the part" },
  "rapid-in-material": { sev: "error", title: "Rapid through material" },
  "vise-contact": { sev: "error", title: "Tool touches the vise or fixture" },
};
const kindTitle = (t) => (KINDS[t] ? KINDS[t].title : t.replace(/-/g, " ").replace(/^./, (c) => c.toUpperCase()));

/** The NC Check folder's Python: its .venv (made by setup.ps1 / setup.sh), unless one is given. */
function pythonFor(folder, override) {
  if (override) return override;
  if (!folder) return null;
  const win = path.join(folder, ".venv", "Scripts", "python.exe"), nix = path.join(folder, ".venv", "bin", "python");
  if (fs.existsSync(win)) return win;
  if (fs.existsSync(nix)) return nix;
  return null;
}

function isNcCheckFolder(folder) { return !!folder && fs.existsSync(path.join(folder, "check.py")); }
function isBundle(dir) { return !!dir && fs.existsSync(path.join(dir, "bundle.json")); }

/** Where the program's check bundle probably is: <dir>/bundle, <dir>/<name>-bundle, <dir>/<name>.bundle, or the one
 *  folder beside the program with a bundle.json in it. */
function findBundle(program) {
  const dir = path.dirname(program), base = path.basename(program).replace(/\.[^.]+$/, "");
  for (const c of [path.join(dir, "bundle"), path.join(dir, base + "-bundle"), path.join(dir, base + ".bundle")]) if (isBundle(c)) return c;
  let found = [];
  try { found = fs.readdirSync(dir, { withFileTypes: true }).filter((d) => d.isDirectory() && isBundle(path.join(dir, d.name))); } catch { /* unreadable */ }
  return found.length === 1 ? path.join(dir, found[0].name) : null;
}

/** The results folder for a program: <program>.nccheck beside it. */
function resultsFor(program) { return program + ".nccheck"; }

/** Run NC Check on the program(s). onLine gets each line it prints. Returns {promise, kill}; the promise resolves to
 *  {ok, out, code, message}. */
function run({ folder, python, bundle, programs, out, voxel, cpu }, onLine) {
  const args = ["-u", path.join(folder, "check.py"), bundle, ...programs, "--out", out, "--voxel", String(voxel || 0.5)];
  if (cpu) args.push("--cpu");
  const child = cp.spawn(python, args, { cwd: folder, windowsHide: true });
  let last = "", buf = "";
  const feed = (chunk) => {
    buf += chunk.toString("latin1");
    let k;
    while ((k = buf.indexOf("\n")) >= 0) {
      const line = buf.slice(0, k).replace(/\r$/, "");
      buf = buf.slice(k + 1);
      if (line.trim()) { last = line; onLine && onLine(line); }
    }
  };
  child.stdout.on("data", feed);
  child.stderr.on("data", feed);
  const promise = new Promise((resolve) => {
    child.on("error", (e) => resolve({ ok: false, out, code: -1, message: `couldn't start ${python}: ${e.message}` }));
    child.on("close", (code) => {
      if (buf.trim()) { last = buf.trim(); onLine && onLine(last); }
      const ok = code === 0 && fs.existsSync(path.join(out, "report.json"));
      resolve({ ok, out, code, message: ok ? "" : (last.startsWith("NCCHECK failed") ? last.slice(15).replace(/^[:\s]+/, "") : last || `exit ${code}`) });
    });
  });
  return { promise, kill: () => { try { child.kill(); } catch { /* gone */ } } };
}

/**
 * Read a results folder into what NC Ops shows. Returns null if there's no report, else
 * {dir, when (ms), stale (older than the program), byLine: Map(0-based line -> [{type, title, text, sev}]),
 *  ops: Map(op name -> {airPct, airS, feedS, cutCm3, events}), total, byType, viewer (path or null), md (path or null)}.
 */
function readResults(dir, program) {
  const f = path.join(dir, "report.json");
  if (!fs.existsSync(f)) return null;
  let rep;
  try { rep = JSON.parse(fs.readFileSync(f, "utf8")); } catch { return null; }
  const when = fs.statSync(f).mtimeMs;
  let stale = false;
  try { stale = program && fs.statSync(program).mtimeMs > when + 1000; } catch { /* no program */ }
  const byLine = new Map();
  for (const e of rep.events || []) {
    if (!e.line) continue;
    const li = e.line - 1, kind = KINDS[e.type] || { sev: "warning" };
    const bits = [];
    if (e.tool !== undefined && e.tool !== null) bits.push("T" + e.tool);
    if (e.part_of_tool) bits.push(e.part_of_tool === "cut" ? "the flutes" : "the " + e.part_of_tool);
    if (e.voxels) bits.push(`${e.voxels} voxel${e.voxels === 1 ? "" : "s"} at ${rep.voxel_mm} mm`);
    const text = `${kindTitle(e.type)}${bits.length ? " (" + bits.join(", ") + ")" : ""}`;
    const list = byLine.get(li) || [];
    if (!list.some((x) => x.type === e.type)) list.push({ type: e.type, title: kindTitle(e.type), text, sev: kind.sev, op: e.op });
    byLine.set(li, list);
  }
  const ops = new Map();
  for (const o of rep.ops || []) {
    const name = String(o.op || "").trim();
    const prev = ops.get(name);
    const v = { airPct: o.air_feed_pct || 0, airS: o.air_feed_s || 0, feedS: o.feed_s || 0, cutCm3: (o.removed_mm3 || 0) / 1000, events: o.hits || 0 };
    if (prev) { // the same op name twice (a tool change inside it): add them up
      prev.airS += v.airS; prev.feedS += v.feedS; prev.cutCm3 += v.cutCm3; prev.events += v.events;
      prev.airPct = prev.feedS ? Math.round(1000 * prev.airS / prev.feedS) / 10 : 0;
    } else ops.set(name, v);
  }
  const viewer = path.join(dir, "viewer.html"), md = path.join(dir, "report.md");
  return {
    dir, when, stale, byLine, ops, total: rep.events_total || 0, byType: rep.events_by_type || {}, voxel: rep.voxel_mm,
    viewer: fs.existsSync(viewer) ? viewer : null, md: fs.existsSync(md) ? md : null,
    runtimeS: rep.runtime_s,
  };
}

/** A path from a setting: ~ and ${workspaceFolder} expanded. */
function expand(p, ws) {
  if (!p) return "";
  return p.trim().replace(/^~(?=$|[\\/])/, os.homedir()).replace(/\$\{workspaceFolder\}/g, ws || "");
}

/** A path to something that gets run: ~ expanded, and "" if it points into whatever folder is open. */
function expandUser(p) { return !p || /\$\{workspaceFolder\}/.test(p) ? "" : expand(p); }

module.exports = { KINDS, kindTitle, pythonFor, isNcCheckFolder, isBundle, findBundle, resultsFor, run, readResults, expand, expandUser, RELEASES };
