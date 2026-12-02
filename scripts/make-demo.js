// node scripts/make-demo.js -> examples/demo.nc: a made-up 3-axis program in the shape Fusion posts write
// (tool list, one comment line per operation, M6 tool changes), for trying NC Ops and for the tests.
"use strict";
const fs = require("fs");
const path = require("path");

const out = [];
let n = 0;
const f = (v) => (Math.round(v * 10000) / 10000).toFixed(4).replace(/0+$/, "").replace(/\.$/, ".");
const N = (s) => out.push(`N${++n} ${s}`);

out.push("%", "O1001 (SOFTJAW DEMO)", "(T1 D=2. CR=0. - face mill)", "(T2 D=0.5 CR=0. - flat end mill)",
  "(T3 D=0.25 CR=0.125 - ball end mill)", "(T4 D=0.201 - drill)");
N("G90 G17 G40 G80"); N("G20");

// Face: zigzag over 6 x 4 in with a 2 in face mill
out.push("(Face1)");
N("T1 M6"); N("S6000 M3"); N("G54"); N("G0 X-1.2 Y0. Z1."); N("Z0.1"); N("G1 Z0. F40.");
for (let i = 0, y = 0; y <= 4; i++, y += 1.4) { N(`G1 X${f(i % 2 ? -1.2 : 7.2)} Y${f(y)} F80.`); N(`Y${f(Math.min(4, y + 1.4))}`); }
N("G0 Z1.");

// Pocket: adaptive-like loops, arcs at the corners, three depths
out.push("(Pocket1)");
N("T2 M6"); N("S10000 M3"); N("G0 X3. Y2. Z1."); N("Z0.1");
for (let d = 1; d <= 3; d++) {
  N(`G1 Z${f(-0.15 * d)} F30.`);
  for (let k = 1; k <= 8; k++) {
    const w = 0.15 * k, h = 0.1 * k, r = 0.05;
    N(`G1 X${f(3 + w - r)} Y${f(2 - h)} F120.`);
    N(`G3 X${f(3 + w)} Y${f(2 - h + r)} I0. J${f(r)}`);
    N(`G1 Y${f(2 + h - r)}`);
    N(`G3 X${f(3 + w - r)} Y${f(2 + h)} I${f(-r)} J0.`);
    N(`G1 X${f(3 - w + r)}`);
    N(`G3 X${f(3 - w)} Y${f(2 + h - r)} I0. J${f(-r)}`);
    N(`G1 Y${f(2 - h + r)}`);
    N(`G3 X${f(3 - w + r)} Y${f(2 - h)} I${f(r)} J0.`);
  }
  N("G0 Z0.1"); N("X3. Y2.");
}
N("G0 Z1.");

// Contour: full circles around a boss, stepping down
out.push("(Contour finish)");
N("G0 X1.5 Y-0.3 Z1."); N("Z0.1");
for (let d = 1; d <= 4; d++) {
  N(`G1 Z${f(-0.1 * d)} F30.`); N("G1 X1.5 Y-0.3 F60.");
  N("G2 X1.5 Y-0.3 I0. J1.3");
}
N("G0 Z1.");

// Surface: many short moves (where acceleration matters most), ball mill raster over a bump
out.push("(Parallel finish)");
N("T3 M6"); N("S12000 M3"); N("G0 X0.5 Y0.5 Z1."); N("Z0.2");
for (let j = 0; j <= 30; j++) {
  const y = 0.5 + j * 0.1;
  for (let i = 0; i <= 50; i++) {
    const xi = j % 2 ? 50 - i : i, x = 0.5 + xi * 0.1;
    const z = 0.15 * Math.exp(-(((x - 3) ** 2) + ((y - 2) ** 2)) / 1.2) - 0.05;
    N(`G1 X${f(x)} Y${f(y)} Z${f(z)} F90.`);
  }
}
N("G0 Z1.");

// Drill: peck by hand (G1 / G0), 6 holes
out.push("(Drill1)");
N("T4 M6"); N("S4000 M3");
for (let h = 0; h < 6; h++) {
  const x = 0.75 + h, y = h % 2 ? 3.4 : 0.6;
  N(`G0 X${f(x)} Y${f(y)} Z0.1`);
  for (let p = 1; p <= 3; p++) { N(`G1 Z${f(-0.25 * p)} F12.`); N("G0 Z0.1"); }
}
N("G0 Z1."); N("M5"); N("M30"); out.push("%");

const dest = path.join(__dirname, "..", "examples", "demo.nc");
fs.mkdirSync(path.dirname(dest), { recursive: true });
fs.writeFileSync(dest, out.join("\r\n") + "\r\n");
console.log(`${dest}: ${out.length} lines`);
