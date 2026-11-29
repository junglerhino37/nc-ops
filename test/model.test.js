// node test/model.test.js [program.hnc]
// 1. synthetic program: hand-checkable trapezoids, op split, tool changes, Z homes.
// 2. examples/demo.nc: ops, tools, every op timed.
// 3. A real Hurco program (802.hnc, if present: it is not in the repo): the photo stretches must match the reference
//    Python implementation at a 45 in/s^2, dev 0.002 (29 / 82 / 217 / 30 / 57 s, 30.9 min of motion).
"use strict";
const assert = require("assert");
const fs = require("fs");
const m = require("../model.js");

const near = (a, b, tol, msg) => assert.ok(Math.abs(a - b) <= tol, `${msg}: ${a} vs ${b}`);

// --- synthetic ---
const prog = [
  "%", "O0001", "(T1 D=0.5 - flat end mill)", "(T2 D=0.25 - ball)",
  "(OP1 Face T1)", "N1 T1 M6", "N2 G0 M140", "N3 G1 X10. F60.",            // 10 in at 1 in/s
  "(OP2 Finish T2)", "N4 T2 M6", "N5 G1 X0. F120.",                         // reversal: stop, 10 in at 2 in/s
  "N6 G1 X0. Y0.",                                                          // no move
].join("\n");
const p = { accelInS2: 10, rapidIpm: 600, junctionDeviationIn: 0.002, toolChangeS: 30, zHomeS: 5 };
const r = m.analyze(prog, p);
assert.strictEqual(r.ops.length, 2);
assert.deepStrictEqual(r.ops.map((o) => o.tool), ["1", "2"]);
assert.strictEqual(r.ops[0].toolDesc, "D=0.5 - flat end mill");
// a 10 in move from rest to rest at vmax 1 in/s, a 10: accel 0.1 s over 0.05 in each end -> 0.2 + 9.9 = 10.1 s
const move1 = 10.1, move2 = 0.2 * 2 + (10 - 0.4) / 2;                      // vmax 2: 0.2 s, 0.2 in each end
near(r.ops[0].seconds, 30 + 5 + move1, 1e-3, "OP1 = M6 + M140 + move");
near(r.ops[1].seconds, 30 + move2, 1e-3, "OP2 = M6 + move");
near(r.total, r.ops[0].seconds + r.ops[1].seconds, 1e-9, "total");
assert.strictEqual(m.opAt(r, 0), -1);
assert.strictEqual(m.opAt(r, 7), 0);
assert.strictEqual(m.opAt(r, 8), 1);
assert.strictEqual(m.hms(3725), "1:02:05");
assert.strictEqual(m.dur(42), "42 s");
assert.strictEqual(m.dur(125), "2:05");
// metric: the same program in mm gives the same time
const metric = prog.replace("(OP1 Face T1)", "(OP1 Face T1)\nN0 G21").replace(/X(\d+)\./g, (_, v) => `X${v * 25.4}`)
  .replace(/F(\d+)\./g, (_, v) => `F${v * 25.4}`);
near(m.analyze(metric, p).total, r.total, 1e-6, "G21 program converted to inches");
// op names that start with T are ops; tool-list comments are not
const tr = m.analyze("(T1 D=0.25 - flat end mill)\n(Trace1)\nN1 T1 M6\nN2 G1 X1. F10.\n(Thread1)\nN3 G1 X2.", p);
assert.deepStrictEqual(tr.ops.map((o) => o.name), ["Trace1", "Thread1"]);
// a custom header pattern
const cu = m.analyze("(Face1)\n(OPERATION: Pocket)\nN1 G1 X1. F10.", p, { opHeader: /^OPERATION:/ });
assert.deepStrictEqual(cu.ops.map((o) => o.name), ["OPERATION: Pocket"]);
console.log("synthetic ok");

// --- the demo program in the repo ---
const demo = m.analyze(fs.readFileSync(require("path").join(__dirname, "..", "examples", "demo.nc"), "utf8"));
assert.deepStrictEqual(demo.ops.map((o) => o.name), ["Face1", "Pocket1", "Contour finish", "Parallel finish", "Drill1"]);
assert.deepStrictEqual(demo.ops.map((o) => o.tool), ["1", "2", "2", "3", "4"]);
assert.ok(demo.ops.every((o) => o.seconds > 0), "every demo op takes time");
console.log("demo ok: " + demo.ops.map((o) => `${o.name} ${m.dur(o.seconds)}`).join(", ") + `, total ${m.hms(demo.total)}`);

// --- a real program against the reference numbers (NC_OPS_REAL=path/to/802.hnc) ---
const file = process.argv[2] || process.env.NC_OPS_REAL;
if (!file || !fs.existsSync(file)) { console.log("skip: set NC_OPS_REAL to the reference program to run the real-program check"); process.exit(0); }
const text = fs.readFileSync(file, "utf8");
const lines = text.split(/\r?\n/);
const at = (n) => lines.findIndex((l) => l.startsWith(`N${n} `));
const r2 = m.analyze(text, { accelInS2: 45, junctionDeviationIn: 0.002, toolChangeS: 0, zHomeS: 0 });
near(r2.total / 60, 30.9, 0.05, "whole program motion");
for (const [a, b, py] of [[19837, 20407, 29], [20407, 21915, 82], [21915, 26750, 217], [26750, 27354, 30], [27354, 27951, 57]]) {
  near(r2.lineStart[at(b)] - r2.lineStart[at(a)], py, 1, `stretch ${a}->${b}`);
}
console.log(`real program ok: ${r2.segments} segments in ${r2.ms} ms`);
