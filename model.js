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
  function push(len, dx, dy, dz, vmax, r, line, rapid) {
    if (n === cap) {
      cap *= 2;
      const grow = (a, T) => { const b = new T(cap); b.set(a); return b; };
      L = grow(L, Float64Array); DX = grow(DX, Float64Array); DY = grow(DY, Float64Array); DZ = grow(DZ, Float64Array);
      V = grow(V, Float64Array); R = grow(R, Float64Array); LN = grow(LN, Int32Array); RAP = grow(RAP, Uint8Array);
    }
    L[n] = len; DX[n] = dx; DY[n] = dy; DZ[n] = dz; V[n] = vmax; R[n] = r; LN[n] = line; RAP[n] = rapid; n++;
  }

  const tools = {};               // T number -> description from the header tool list
  const ops = [];
  const events = [];              // {line, kind: "M6" | "M140", tool}
  let pos = [0, 0, 0];
  let mode = 0, plane = 17, feed = null, inc = false, u = 1; // u: program units -> inches
  let curTool = null, op = null;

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
    WORD.lastIndex = 0;
    let m;
    while ((m = WORD.exec(code))) {
      any = true;
      const k = m[1], x = parseFloat(m[2]);
      if (k === "G") {
        if (x === 0 || x === 1 || x === 2 || x === 3) mode = x;
        else if (x === 20) u = 1;
        else if (x === 21) u = 1 / 25.4;
        else if (x === 17 || x === 18 || x === 19) plane = x;
        else if (x === 91) inc = true;
        else if (x === 90) inc = false;
      } else if (k === "M") {
        if (x === 6) m6 = true;
        else if (x === 140) events.push({ line: li, kind: "M140" });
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
    if (m6) {
      curTool = tWord || curTool;
      events.push({ line: li, kind: "M6", tool: curTool });
      if (op && !op.toolChange) { op.tool = curTool; op.toolChange = true; }
    }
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
        if (el > 1e-9) push(el, ex / el, ey / el, ez / el, vmax === null ? -1 : vmax, r, li, 0);
        prev = p;
      }
    } else {
      push(dl, d[0] / dl, d[1] / dl, d[2] / dl, vmax === null ? -1 : vmax, Infinity, li, rapid ? 1 : 0);
    }
    pos = newPos;
  }
  const sub = (a) => a.subarray(0, n);
  return {
    nLines, tools, ops, events,
    seg: { n, L: sub(L), DX: sub(DX), DY: sub(DY), DZ: sub(DZ), V: sub(V), R: sub(R), LN: sub(LN), RAP: sub(RAP) },
  };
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

module.exports = { DEFAULTS, parse, plan, analyze, opAt, hms, dur };
