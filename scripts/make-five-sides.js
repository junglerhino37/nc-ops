// node scripts/make-five-sides.js: writes examples/five-sides.nc, a made-up 3+2 program in the Hurco style: a pocket
// on the top of a 2 in cube and one on each side, each side through G68.2 with the table angles (A-90, C 0/90/180/270).
// The toolpath view turns each plane back onto the part, so the five pockets land on five faces of the cube.
"use strict";
const fs = require("fs");
const path = require("path");

const L = ["%", "O2002 (SOFTJAW 3+2 DEMO)", "(T1 D=0.25 CR=0. - flat end mill)", "(T2 D=0.125 CR=0. - flat end mill)",
  "N1 G90 G17 G40 G80", "N2 G20"];
let n = 3;
const B = (s) => L.push(`N${n++} ${s}`);
const f = (x) => (Math.round(x * 1e4) / 1e4).toFixed(4).replace(/0+$/, "").replace(/\.$/, ".");

function pocket(name, tool, a, c, depth) {
  const side = a !== 0;
  L.push(`(${name})`);
  B("G0 M140");
  if (tool) { B(`T${tool} M6`); B(`S${tool === 1 ? 9000 : 11000} M3`); }
  B(`G0 A${f(a)} C${f(c)}`);
  B(`G68.2 X0. Y0. Z0. A${f(a)} C${f(c)}`);
  B("G54");
  // the face is at local Z = 0 on top, Z = 1 (half the cube) on a side; on a side, local Y runs down the part
  const z0 = side ? 1 : 0, ys = side ? [0.25, 0.75] : [-0.55, 0.55], xs = side ? [-0.6, 0.6] : [-0.55, 0.55];
  const step = side ? 0.1 : 0.11;
  B(`G0 X${f(xs[0])} Y${f(ys[0])}`);
  B(`Z${f(z0 + 0.6)}`);
  B(`G1 Z${f(z0 + 0.05)} F40.`);
  for (let d = depth / 2; d <= depth + 1e-9; d += depth / 2) {
    B(`G1 X${f(xs[0])} Y${f(ys[0])} Z${f(z0 - d)} F20.`);
    let dir = 1;
    for (let y = ys[0]; y <= ys[1] + 1e-9; y += step) {
      B(`G1 X${f(dir > 0 ? xs[1] : xs[0])} Y${f(y)} F80.`);
      dir = -dir;
      if (y + step <= ys[1] + 1e-9) B(`Y${f(y + step)}`);
    }
    // a finishing lap with rounded corners
    const r = 0.06, [x0, x1] = xs, [y0, y1] = ys;
    B(`G1 X${f(x0 + r)} Y${f(y0)}`);
    B(`X${f(x1 - r)}`); B(`G3 X${f(x1)} Y${f(y0 + r)} I0. J${f(r)}`);
    B(`G1 Y${f(y1 - r)}`); B(`G3 X${f(x1 - r)} Y${f(y1)} I${f(-r)} J0.`);
    B(`G1 X${f(x0 + r)}`); B(`G3 X${f(x0)} Y${f(y1 - r)} I0. J${f(-r)}`);
    B(`G1 Y${f(y0 + r)}`); B(`G3 X${f(x0 + r)} Y${f(y0)} I${f(r)} J0.`);
    if (d < depth - 1e-9) B(`G0 Z${f(z0 + 0.1)}`);
  }
  B(`G0 Z${f(z0 + 0.6)}`);
  B("G69");
}

pocket("Top pocket", 1, 0, 0, 0.2);
pocket("Side +Y pocket A-90 C0", 2, -90, 0, 0.1);
pocket("Side -X pocket A-90 C90", 0, -90, 90, 0.1);
pocket("Side -Y pocket A-90 C180", 0, -90, 180, 0.1);
pocket("Side +X pocket A-90 C270", 0, -90, 270, 0.1);
B("G0 M140");
B("G0 A0. C0.");
B("M30");
L.push("%");
const out = path.join(__dirname, "..", "examples", "five-sides.nc");
fs.writeFileSync(out, L.join("\n") + "\n");
console.log("wrote", out, L.length, "lines");
