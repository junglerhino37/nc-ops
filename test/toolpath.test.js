// node test/toolpath.test.js: the geometry the toolpath view draws.
"use strict";
const assert = require("assert");
const fs = require("fs");
const path = require("path");
const model = require("../model.js");

const near = (a, b, msg, tol = 1e-5) => a.forEach((v, i) => assert.ok(Math.abs(v - b[i]) < tol, `${msg}: got ${a.map((x) => x.toFixed(4))}, want ${b}`));
const seg = (t, i) => [Array.from(t.pos.subarray(6 * i, 6 * i + 3)), Array.from(t.pos.subarray(6 * i + 3, 6 * i + 6))];

// the demo program: every move after the first is drawn, inside the stock it was written for
{
  const text = fs.readFileSync(path.join(__dirname, "..", "examples", "demo.nc"), "utf8");
  const t = model.toolpath(text);
  const all = model.parse(text).seg.n;
  assert.strictEqual(t.n, all - 1, "only the first move (from an unknown start) is left out");
  const mn = [0, 1, 2].map((a) => Math.min(...Array.from({ length: 2 * t.n }, (_, v) => t.pos[3 * v + a])));
  const mx = [0, 1, 2].map((a) => Math.max(...Array.from({ length: 2 * t.n }, (_, v) => t.pos[3 * v + a])));
  near(mn, [-1.2, -0.3, -0.75], "demo min", 1e-4);
  near(mx, [7.2, 4, 1], "demo max", 1e-4);
  for (let i = 1; i < t.n; i++) if (t.line[i] === t.line[i - 1]) assert.strictEqual(t.end[i - 1], 0, "only the last chord of an arc is an end point");
  console.log(`demo: ${t.n} moves drawn, ${t.end.reduce((s, x) => s + x, 0)} programmed points`);
}

// tilted planes: G68.2 with Hurco's table angles, with Fusion's vectors, and G69 back to the part
{
  const prog = [
    "G90 G20",
    "G0 X0. Y0. Z1.",
    "(Side)",
    "G68.2 X1. Y0. Z0. A-90. C0.",   // A-90: the tool comes in along +Y
    "G0 X0. Y0. Z1.",                // local Z1: one inch out from the +Y face
    "G1 X1. Y0. Z1. F20.",           // local X stays the part's X
    "G1 X1. Y1. Z1.",                // local Y: down the part (-Z)
    "G69",
    "(Vectors)",
    "G68.2 X0. Y0. Z0. I1. J0. K0. U0. V0. W1.", // plane X = part X, plane Y = part Z, so plane Z = -Y
    "G0 X0. Y0. Z2.",
    "G1 Z0. F20.",
    "G69",
    "(Back)",
    "G0 X5. Y5. Z5.",
  ].join("\n");
  const t = model.toolpath(prog);
  assert.strictEqual(t.frames.length, 3);
  const end = (i) => seg(t, i)[1];
  const at = (srcLine) => { for (let i = t.n - 1; i >= 0; i--) if (t.line[i] === srcLine) return i; return -1; };
  near(end(at(4)), [1, 1, 0], "A-90: local Z1 is +Y of the plane origin");
  near(end(at(5)), [2, 1, 0], "A-90: local X is part X");
  near(end(at(6)), [2, 1, -1], "A-90: local Y is part -Z");
  near(end(at(10)), [0, -2, 0], "vector plane: local Z is -Y");
  near(end(at(11)), [0, 0, 0], "vector plane: local Z0 is the origin");
  near(end(at(14)), [5, 5, 5], "G69: back to part coordinates");
  // a G68.2 line is not a move: no segment from its X Y Z
  assert.strictEqual(at(3), -1);
  assert.strictEqual(model.parse(prog).seg.LN.indexOf(3), -1, "G68.2 X1. ... made a move");
  console.log("tilted planes ok");
}

// machine moves: G53 and M140 (Z home) aren't drawn, nor the moves until Z is programmed again
{
  const prog = ["G90 G20", "G0 X0 Y0 Z1", "G1 Z0 F10", "G53 G0 Z0", "G0 X2 Y2", "G0 Z0.5", "G1 Z0 F10", "M140", "G0 X3 Y3", "G0 Z0.2", "G1 Z-0.1"].join("\n");
  const t = model.toolpath(prog);
  const drawn = Array.from(t.line);
  assert.deepStrictEqual(drawn, [2, 6, 10], "drawn lines: " + drawn);
  console.log("machine moves ok");
}

// full circles still draw a circle
{
  const t = model.toolpath("G90 G20\nG0 X1 Y0 Z0\nG1 Z-0.1 F10\nG3 X1 Y0 I-1 J0 F20");
  const pts = [];
  for (let i = 0; i < t.n; i++) if (t.line[i] === 3) pts.push(seg(t, i)[1]);
  assert.ok(pts.length >= 72, "a full circle in 5 degree chords");
  pts.forEach((p) => assert.ok(Math.abs(Math.hypot(p[0], p[1]) - 1) < 1e-6));
  console.log("full circle ok");
}
console.log("toolpath tests ok");
