"use strict";
// Calibration: back-solve a machine's numbers from the run times its control showed.
//
// The data are readings of the control's runtime clock at known places in a program (the end of the program, the
// start of an operation, an M0 stop). Between two readings the real time is
//     motion(a, dev) + tool changes x tc + M140s x zh (+ program start, for the first one)
// where motion() is the look-ahead planner. For each acceleration a and corner tolerance dev the fixed costs enter
// linearly, so they are solved by least squares; a and dev are searched. Each fixed cost has a prior (its current
// value, give or take), so with few readings the ones the data can't see stay where they were instead of running off.
const model = require("./model.js");

/** "1:02:03", "62:03", "3723", "1h 2m 3s", "62m" -> seconds, or NaN. */
function parseTime(s) {
  s = String(s == null ? "" : s).trim().toLowerCase();
  if (!s) return NaN;
  if (/^\d+(\.\d+)?$/.test(s)) return parseFloat(s);
  if (/^\d+(:\d{1,2}){1,2}(\.\d+)?$/.test(s)) return s.split(":").reduce((acc, x) => acc * 60 + parseFloat(x), 0);
  const m = /^(?:(\d+(?:\.\d+)?)\s*h)?\s*(?:(\d+(?:\.\d+)?)\s*m(?:in)?)?\s*(?:(\d+(?:\.\d+)?)\s*s(?:ec)?)?$/.exec(s);
  if (m && (m[1] || m[2] || m[3])) return (parseFloat(m[1] || 0) * 3600) + (parseFloat(m[2] || 0) * 60) + parseFloat(m[3] || 0);
  return NaN;
}

const PRIOR_SD = { toolChangeS: 30, zHomeS: 10, programStartS: 20 }; // how far a fixed cost may move without evidence
const FIXED = ["toolChangeS", "zHomeS", "programStartS"];

function prepare(text, parseOpts) {
  const P = model.parse(text, parseOpts);
  const n = P.nLines;
  const m6 = new Int32Array(n + 1), m140 = new Int32Array(n + 1); // events before line i starts
  const per6 = new Int32Array(n), per140 = new Int32Array(n);
  for (const e of P.events) (e.kind === "M6" ? per6 : per140)[e.line]++;
  for (let i = 0; i < n; i++) { m6[i + 1] = m6[i] + per6[i]; m140[i + 1] = m140[i] + per140[i]; }
  return { P, m6, m140 };
}

function motionAt(prep, p) {
  const { P } = prep;
  const t = model.plan(P.seg, p);
  const per = new Float64Array(P.nLines);
  for (let i = 0; i < P.seg.n; i++) per[P.seg.LN[i]] += t[i];
  const at = new Float64Array(P.nLines + 1);
  for (let i = 0; i < P.nLines; i++) at[i + 1] = at[i] + per[i];
  return at;
}

function solve3(A, b) { // tiny Gaussian elimination, A is k x k
  const k = b.length, M = A.map((r, i) => [...r, b[i]]);
  for (let c = 0; c < k; c++) {
    let piv = c;
    for (let r = c + 1; r < k; r++) if (Math.abs(M[r][c]) > Math.abs(M[piv][c])) piv = r;
    [M[c], M[piv]] = [M[piv], M[c]];
    if (Math.abs(M[c][c]) < 1e-12) return null;
    for (let r = 0; r < k; r++) if (r !== c) {
      const f = M[r][c] / M[c][c];
      for (let j = c; j <= k; j++) M[r][j] -= f * M[c][j];
    }
  }
  return M.map((r, i) => r[k] / r[i]);
}

/**
 * fit(text, readings, base, opts)
 *   readings: [{line, seconds, label}]: the control's runtime when `line` starts (line = nLines: the program's end)
 *   base:     current machine numbers (model.DEFAULTS merged with settings); rapidIpm is kept, not fitted
 * Returns {params, points, before, after, notes, seen}.
 */
