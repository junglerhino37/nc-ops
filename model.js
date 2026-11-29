"use strict";
// NC Ops time model: a look-ahead motion planner, the way a modern CNC control moves.
//
//   * every move is a straight segment (arcs split into <= 5 deg chords) with its programmed F, G0 at rapid;
//   * one acceleration a [in/s^2] for all axes;
//   * corner speed limited by a junction deviation dev [in]: v = sqrt(a dev s / (1 - s)) (the grbl formula);
//   * arcs also obey v <= sqrt(a r);
//   * forward / backward pass, then each segment's time from its trapezoid;
//   * fixed costs on top: each M6 (tool change) and each M140 (Z home + A/C reorientation).
// A/C motion itself is not timed; the M140 cost carries the reorientation. Lengths are inches internally: a G21 (mm)
// program is converted as it is read. The defaults were fitted on a Hurco VM10Ui against its own runtime readout.

const DEFAULTS = {
  rapidIpm: 1102,             // Hurco VM10Ui rapid
  accelInS2: 45,              // fitted: reproduces four cutting stretches of a real program within 1 s
  junctionDeviationIn: 0.002, // not pinned down by the fit (0.0001-0.016 in fit equally well once a adjusts)
  toolChangeS: 47,            // per M6
  zHomeS: 8,                  // per M140 (Hurco: Z home + rotary reorientation between ops)
  programStartS: 0,           // cycle start to first motion
};

const WORD = /([A-Z])([-+]?\d*\.?\d+)/g;

// Fusion's posts write each operation's name as a whole-line comment, e.g. (OP1 Rough 12 bull T3500). The tool list
// (T1250 D=0.25 ...) and the machine block ((Machine), (  vendor: Hurco)) are comments too and are skipped.
function defaultOpHeader(inner) {
  return !(/^T\d+(\s|$)/.test(inner) || inner.startsWith(" ") || inner.startsWith("Machine"));
}

/** Parse the program into chord segments plus per-line events and the op list.
 *  opts.opHeader: optional RegExp tested against the comment's inner text instead of the default rule. */
