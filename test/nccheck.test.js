// node test/nccheck.test.js: NC Ops' side of NC Check. Reading a report (always), and a real check of NC Check's
// example when NC Check is set up beside this repo (or at NC_CHECK=path/to/nc-check).
"use strict";
const assert = require("assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const nc = require("../nccheck.js");

(async () => {
  // a results folder, as NC Check writes it
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "ncops-check-"));
  const prog = path.join(tmp, "oops.nc");
  fs.writeFileSync(prog, "%\n(Top)\nG0 X0 Y0 Z1\n");
  const out = nc.resultsFor(prog);
  fs.mkdirSync(out);
  const rep = {
    voxel_mm: 0.5, events_total: 3, events_by_type: { gouge: 1, "vise-contact": 1, "holder-in-stock": 1 },
    ops: [{ op: "Top", feed_s: 100, air_feed_s: 25, air_feed_pct: 25, removed_mm3: 6000, hits: 2 },
      { op: "Top", feed_s: 100, air_feed_s: 75, air_feed_pct: 75, removed_mm3: 0, hits: 0 }],
    events: [{ type: "gouge", op: "Top", tool: 1, line: 3, voxels: 12 }, { type: "holder-in-stock", op: "Top", tool: 1, line: 3, voxels: 40 },
      { type: "gouge", op: "Top", tool: 1, line: 3, voxels: 2 }, { type: "vise-contact", op: "Top", tool: 1, line: 2, part_of_tool: "holder", voxels: 3 }],
  };
  fs.writeFileSync(path.join(out, "report.json"), JSON.stringify(rep));
  let r = nc.readResults(out, prog);
  assert.strictEqual(r.total, 3);
  assert.deepStrictEqual(r.byLine.get(2).map((e) => e.type), ["gouge", "holder-in-stock"], "one problem per kind and line, 0-based");
  assert.match(r.byLine.get(1)[0].text, /Tool touches the vise.*the holder.*3 voxels at 0.5 mm/);
  assert.deepStrictEqual(r.ops.get("Top"), { airPct: 50, airS: 100, feedS: 200, cutCm3: 6, events: 2 }, "an op split in two adds up");
  assert.strictEqual(r.stale, false);
  const later = new Date(Date.now() + 60000);
  fs.utimesSync(prog, later, later);
  assert.strictEqual(nc.readResults(out, prog).stale, true, "a program edited after the check");
  assert.strictEqual(nc.readResults(path.join(tmp, "nothing"), prog), null);
  // finding the bundle beside the program
  assert.strictEqual(nc.findBundle(prog), null);
  fs.mkdirSync(path.join(tmp, "job-bundle"));
  fs.writeFileSync(path.join(tmp, "job-bundle", "bundle.json"), "{}");
  assert.strictEqual(nc.findBundle(prog), path.join(tmp, "job-bundle"), "the one folder with a bundle.json");
  fs.mkdirSync(path.join(tmp, "bundle"));
  fs.writeFileSync(path.join(tmp, "bundle", "bundle.json"), "{}");
  assert.strictEqual(nc.findBundle(prog), path.join(tmp, "bundle"), "a folder named bundle wins");
  assert.ok(nc.expand("~/x").startsWith(os.homedir()) && nc.expand("${workspaceFolder}/b", "W") === "W/b");
  // what runs is the user's choice only: no ${workspaceFolder}, and a folder's settings can't set either path
  assert.ok(nc.expandUser("~/x").startsWith(os.homedir()) && nc.expandUser("${workspaceFolder}/evil") === "" && nc.expandUser("") === "");
  const pkg = require("../package.json"), props = [].concat(pkg.contributes.configuration).reduce((a, c) => Object.assign(a, c.properties), {});
  for (const k of ["ncOps.check.folder", "ncOps.check.python"]) {
    assert.strictEqual(props[k].scope, "machine", k + " is a user setting only");
    assert.ok(pkg.capabilities.untrustedWorkspaces.restrictedConfigurations.includes(k), k + " is restricted");
  }
  console.log("report reading ok");

  // a real check, if NC Check is here
  const folder = process.env.NC_CHECK || path.join(__dirname, "..", "..", "nc-check");
  const python = nc.pythonFor(folder);
  if (!nc.isNcCheckFolder(folder) || !python) { console.log("skip: no NC Check set up at " + folder); return; }
  const ex = path.join(folder, "examples", "five-sides");
  const p2 = path.join(tmp, "oops2.nc");
  fs.copyFileSync(path.join(ex, "oops.nc"), p2);
  const lines = [];
  const job = nc.run({ folder, python, bundle: ex, programs: [p2], out: nc.resultsFor(p2), voxel: 1, cpu: true }, (l) => lines.push(l));
  const res = await job.promise;
  assert.ok(res.ok, res.message + "\n" + lines.join("\n"));
  assert.ok(lines[lines.length - 1].startsWith("NCCHECK done"), lines.slice(-3).join("\n"));
  r = nc.readResults(res.out, p2);
  const src = fs.readFileSync(p2, "utf8").split(/\r?\n/);
  const at = (n) => src.findIndex((l) => l.startsWith(n + " "));
  assert.deepStrictEqual(r.byLine.get(at("N11")).map((e) => e.type), ["rapid-in-material"]);
  assert.ok(r.byLine.get(at("N14")).some((e) => e.type === "gouge"));
  assert.ok(r.byLine.get(at("N18")).some((e) => e.type === "vise-contact"));
  assert.ok(r.viewer && r.md, "viewer.html and report.md");
  // a failure says why
  const bad = await nc.run({ folder, python, bundle: path.join(tmp, "nothing"), programs: [p2], out: path.join(tmp, "o2"), voxel: 1, cpu: true }).promise;
  assert.ok(!bad.ok && /no bundle\.json/.test(bad.message), bad.message);
  console.log(`real check ok: ${r.total} events on ${r.byLine.size} lines, ${lines.length} lines of output`);
  fs.rmSync(tmp, { recursive: true, force: true });
})().catch((e) => { console.error(e); process.exit(1); });