function fit(text, readings, base, opts) {
  opts = opts || {};
  const p0 = Object.assign({}, model.DEFAULTS, base || {});
  const prep = prepare(text, opts.parseOpts);
  const n = prep.P.nLines;
  const pts = readings.map((r) => ({ ...r, line: Math.max(0, Math.min(n, r.line)) }))
    .filter((r) => isFinite(r.seconds)).sort((a, b) => a.line - b.line);
  if (!pts.length) throw new Error("No run times to fit to.");
  for (let i = 1; i < pts.length; i++) {
    if (pts[i].seconds <= pts[i - 1].seconds) throw new Error(`"${pts[i].label}" (${model.hms(pts[i].seconds)}) is not later than "${pts[i - 1].label}" (${model.hms(pts[i - 1].seconds)}). Times should grow through the program.`);
  }
  // stretches between consecutive readings, the first one from cycle start
  const st = pts.map((b, i) => {
    const a = i ? pts[i - 1] : { line: 0, seconds: 0 };
    return { a, b, real: b.seconds - a.seconds, dm6: prep.m6[b.line] - prep.m6[a.line], dm140: prep.m140[b.line] - prep.m140[a.line], first: i === 0 };
  });
  const cols = { toolChangeS: (s) => s.dm6, zHomeS: (s) => s.dm140, programStartS: (s) => (s.first ? 1 : 0) };
  const seen = {};
  for (const k of FIXED) seen[k] = st.some((s) => cols[k](s) !== 0);
  const w = st.map((s) => 1 / Math.pow(0.4 + 0.003 * s.real, 2)); // the clock reads whole seconds, plus a little model error

  // fixed costs for a given motion, MAP with the priors; returns {x, cost}
  function fixedFor(motion) {
    const r = st.map((s) => s.real - (motion[s.b.line] - motion[s.a.line]));
    let ks = FIXED.filter((k) => seen[k]);
    const x = {};
    for (const k of FIXED) x[k] = p0[k] || 0;
    // non-negative: a cost the solve wants below zero is pinned at zero and the rest solved again
    for (let pass = 0; pass < FIXED.length && ks.length; pass++) {
      const A = ks.map(() => ks.map(() => 0)), b = ks.map(() => 0);
      st.forEach((s, i) => {
        const row = ks.map((k) => cols[k](s));
        const ri = r[i] - FIXED.filter((k) => !ks.includes(k) && seen[k]).reduce((acc, k) => acc + cols[k](s) * x[k], 0);
        for (let u = 0; u < ks.length; u++) {
          b[u] += w[i] * row[u] * ri;
          for (let v = 0; v < ks.length; v++) A[u][v] += w[i] * row[u] * row[v];
        }
      });
      ks.forEach((k, u) => { const l = 1 / (PRIOR_SD[k] ** 2); A[u][u] += l; b[u] += l * (p0[k] || 0); });
      const sol = solve3(A, b);
      if (!sol) break;
      ks.forEach((k, u) => { x[k] = sol[u]; });
      const neg = ks.filter((k) => x[k] < 0);
      if (!neg.length) break;
      for (const k of neg) x[k] = 0;
      ks = ks.filter((k) => !neg.includes(k));
    }
    let cost = 0;
    st.forEach((s, i) => {
      const pred = cols.toolChangeS(s) * x.toolChangeS + cols.zHomeS(s) * x.zHomeS + cols.programStartS(s) * x.programStartS;
      cost += w[i] * (r[i] - pred) ** 2;
    });
    for (const k of FIXED) if (seen[k]) cost += ((x[k] - (p0[k] || 0)) / PRIOR_SD[k]) ** 2;
    return { x, cost };
  }
  const devPrior = (dev) => (Math.log(dev / 0.002) / Math.log(4)) ** 2; // corner tolerance: weak pull toward 0.002 in
  const cache = new Map();
  function evalAt(a, dev) {
    const key = a.toFixed(4) + "|" + dev;
    if (cache.has(key)) return cache.get(key);
    const motion = motionAt(prep, Object.assign({}, p0, { accelInS2: a, junctionDeviationIn: dev }));
    const f = fixedFor(motion);
    const out = { a, dev, x: f.x, cost: f.cost + devPrior(dev), motion };
    cache.set(key, out);
    if (opts.onProgress) opts.onProgress(cache.size);
    return out;
  }
  // 1. acceleration on a log grid at the current corner tolerance
  const grid = [];
  for (let a = 3; a <= 400; a *= 1.25) grid.push(a);
  let best = null;
  for (const a of grid) { const e = evalAt(a, p0.junctionDeviationIn); if (!best || e.cost < best.cost) best = e; }
  // 2. corner tolerance around it
  for (const dev of [0.0005, 0.001, 0.002, 0.004, 0.008]) for (const f of [0.8, 1, 1.25]) {
    const e = evalAt(best.a * f, dev); if (e.cost < best.cost) best = e;
  }
  // 3. refine the acceleration (golden section in log a)
  let lo = Math.log(best.a / 1.3), hi = Math.log(best.a * 1.3);
  const g = (Math.sqrt(5) - 1) / 2;
  for (let it = 0; it < 14; it++) {
    const m1 = hi - g * (hi - lo), m2 = lo + g * (hi - lo);
    const e1 = evalAt(Math.exp(m1), best.dev), e2 = evalAt(Math.exp(m2), best.dev);
    if (e1.cost < e2.cost) hi = m2; else lo = m1;
    for (const e of [e1, e2]) if (e.cost < best.cost) best = e;
  }
  // how well the corner tolerance is pinned: does another dev do almost as well?
  let devAlt = Infinity;
  for (const dev of [0.0005, 0.001, 0.002, 0.004, 0.008]) if (dev !== best.dev) {
    const e = evalAt(best.a, dev); devAlt = Math.min(devAlt, e.cost - devPrior(dev));
  }
  const fitted = Object.assign({}, p0, { accelInS2: round(best.a, 1), junctionDeviationIn: best.dev },
    Object.fromEntries(FIXED.map((k) => [k, round(best.x[k], 1)])));

  const before = predictAt(text, pts, p0, opts.parseOpts), after = predictAt(text, pts, fitted, opts.parseOpts);
  const points = pts.map((p, i) => ({ label: p.label, line: p.line, real: p.seconds, before: before[i], after: after[i] }));
  const rel = (key) => Math.sqrt(points.reduce((s, p) => s + ((p[key] - p.real) / p.real) ** 2, 0) / points.length);
  const notes = [];
  if (pts.length === 1) notes.push("With one time, the total comes out right, but it can't tell acceleration and tool change time apart, so the split between them is a best guess. Add the clock at the start of an operation or two to separate them.");
  if (!seen.toolChangeS) notes.push("No tool change falls between your times, so the tool change time was not changed.");
  if (seen.toolChangeS && st.filter((s) => s.dm6).length < 2 && pts.length < 3) notes.push("Only one stretch crosses tool changes, so the tool change time is a rough split; a reading just before and just after a tool change pins it down.");
  if (devAlt - (best.cost - devPrior(best.dev)) < 1) notes.push("Your times don't tell corner tolerances apart, so it stays near 0.002 in. That's normal: the acceleration absorbs it.");
  return {
    params: fitted, base: p0, points, rmsBefore: rel("before"), rmsAfter: rel("after"), notes, seen,
    evaluations: cache.size,
  };
}