function parse(text, opts) {
  const isOpHeader = opts && opts.opHeader ? (s) => opts.opHeader.test(s) : defaultOpHeader;
  const lines = text.split(/\r?\n/);
  const nLines = lines.length;
  // growable segment arrays
  let cap = 1 << 16, n = 0;
  let L = new Float64Array(cap), DX = new Float64Array(cap), DY = new Float64Array(cap), DZ = new Float64Array(cap);
  let V = new Float64Array(cap), R = new Float64Array(cap), LN = new Int32Array(cap), RAP = new Uint8Array(cap);
  // for drawing: start point (program coordinates), frame index, and GEO bits: 1 = don't draw (start not known, or a
  // G53 / G28 machine move), 2 = last chord of its line (the programmed end point)
  let PX = new Float64Array(cap), PY = new Float64Array(cap), PZ = new Float64Array(cap);
  let FR = new Uint16Array(cap), GEO = new Uint8Array(cap);
  function push(len, dx, dy, dz, vmax, r, line, rapid, p0, geo) {
    if (n === cap) {
      cap *= 2;
      const grow = (a, T) => { const b = new T(cap); b.set(a); return b; };
      L = grow(L, Float64Array); DX = grow(DX, Float64Array); DY = grow(DY, Float64Array); DZ = grow(DZ, Float64Array);
      V = grow(V, Float64Array); R = grow(R, Float64Array); LN = grow(LN, Int32Array); RAP = grow(RAP, Uint8Array);
      PX = grow(PX, Float64Array); PY = grow(PY, Float64Array); PZ = grow(PZ, Float64Array);
      FR = grow(FR, Uint16Array); GEO = grow(GEO, Uint8Array);
    }
    L[n] = len; DX[n] = dx; DY[n] = dy; DZ[n] = dz; V[n] = vmax; R[n] = r; LN[n] = line; RAP[n] = rapid;
    PX[n] = p0[0]; PY[n] = p0[1]; PZ[n] = p0[2]; FR[n] = frame; GEO[n] = geo; n++;
  }

  const tools = {};               // T number -> description from the header tool list
  const ops = [];
  const events = [];              // {line, kind: "M6" | "M140", tool}
  let pos = [0, 0, 0];
  let mode = 0, plane = 17, feed = null, inc = false, u = 1; // u: program units -> inches
  let curTool = null, op = null;
  // tilted work planes (G68.2 / G68): frames[k] maps program coordinates to the part: p = O + R p'
  const frames = [{ O: [0, 0, 0], R: [1, 0, 0, 0, 1, 0, 0, 0, 1], line: -1 }];
  let frame = 0;
  const known = [false, false, false]; // is each axis's position known in work coordinates (for drawing only)

  for (let li = 0; li < nLines; li++) {
    const raw = lines[li];
    const s = raw.trim();
    if (!s) continue;
    if (s.startsWith("(") && s.endsWith(")")) {
      const inner = s.slice(1, -1);
      const tm = /^T(\d+)\s+(.*)$/.exec(inner);
      if (tm) tools[tm[1]] = tm[2];
      if (isOpHeader(inner)) {
        op = { name: inner.trim(), line: li, tool: curTool, toolChange: false };
        ops.push(op);
      }
      continue;
    }
    const code = s.replace(/\(.*?\)/g, "");
    let newPos = pos.slice(), ijk = null, any = false, m6 = false, tWord = null;
    // G codes that take X/Y/Z as something other than a position, machine moves, the rotary angles of a G68.2
    let setFrame = null, nonMove = false, machineMove = false, homeMove = false, cancelFrame = false, zHome = false;
    const w = {};
    WORD.lastIndex = 0;
    let m;
    while ((m = WORD.exec(code))) {
      any = true;
      const k = m[1], x = parseFloat(m[2]);
      if (k !== "G" && k !== "M" && k !== "N") w[k] = x;
      if (k === "G") {
        if (x === 68.2 || x === 68.3 || x === 68) { setFrame = x; nonMove = true; }
        else if (x === 69) cancelFrame = true;
        else if (x === 10 || x === 92 || x === 52 || x === 4 || x === 65) nonMove = true;
        else if (x === 53) machineMove = true;
        else if (x === 28 || x === 30) homeMove = true;
        if (x === 0 || x === 1 || x === 2 || x === 3) mode = x;
        else if (x === 20) u = 1;
        else if (x === 21) u = 1 / 25.4;
        else if (x === 17 || x === 18 || x === 19) plane = x;
        else if (x === 91) inc = true;
        else if (x === 90) inc = false;
      } else if (k === "M") {
        if (x === 6) m6 = true;
        else if (x === 140) { events.push({ line: li, kind: "M140" }); zHome = true; }
      } else if (k === "T") {
        tWord = String(Math.round(x));
      } else if (k === "F") {
        feed = (x * u) / 60;
      } else if (k === "X" || k === "Y" || k === "Z") {
        const i = "XYZ".indexOf(k);
        newPos[i] = inc ? pos[i] + x * u : x * u;
      } else if (k === "I" || k === "J" || k === "K") {
        ijk = ijk || [0, 0, 0];
        ijk["IJK".indexOf(k)] = x * u;
      }
    }
    if (!any) continue;
    if (cancelFrame) frame = 0;
    if (setFrame !== null) {
      frames.push(frameFrom(setFrame, w, u, li));
      frame = frames.length - 1;
    }
    if (nonMove) { newPos = pos.slice(); ijk = null; } // G68.2 X0 Y0 Z0 / G10 / G92 ... are not moves
    if (zHome) known[2] = false;
    if (m6) {
      curTool = tWord || curTool;
      events.push({ line: li, kind: "M6", tool: curTool });
      if (op && !op.toolChange) { op.tool = curTool; op.toolChange = true; }
    }
    // drawing: a move is drawn only when its start is known in work coordinates; G53 / G28 / G30 moves never are
    const startKnown = known[0] && known[1] && known[2] && !machineMove && !homeMove;
    if (!nonMove) for (let i = 0; i < 3; i++) if ("XYZ"[i] in w) known[i] = !(machineMove || homeMove);
    const hide = startKnown ? 0 : 1;
    const d = [newPos[0] - pos[0], newPos[1] - pos[1], newPos[2] - pos[2]];
    const dl = Math.hypot(d[0], d[1], d[2]);
    const isArc = (mode === 2 || mode === 3) && ijk && Math.hypot(ijk[0], ijk[1], ijk[2]) > 1e-9;
    if (dl < 1e-9 && !isArc) { pos = newPos; continue; } // an arc back to its start is a full circle, not nothing
    const rapid = mode === 0;
    const vmax = rapid ? null : feed; // null -> rapid, filled in by plan()
    if (isArc) {
      const [a, b] = plane === 17 ? [0, 1] : plane === 18 ? [2, 0] : [1, 2];
      const c = 3 - a - b;
      const ctr = [pos[0] + ijk[0], pos[1] + ijk[1], pos[2] + ijk[2]];
      const r = Math.hypot(pos[a] - ctr[a], pos[b] - ctr[b]);
      const a0 = Math.atan2(pos[b] - ctr[b], pos[a] - ctr[a]);
      const a1 = Math.atan2(newPos[b] - ctr[b], newPos[a] - ctr[a]);
      let sweep = mode === 2 ? a0 - a1 : a1 - a0;
      while (sweep <= 1e-9) sweep += 2 * Math.PI;
      const k = Math.max(1, Math.ceil((sweep * 180 / Math.PI) / 5));
      const sgn = mode === 2 ? -1 : 1;
      let prev = pos.slice();
      for (let j = 1; j <= k; j++) {
        let p;
        if (j === k) p = newPos.slice();
        else {
          const t = a0 + sgn * sweep * j / k;
          p = prev.slice();
          p[a] = ctr[a] + r * Math.cos(t);
          p[b] = ctr[b] + r * Math.sin(t);
          p[c] = pos[c] + (newPos[c] - pos[c]) * j / k;
        }
        const ex = p[0] - prev[0], ey = p[1] - prev[1], ez = p[2] - prev[2];
        const el = Math.hypot(ex, ey, ez);
        if (el > 1e-9) push(el, ex / el, ey / el, ez / el, vmax === null ? -1 : vmax, r, li, 0, prev, hide | (j === k ? 2 : 0));
        prev = p;
      }
    } else {
      push(dl, d[0] / dl, d[1] / dl, d[2] / dl, vmax === null ? -1 : vmax, Infinity, li, rapid ? 1 : 0, pos, hide | 2);
    }
    pos = newPos;
  }
  const sub = (a) => a.subarray(0, n);
  return {
    nLines, tools, ops, events, frames,
    seg: { n, L: sub(L), DX: sub(DX), DY: sub(DY), DZ: sub(DZ), V: sub(V), R: sub(R), LN: sub(LN), RAP: sub(RAP),
      PX: sub(PX), PY: sub(PY), PZ: sub(PZ), FR: sub(FR), GEO: sub(GEO) },
  };
}

