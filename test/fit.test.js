// node test/fit.test.js: calibration. A simulated run of the test program on a known machine must give that
// machine's numbers back; time parsing; bad input is caught. With NC_OPS_REAL set to the Hurco program the defaults
// were fitted on, its six control photos must give about 45 in/s^2 again.
"use strict";
const assert = require("assert");
const fs = require("fs");
const m = require("../model.js");
const { parseTime, fit, makeTestProgram } = require("../fit.js");

const near = (a, b, tol, msg) => assert.ok(Math.abs(a - b) <= tol, `${msg}: ${a} vs ${b}`);

// time parsing
assert.strictEqual(parseTime("1:02:03"), 3723);
assert.strictEqual(parseTime("62:03"), 3723);
assert.strictEqual(parseTime("3723"), 3723);
assert.strictEqual(parseTime("1h 2m 3s"), 3723);
assert.strictEqual(parseTime("12m"), 720);
assert.ok(Number.isNaN(parseTime("")));
assert.ok(Number.isNaN(parseTime("soon")));
console.log("parseTime ok");

// the test program: stops are M0 lines, ops are its sections, everything at Z machine home
for (const units of ["in", "mm"]) {
  const tp = makeTestProgram({ units, tools: [1, 2] });
  const lines = tp.text.split(/\r?\n/);
  assert.strictEqual(tp.stops.length, 6);
  for (const s of tp.stops) assert.match(lines[s.line], /\bM0\b/);
  assert.ok(lines.some((l) => /G53 G0 Z0\./.test(l)));
  assert.ok(!lines.some((l) => /\bZ-/.test(l)), "never moves Z down");
  assert.ok(!lines.some((l) => /\bM0?3\b|\bS\d/.test(l)), "no spindle");
  const r = m.analyze(tp.text);
  assert.deepStrictEqual(r.ops.map((o) => o.name), ["1 Long feeds", "2 Short moves", "3 Corners", "4 Arcs", "5 Rapids", "6 Tool changes"]);
  assert.ok(r.total > 60 && r.total < 600, `test program runs ${r.total} s`);
  console.log(`test program (${units}): ${r.ops.map((o) => `${o.name} ${m.dur(o.seconds)}`).join(", ")}`);
}

// simulate a machine and fit it back
const truth = { accelInS2: 90, junctionDeviationIn: 0.002, toolChangeS: 12, zHomeS: 8, programStartS: 3, rapidIpm: 1102 };
const tp = makeTestProgram({ tools: [1, 2] });
const sim = m.analyze(tp.text, truth);
const readings = tp.stops.map((s) => ({ line: s.line, seconds: Math.round(sim.lineStart[s.line]), label: s.label }));
const res = fit(tp.text, readings, { rapidIpm: 1102 });
console.log("fit:", JSON.stringify({ a: res.params.accelInS2, dev: res.params.junctionDeviationIn, tc: res.params.toolChangeS, start: res.params.programStartS }),
  `rms ${(res.rmsBefore * 100).toFixed(1)}% -> ${(res.rmsAfter * 100).toFixed(2)}%, ${res.evaluations} plans`);
near(res.params.accelInS2, 90, 15, "acceleration recovered");
// what matters: the fitted numbers predict a different program like the true machine would
const demoText = fs.readFileSync(require("path").join(__dirname, "..", "examples", "demo.nc"), "utf8");
const demoTrue = m.analyze(demoText, truth), demoFit = m.analyze(demoText, res.params);
console.log(`demo.nc on the simulated machine: true ${m.hms(demoTrue.total)}, fitted ${m.hms(demoFit.total)}`);
demoTrue.ops.forEach((o, i) => near(demoFit.ops[i].seconds / o.seconds, 1, 0.05, `demo op ${o.name} within 5 %`));
near(res.params.toolChangeS, 12, 2, "tool change recovered");
assert.ok(res.rmsAfter < 0.01, "fits the readings within 1 %");
assert.ok(res.rmsAfter < res.rmsBefore);

// one reading only (the total): acceleration moves, the fixed costs stay put
const one = fit(tp.text, [{ line: sim.nLines, seconds: Math.round(sim.total), label: "End" }], { rapidIpm: 1102 });
assert.ok(one.notes.some((n) => /best guess/.test(n)));
near(m.analyze(tp.text, one.params).total, sim.total, 2, "one reading: the total matches");

// readings that go backwards are refused with a clear message
assert.throws(() => fit(tp.text, [{ line: 10, seconds: 50, label: "A" }, { line: 20, seconds: 40, label: "B" }]), /not later than/);
console.log("fit ok");

// the real program the defaults came from
const file = process.env.NC_OPS_REAL;
if (!file || !fs.existsSync(file)) { console.log("skip: set NC_OPS_REAL for the real-program fit"); process.exit(0); }
const text = fs.readFileSync(file, "utf8");
const ls = text.split(/\r?\n/);
const at = (n) => ls.findIndex((l) => l.startsWith(`N${n} `));
const photos = [[19837, "0:12:25"], [20407, "0:12:54"], [21915, "0:14:16"], [26750, "0:17:52"], [27354, "0:18:30"], [27951, "0:19:27"]];
const real = fit(text, photos.map(([n, t]) => ({ line: at(n), seconds: parseTime(t), label: `N${n}` })), {});
console.log("802 fit:", JSON.stringify(real.params), `rms ${(real.rmsBefore * 100).toFixed(1)}% -> ${(real.rmsAfter * 100).toFixed(2)}%`);
for (const p of real.points) console.log(`  ${p.label}  real ${m.hms(p.real)}  before ${m.hms(p.before)}  after ${m.hms(p.after)}`);
near(real.params.accelInS2, 45, 10, "802 acceleration");
assert.ok(real.rmsAfter < 0.01);
console.log("real program fit ok");