function predictAt(text, pts, p, parseOpts) {
  const r = model.analyze(text, p, parseOpts);
  return pts.map((x) => r.lineStart[x.line]);
}

function round(v, d) { const f = 10 ** d; return Math.round(v * f) / f; }

/**
 * A short air-cut test program: five timed sections (long feeds, short moves, corners, arcs, rapids) and optional tool
 * changes, each followed by an M0 stop where the user reads the runtime. Every move happens with Z at machine home
 * (G53 Z0) so nothing comes near the table. Returns {text, stops: [{label, line}]}.
 */
function makeTestProgram(o) {
  o = Object.assign({ units: "in", wcs: "G54", box: null, feed: null, tools: null }, o || {});
  const mm = o.units === "mm";
  const box = +o.box || (mm ? 100 : 4), feed = +o.feed || (mm ? 1000 : 40);
  const d = mm ? 3 : 4;
  const f = (v) => { const s = v.toFixed(d).replace(/0+$/, ""); return s.endsWith(".") ? s : s; };
  const L = [];
  let N = 0;
  const B = (s) => L.push(`N${++N} ${s}`);
  const stops = [];
  const stop = (label) => { stops.push({ label, line: L.length }); B(`M0 (STOP ${stops.length} - READ THE RUN TIME)`); };
  const h = box / 2;
  L.push("%", "O9001 (SOFTJAW TIMING TEST)");
  L.push("( SoftJaw G Code Editor timing test. AIR CUT: Z stays at machine home, no spindle, no coolant.)",
    "( Check it in your simulator first. Clear the table travel, or set a small box.)",
    "( At every M0 stop, write down the run time shown on the control, then press Cycle Start.)",
    "( Run it at 100 percent feed and rapid override.)");
  B("G90 G17 G40 G80"); B(mm ? "G21" : "G20"); B("G53 G0 Z0."); B(o.wcs); B("G0 X0. Y0.");
  L.push("(1 Long feeds)");
  for (let i = 0; i < 8; i++) B(`G1 X${f(i % 2 ? -h : h)} Y0. F${f(feed)}`);
  B("G0 X0. Y0."); stop("Long feeds");
  L.push("(2 Short moves)");   // full reversals: pure acceleration, corners play no part
  // 0.03 in hops never reach the feed, so their time is set by the acceleration alone
  for (let i = 0; i < 1000; i++) B(`G1 X${f(i % 2 ? 0 : box / 133)} Y0. F${f(feed * 5)}`);
  B("G0 X0. Y0."); stop("Short moves");
  L.push("(3 Corners)");   // a 90 degree zigzag: speed through corners
  const step = box / 100;
  for (let i = 0; i <= 200; i++) B(`G1 X${f(-h + step * (i % 100) + (i >= 100 ? step / 2 : 0))} Y${f(i % 2 ? step / 2 : -step / 2)} F${f(feed * 3)}`);
  B("G0 X0. Y0."); stop("Corners");
  L.push("(4 Arcs)");
  const r = box / 8;
  B(`G1 X${f(r)} Y0. F${f(feed * 2)}`);
  for (let i = 0; i < 12; i++) B(`G2 X${f(r)} Y0. I${f(-r)} J0.`);
  B("G0 X0. Y0."); stop("Arcs");
  L.push("(5 Rapids)");
  for (let i = 0; i < 8; i++) B(`G0 X${f(i % 2 ? -h : h)} Y${f(i % 4 < 2 ? -h / 2 : h / 2)}`);
  B("G0 X0. Y0."); stop("Rapids");
  if (o.tools && o.tools.length === 2) {
    L.push("(6 Tool changes)");
    const [t1, t2] = o.tools;
    B(`T${t2} M6`); B(`T${t1} M6`); B(`T${t2} M6`); B(`T${t1} M6`);
    stop("4 tool changes");
  }
  B("G53 G0 Z0."); B("M30"); L.push("%");
  return { text: L.join("\r\n") + "\r\n", stops };
}

module.exports = { parseTime, fit, makeTestProgram, predictAt };