// ---------- tilted work planes, for drawing ----------

const D2R = Math.PI / 180;
const rx = (t) => [1, 0, 0, 0, Math.cos(t), -Math.sin(t), 0, Math.sin(t), Math.cos(t)];
const ry = (t) => [Math.cos(t), 0, Math.sin(t), 0, 1, 0, -Math.sin(t), 0, Math.cos(t)];
const rz = (t) => [Math.cos(t), -Math.sin(t), 0, Math.sin(t), Math.cos(t), 0, 0, 0, 1];
function mul(a, b) { // 3x3, row major
  const c = new Array(9);
  for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) c[3 * i + j] = a[3 * i] * b[j] + a[3 * i + 1] * b[3 + j] + a[3 * i + 2] * b[6 + j];
  return c;
}

/** The frame a G68.2 / G68.3 / G68 line sets: the plane's axes in part coordinates (columns of R) and its origin O.
 *  G68.2 X Y Z I J K U V W: the plane's X axis (IJK) and Y axis (UVW) as vectors (Fusion's vector output).
 *  G68.2 X Y Z A B C: the rotary angles the table sits at (Hurco; Fusion's machine-angle output). The table turns the
 *    part, so the plane is the machine frame turned back onto the part: R = Rz(C) Ry(B) Rx(A), the ISO directions
 *    (positive = the tool turning right-handed about +X / +Y / +Z relative to the part).
 *  G68.2 X Y Z I J K: Fanuc Euler angles, Z-X-Z.   G68 X Y R: a rotation about Z. */
function frameFrom(code, w, u, line) {
  const O = [(w.X || 0) * u, (w.Y || 0) * u, (w.Z || 0) * u];
  let R;
  if (code === 68) R = rz((w.R || 0) * D2R);
  else if ("U" in w || "V" in w || "W" in w) {
    const x = [w.I || 0, w.J || 0, w.K || 0], y = [w.U || 0, w.V || 0, w.W || 0];
    const nx = Math.hypot(...x) || 1, ny = Math.hypot(...y) || 1;
    const X = x.map((v) => v / nx), Y = y.map((v) => v / ny);
    const Z = [X[1] * Y[2] - X[2] * Y[1], X[2] * Y[0] - X[0] * Y[2], X[0] * Y[1] - X[1] * Y[0]];
    R = [X[0], Y[0], Z[0], X[1], Y[1], Z[1], X[2], Y[2], Z[2]];
  } else if ("A" in w || "B" in w || "C" in w) {
    R = mul(rz((w.C || 0) * D2R), mul(ry((w.B || 0) * D2R), rx((w.A || 0) * D2R)));
  } else {
    R = mul(rz((w.I || 0) * D2R), mul(rx((w.J || 0) * D2R), rz((w.K || 0) * D2R)));
  }
  return { O, R, line };
}

/**
 * The program as line segments in part coordinates, for drawing. Moves whose start isn't known (the first move, and
 * the moves after a G53 or an M140 Z home until every axis is programmed again) and G53 / G28 moves are left out.
 * Returns {n, pos: Float32Array(6n) x0 y0 z0 x1 y1 z1, rapid: Uint8Array(n), end: Uint8Array(n) (1 = the line's
 * programmed end point), line: Int32Array(n), frame: Uint16Array(n), frames: [{O, R, line}], ops, tools, nLines}.
 */
function toolpath(text, opts) {
  const P = parse(text, opts);
  const s = P.seg;
  // predicted runtime at the start of each move and its duration, for playback (with opts.params: the machine numbers)
  const p = Object.assign({}, DEFAULTS, (opts && opts.params) || {});
  const tt = plan(s, p), lineStart = lineStarts(P, tt, p);
  let n = 0;
  for (let i = 0; i < s.n; i++) if (!(s.GEO[i] & 1)) n++;
  const pos = new Float32Array(6 * n), rapid = new Uint8Array(n), end = new Uint8Array(n);
  const line = new Int32Array(n), frame = new Uint16Array(n), t0 = new Float32Array(n), dt = new Float32Array(n);
  let k = 0, inLine = 0;
  for (let i = 0; i < s.n; i++) {
    inLine = i > 0 && s.LN[i] === s.LN[i - 1] ? inLine + tt[i - 1] : 0;
    if (s.GEO[i] & 1) continue;
    t0[k] = lineStart[s.LN[i]] + inLine; dt[k] = tt[i];
    const f = P.frames[s.FR[i]], R = f.R, O = f.O;
    const a = [s.PX[i], s.PY[i], s.PZ[i]];
    const b = [a[0] + s.DX[i] * s.L[i], a[1] + s.DY[i] * s.L[i], a[2] + s.DZ[i] * s.L[i]];
    for (let e = 0; e < 2; e++) {
      const p = e ? b : a;
      pos[6 * k + 3 * e] = O[0] + R[0] * p[0] + R[1] * p[1] + R[2] * p[2];
      pos[6 * k + 3 * e + 1] = O[1] + R[3] * p[0] + R[4] * p[1] + R[5] * p[2];
      pos[6 * k + 3 * e + 2] = O[2] + R[6] * p[0] + R[7] * p[1] + R[8] * p[2];
    }
    rapid[k] = s.RAP[i]; end[k] = s.GEO[i] & 2 ? 1 : 0; line[k] = s.LN[i]; frame[k] = s.FR[i];
    k++;
  }
  const ops = P.ops.map((o, j) => Object.assign({}, o, { start: lineStart[o.line], seconds: lineStart[j + 1 < P.ops.length ? P.ops[j + 1].line : P.nLines] - lineStart[o.line] }));
  return { n, pos, rapid, end, line, frame, t0, dt, total: lineStart[P.nLines], frames: P.frames, ops, tools: P.tools, nLines: P.nLines };
}

/** Predicted runtime [s] when each line starts: segment times plus the fixed costs, from the program start. */
function lineStarts(P, t, p) {
  const { seg, nLines, events } = P;
  const cost = new Float64Array(nLines);
  for (let i = 0; i < seg.n; i++) cost[seg.LN[i]] += t[i];
  for (const e of events) cost[e.line] += e.kind === "M6" ? p.toolChangeS : p.zHomeS;
  const ls = new Float64Array(nLines + 1);
  ls[0] = p.programStartS || 0;
  for (let i = 0; i < nLines; i++) ls[i + 1] = ls[i] + cost[i];
  return ls;
}

/** Time of each segment [s]: look-ahead trapezoid planner (forward / backward pass). */
function plan(seg, p) {
  const { n, L, DX, DY, DZ, R } = seg;
  const a = p.accelInS2, dev = p.junctionDeviationIn, rapid = p.rapidIpm / 60;
  const vmax = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    const v = seg.V[i] < 0 ? rapid : seg.V[i];
    vmax[i] = Math.min(v, Math.sqrt(a * R[i]));
  }
  const vb = new Float64Array(n + 1); // boundary speeds, start and end at rest
  for (let i = 0; i < n - 1; i++) {
    const cos = Math.max(-1, Math.min(1, DX[i] * DX[i + 1] + DY[i] * DY[i + 1] + DZ[i] * DZ[i + 1]));
    const theta = Math.acos(cos);
    const lim = Math.min(vmax[i], vmax[i + 1]);
    if (theta < 1e-4) { vb[i + 1] = lim; continue; }
    const s = Math.sin(Math.min(Math.max((Math.PI - theta) / 2, 1e-6), Math.PI / 2));
    const vj = Math.sqrt(a * dev * s / Math.max(1 - s, 1e-12));
    vb[i + 1] = Math.min(vj, lim);
  }
  for (let i = 0; i < n; i++) vb[i + 1] = Math.min(vb[i + 1], Math.sqrt(vb[i] * vb[i] + 2 * a * L[i]));
  for (let i = n - 1; i >= 0; i--) vb[i] = Math.min(vb[i], Math.sqrt(vb[i + 1] * vb[i + 1] + 2 * a * L[i]));
  const t = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    const v0 = vb[i], v1 = vb[i + 1];
    const vp = Math.sqrt((2 * a * L[i] + v0 * v0 + v1 * v1) / 2);
    const vc = Math.min(vp, vmax[i]);
    const dAcc = (vc * vc - v0 * v0) / (2 * a), dDec = (vc * vc - v1 * v1) / (2 * a);
    const dCru = Math.max(L[i] - dAcc - dDec, 0);
    t[i] = (vc - v0) / a + (vc - v1) / a + dCru / Math.max(vc, 1e-9);
  }
  return t;
}

/**
 * Full analysis. Returns
 *   ops:       [{name, line, endLine, tool, toolDesc, toolChange, start, seconds, motion, fixed, feedS, rapidS}]
 *   lineStart: Float64Array(nLines + 1), predicted runtime [s] when each line starts executing
 *   total:     predicted program runtime [s]
 */
function analyze(text, params, opts) {
  const p = Object.assign({}, DEFAULTS, params || {});
  const t0 = Date.now();
  const P = parse(text, opts);
  const { seg, nLines, ops, events } = P;
  const t = plan(seg, p);

  const lineCost = new Float64Array(nLines);
  const lineFeed = new Float64Array(nLines), lineRapid = new Float64Array(nLines), lineFixed = new Float64Array(nLines);
  for (let i = 0; i < seg.n; i++) {
    const li = seg.LN[i];
    lineCost[li] += t[i];
    if (seg.RAP[i]) lineRapid[li] += t[i]; else lineFeed[li] += t[i];
  }
  for (const e of events) {
    const c = e.kind === "M6" ? p.toolChangeS : p.zHomeS;
    lineCost[e.line] += c;
    lineFixed[e.line] += c;
  }
  const lineStart = new Float64Array(nLines + 1);
  lineStart[0] = p.programStartS || 0;
  for (let i = 0; i < nLines; i++) lineStart[i + 1] = lineStart[i] + lineCost[i];

  const sumRange = (arr, a, b) => { let s = 0; for (let i = a; i < b; i++) s += arr[i]; return s; };
  ops.forEach((op, k) => {
    op.endLine = k + 1 < ops.length ? ops[k + 1].line : nLines;
    op.start = lineStart[op.line];
    op.seconds = lineStart[op.endLine] - op.start;
    op.feedS = sumRange(lineFeed, op.line, op.endLine);
    op.rapidS = sumRange(lineRapid, op.line, op.endLine);
    op.fixed = sumRange(lineFixed, op.line, op.endLine);
    op.motion = op.feedS + op.rapidS;
    op.toolDesc = op.tool && P.tools[op.tool] ? P.tools[op.tool] : "";
    op.index = k;
  });
  return {
    ops, lineStart, total: lineStart[nLines], nLines, segments: seg.n, params: p,
    toolChanges: events.filter((e) => e.kind === "M6").length,
    zHomes: events.filter((e) => e.kind === "M140").length,
    ms: Date.now() - t0,
  };
}

/** Op containing line li (the last op header at or above it), or -1 before the first op. */
function opAt(result, li) {
  const ops = result.ops;
  let lo = 0, hi = ops.length - 1, ans = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (ops[mid].line <= li) { ans = mid; lo = mid + 1; } else hi = mid - 1;
  }
  return ans;
}

function hms(s) {
  s = Math.max(0, Math.round(s));
  const h = Math.floor(s / 3600), m = Math.floor(s / 60) % 60, x = s % 60;
  return `${h}:${String(m).padStart(2, "0")}:${String(x).padStart(2, "0")}`;
}

function dur(s) {
  s = Math.max(0, Math.round(s));
  if (s < 60) return `${s} s`;
  const m = Math.floor(s / 60), x = s % 60;
  if (m < 60) return `${m}:${String(x).padStart(2, "0")}`;
  return `${Math.floor(m / 60)} h ${String(m % 60).padStart(2, "0")} m`;
}

module.exports = { DEFAULTS, parse, plan, analyze, toolpath, frameFrom, opAt, hms, dur };
