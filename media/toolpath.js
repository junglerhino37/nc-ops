// NC Ops toolpath viewer: runs inside the webview. Draws the program's moves with WebGL (no libraries), orbits, pans
// and zooms, hides cutting / rapids / points, follows the editor's line, and sends a click back as a line to go to.
(function () {
  "use strict";
  const vscode = acquireVsCodeApi();
  const $ = (id) => document.getElementById(id);
  const canvas = $("gl"), tip = $("tip"), info = $("info"), empty = $("empty");
  const gl = canvas.getContext("webgl", { antialias: true, alpha: false, preserveDrawingBuffer: true });
  const PANEL = document.body.dataset.panel === "1";

  // ---------- settings the viewer remembers ----------
  const saved = vscode.getState() || {};
  const ui = Object.assign({ feed: true, rapid: true, points: false, others: "dim", upTo: false, color: "op", legend: true, speed: 4, follow: true, marks: true }, saved.ui || {});
  if (!(ui.speed >= 0 && ui.speed <= 9)) ui.speed = 4;
  function save() { vscode.setState({ ui, cam: prog ? { file: prog.file, cam } : null }); }

  // ---------- program data ----------
  let prog = null;      // {key, n, pos (centered), rapid, line, frame, frames, ops, opSeg, ptBefore, ...}
  let cur = { line: -1, op: -1, seg0: 0, seg1: 0 };
  let cam = { yaw: -Math.PI / 4, pitch: 0.6155, tx: 0, ty: 0, tz: 0, scale: 1 };

  // ---------- GL setup ----------
  if (!gl) { empty.textContent = "This view needs WebGL, which isn't available here."; return; }
  const VS = `attribute vec3 aPos; attribute vec4 aCol; attribute float aKind;
    uniform mat4 uM; uniform float uFeed, uRapid, uAlpha, uSize;
    varying vec4 vCol;
    void main() {
      gl_Position = uM * vec4(aPos, 1.0);
      gl_PointSize = uSize;
      float show = aKind > 1.5 ? 1.0 : (aKind > 0.5 ? uRapid : uFeed);
      vCol = vec4(aCol.rgb, aCol.a * uAlpha * show);
    }`;
  const FS = `precision mediump float; varying vec4 vCol; uniform float uRound;
    void main() {
      if (vCol.a < 0.01) discard;
      if (uRound > 0.5) { vec2 d = gl_PointCoord - vec2(0.5); if (dot(d, d) > 0.25) discard; }
      gl_FragColor = vCol;
    }`;
  function shader(type, src) {
    const s = gl.createShader(type); gl.shaderSource(s, src); gl.compileShader(s);
    if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s));
    return s;
  }
  const prg = gl.createProgram();
  gl.attachShader(prg, shader(gl.VERTEX_SHADER, VS)); gl.attachShader(prg, shader(gl.FRAGMENT_SHADER, FS));
  gl.linkProgram(prg); gl.useProgram(prg);
  const A = { pos: gl.getAttribLocation(prg, "aPos"), col: gl.getAttribLocation(prg, "aCol"), kind: gl.getAttribLocation(prg, "aKind") };
  const U = {};
  for (const k of ["uM", "uFeed", "uRapid", "uAlpha", "uSize", "uRound"]) U[k] = gl.getUniformLocation(prg, k);

  function mesh() { return { pos: gl.createBuffer(), col: gl.createBuffer(), kind: gl.createBuffer(), count: 0 }; }
  function fill(m, pos, col, kind) {
    gl.bindBuffer(gl.ARRAY_BUFFER, m.pos); gl.bufferData(gl.ARRAY_BUFFER, pos, gl.STATIC_DRAW);
    gl.bindBuffer(gl.ARRAY_BUFFER, m.col); gl.bufferData(gl.ARRAY_BUFFER, col, gl.STATIC_DRAW);
    gl.bindBuffer(gl.ARRAY_BUFFER, m.kind); gl.bufferData(gl.ARRAY_BUFFER, kind, gl.STATIC_DRAW);
    m.count = pos.length / 3;
  }
  function bind(m) {
    gl.bindBuffer(gl.ARRAY_BUFFER, m.pos); gl.enableVertexAttribArray(A.pos); gl.vertexAttribPointer(A.pos, 3, gl.FLOAT, false, 0, 0);
    gl.bindBuffer(gl.ARRAY_BUFFER, m.col); gl.enableVertexAttribArray(A.col); gl.vertexAttribPointer(A.col, 4, gl.UNSIGNED_BYTE, true, 0, 0);
    gl.bindBuffer(gl.ARRAY_BUFFER, m.kind); gl.enableVertexAttribArray(A.kind); gl.vertexAttribPointer(A.kind, 1, gl.UNSIGNED_BYTE, false, 0, 0);
  }
  const lines = mesh(), points = mesh(), overlay = mesh(), axes = mesh(), marks = mesh(), markRims = mesh();

  // ---------- colors ----------
  const dark = () => !document.body.classList.contains("vscode-light");
  const PALETTE = ["#4c9cf0", "#3fb68b", "#e5a13a", "#b77ff0", "#e8678f", "#36b9c9", "#9fbf3b", "#f07d4c", "#7f8cf0", "#d6c13a"];
  const hex = (h) => [parseInt(h.slice(1, 3), 16), parseInt(h.slice(3, 5), 16), parseInt(h.slice(5, 7), 16)];
  const RAPID = hex("#e5484d"), FEED = hex("#4c9cf0");
  function cssColor(name, fallback) {
    const v = getComputedStyle(document.body).getPropertyValue(name).trim();
    return v || fallback;
  }
  function parseCss(c) {
    const m = /rgba?\(([^)]+)\)/.exec(c);
    if (m) return m[1].split(",").slice(0, 3).map((x) => +x / 255);
    if (/^#[0-9a-f]{6}/i.test(c)) return hex(c).map((x) => x / 255);
    if (/^#[0-9a-f]{3}$/i.test(c)) return [1, 2, 3].map((i) => parseInt(c[i] + c[i], 16) / 255);
    return dark() ? [0.12, 0.12, 0.12] : [1, 1, 1];
  }

  function colorOf(i) {
    if (prog.rapid[i]) return RAPID;
    if (ui.color === "move") return FEED;
    const o = prog.opOf[i];
    if (ui.color === "tool") {
      const t = o >= 0 ? prog.toolIndex[o] : -1;
      return hex(PALETTE[(t < 0 ? 0 : t) % PALETTE.length]);
    }
    return hex(PALETTE[(o < 0 ? 0 : o) % PALETTE.length]);
  }

  function buildColors() {
    const n = prog.n;
    const col = new Uint8Array(8 * n), kind = new Uint8Array(2 * n);
    for (let i = 0; i < n; i++) {
      const c = colorOf(i), a = prog.rapid[i] ? 150 : 255;
      for (let e = 0; e < 2; e++) { col.set(c, 8 * i + 4 * e); col[8 * i + 4 * e + 3] = a; kind[2 * i + e] = prog.rapid[i]; }
    }
    fill(lines, prog.pos, col, kind);
    // tool points: the programmed end of each line
    const np = prog.ptBefore[n];
    const ppos = new Float32Array(3 * np), pcol = new Uint8Array(4 * np), pkind = new Uint8Array(np);
    const pc = dark() ? [235, 235, 235] : [40, 40, 40];
    for (let i = 0, k = 0; i < n; i++) {
      if (!prog.end[i]) continue;
      ppos.set(prog.pos.subarray(6 * i + 3, 6 * i + 6), 3 * k);
      pcol.set(pc, 4 * k); pcol[4 * k + 3] = 200; pkind[k] = prog.rapid[i];
      k++;
    }
    fill(points, ppos, pcol, pkind);
  }

  function buildAxes() {
    const L = Math.max(0.25, prog.size * 0.12), c = prog.center;
    const pos = new Float32Array([-c[0], -c[1], -c[2], L - c[0], -c[1], -c[2], -c[0], -c[1], -c[2], -c[0], L - c[1], -c[2],
      -c[0], -c[1], -c[2], -c[0], -c[1], L - c[2]]);
    const col = new Uint8Array([230, 72, 77, 255, 230, 72, 77, 255, 63, 182, 107, 255, 63, 182, 107, 255, 76, 140, 240, 255, 76, 140, 240, 255]);
    fill(axes, pos, col, new Uint8Array(6).fill(2));
  }

  function buildOverlay() {
    if (play.active) { buildPlayOverlay(); return; }
    // the moves of the editor's line, bright, and the tool: a dot at its tip and its axis
    if (!prog || cur.seg1 <= cur.seg0) { overlay.count = 0; return; }
    const k = cur.seg1 - cur.seg0;
    const pos = new Float32Array(6 * k + 6), col = new Uint8Array(8 * k + 8), kind = new Uint8Array(2 * k + 2).fill(2);
    pos.set(prog.pos.subarray(6 * cur.seg0, 6 * cur.seg1));
    const hi = dark() ? [255, 230, 90, 255] : [200, 120, 0, 255];
    for (let i = 0; i < 2 * k; i++) col.set(hi, 4 * i);
    const t = prog.pos.subarray(6 * cur.seg1 - 3, 6 * cur.seg1);
    const f = prog.frames[prog.frame[cur.seg1 - 1]];
    const ax = f ? [f.R[2], f.R[5], f.R[8]] : [0, 0, 1];
    const L = cam.scale * 0.18;
    pos.set([t[0], t[1], t[2], t[0] + ax[0] * L, t[1] + ax[1] * L, t[2] + ax[2] * L], 6 * k);
    col.set([255, 255, 255, 230, 255, 255, 255, 230], 8 * k);
    fill(overlay, pos, col, kind);
    overlay.tip = t;
  }

  // ---------- NC Check's findings ----------
  const CHECK = {
    "holder-in-stock": { rgb: [255, 59, 59], name: "Holder hits stock" },
    "body-in-stock": { rgb: [255, 59, 59], name: "Neck or shank hits stock" },
    "gouge": { rgb: [217, 70, 239], name: "Gouges the part" },
    "rapid-in-material": { rgb: [255, 140, 26], name: "Rapid through material" },
    "vise-contact": { rgb: [255, 209, 26], name: "Touches the vise" },
  };
  const checkOf = (type) => CHECK[type] || { rgb: [255, 59, 59], name: type };
  let check = { marks: [], byLine: new Map(), stale: false, total: 0, checked: false };
  function setCheck(m) {
    check = { marks: m.marks || [], byLine: new Map((m.marks || []).map((k) => [k.line, k])), stale: !!m.stale, total: m.total || 0, checked: !!m.checked };
    $("marksLbl").style.display = check.marks.length ? "" : "none";
    buildMarks(); buildLegend(); infoLine(); changed();
  }
  function buildMarks() {
    marks.count = markRims.count = 0;
    if (!prog || !check.marks.length) return;
    const n = check.marks.length, pos = new Float32Array(3 * n), col = new Uint8Array(4 * n), rim = new Uint8Array(4 * n);
    let k = 0;
    for (const mk of check.marks) {
      // the last move of the flagged line, or the move before it when the line itself doesn't move
      let s = firstSegAfter(mk.line) - 1;
      if (s < 0) continue;
      pos.set(prog.pos.subarray(6 * s + 3, 6 * s + 6), 3 * k);
      // the worst kind first: a crash over a gouge over a rapid over the vise
      const order = ["holder-in-stock", "body-in-stock", "gouge", "rapid-in-material", "vise-contact"];
      const ty = order.find((o) => mk.types.includes(o)) || mk.types[0];
      col.set([...checkOf(ty).rgb, 255], 4 * k);
      rim.set(dark() ? [20, 20, 20, 255] : [255, 255, 255, 255], 4 * k);
      k++;
    }
    fill(marks, pos.subarray(0, 3 * k), col.subarray(0, 4 * k), new Uint8Array(k).fill(2));
    fill(markRims, pos.subarray(0, 3 * k), rim.subarray(0, 4 * k), new Uint8Array(k).fill(2));
  }
  function infoLine() {
    if (!prog) return;
    const tilted = prog.frames.length > 1;
    info.textContent = `${prog.n.toLocaleString()} moves · ${prog.ops.length} ops` + (tilted ? " · 3+2 planes turned onto the part" : "") +
      (check.checked ? " · NC Check: " + (check.total ? check.total + " problem" + (check.total === 1 ? "" : "s") : "clean") + (check.stale ? " (older than the file)" : "") : "");
  }

  // ---------- camera ----------
  function basis() {
    const cy = Math.cos(cam.yaw), sy = Math.sin(cam.yaw), cp = Math.cos(cam.pitch), sp = Math.sin(cam.pitch);
    const f = [cp * cy, cp * sy, sp];   // toward the eye
    const r = [-sy, cy, 0];
    const u = [f[1] * r[2] - f[2] * r[1], f[2] * r[0] - f[0] * r[2], f[0] * r[1] - f[1] * r[0]];
    return { f, r, u };
  }
  function matrix() {
    const { f, r, u } = basis();
    const W = canvas.width, H = canvas.height, asp = W / Math.max(1, H);
    const sx = 1 / (cam.scale * asp), sy = 1 / cam.scale, sz = -1 / Math.max(prog ? prog.size * 2 : 10, 1e-3);
    const t = [cam.tx, cam.ty, cam.tz];
    const d = (v) => -(v[0] * t[0] + v[1] * t[1] + v[2] * t[2]);
    // column-major 4x4: clip = S * [r u f] * (p - t)
    return new Float32Array([
      sx * r[0], sy * u[0], sz * f[0], 0,
      sx * r[1], sy * u[1], sz * f[1], 0,
      sx * r[2], sy * u[2], sz * f[2], 0,
      sx * d(r), sy * d(u), sz * d(f), 1,
    ]);
  }
  let needFit = false;
  function fit(all) {
    if (!prog) return;
    resize();
    if (canvas.clientWidth < 8 || canvas.clientHeight < 8) { needFit = true; return; } // not laid out yet: fit when it is
    needFit = false;
    const { f, r, u } = basis();
    const [s0, s1] = all || ui.others !== "hide" || cur.op < 0 ? [0, prog.n] : [prog.opSeg[cur.op], prog.opSeg[cur.op + 1]];
    let mn = [Infinity, Infinity, Infinity], mx = [-Infinity, -Infinity, -Infinity];
    for (let i = 6 * s0; i < 6 * s1; i += 3) for (let a = 0; a < 3; a++) {
      const v = prog.pos[i + a]; if (v < mn[a]) mn[a] = v; if (v > mx[a]) mx[a] = v;
    }
    if (!isFinite(mn[0])) return;
    cam.tx = (mn[0] + mx[0]) / 2; cam.ty = (mn[1] + mx[1]) / 2; cam.tz = (mn[2] + mx[2]) / 2;
    let ex = 0, ey = 0;
    for (const x of [mn[0], mx[0]]) for (const y of [mn[1], mx[1]]) for (const z of [mn[2], mx[2]]) {
      const p = [x - cam.tx, y - cam.ty, z - cam.tz];
      ex = Math.max(ex, Math.abs(p[0] * r[0] + p[1] * r[1] + p[2] * r[2]));
      ey = Math.max(ey, Math.abs(p[0] * u[0] + p[1] * u[1] + p[2] * u[2]));
    }
    const asp = canvas.width / Math.max(1, canvas.height);
    cam.scale = Math.max(ey, ex / asp, 0.05) * 1.12;
    void f;
    changed();
  }
  const VIEWS = { iso: [-Math.PI / 4, 0.6155], top: [-Math.PI / 2, Math.PI / 2], front: [-Math.PI / 2, 0], right: [0, 0] };
  function view(name) { [cam.yaw, cam.pitch] = VIEWS[name]; fit(); }

  // ---------- drawing ----------
  let frameReq = 0, projDirty = true;
  function changed() { projDirty = true; if (!frameReq) frameReq = requestAnimationFrame(draw); save(); }
  function resize() {
    const dpr = window.devicePixelRatio || 1;
    const w = Math.max(1, Math.round(canvas.clientWidth * dpr)), h = Math.max(1, Math.round(canvas.clientHeight * dpr));
    if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h; changed(); }
  }
  function range(m, first, count, alpha, size) {
    if (count <= 0) return;
    gl.uniform1f(U.uAlpha, alpha); gl.uniform1f(U.uSize, size || 1);
    gl.drawArrays(m === points ? gl.POINTS : gl.LINES, first, count);
  }
  function draw() {
    frameReq = 0;
    resize();
    const bg = parseCss(cssColor("--vscode-editor-background", dark() ? "#1e1e1e" : "#ffffff"));
    gl.viewport(0, 0, canvas.width, canvas.height);
    gl.clearColor(bg[0], bg[1], bg[2], 1);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    if (!prog) return;
    gl.enable(gl.BLEND); gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
    gl.enable(gl.DEPTH_TEST); gl.depthFunc(gl.LEQUAL);
    gl.uniformMatrix4fv(U.uM, false, matrix());
    gl.uniform1f(U.uFeed, ui.feed ? 1 : 0); gl.uniform1f(U.uRapid, ui.rapid ? 1 : 0); gl.uniform1f(U.uRound, 0);

    const R = ranges(), dpr = window.devicePixelRatio || 1;
    const segs = (m, toIdx, size) => {
      const mul = m === lines ? 2 : 1;
      gl.depthMask(false);
      for (const [a, b] of R.dim) range(m, mul * toIdx(a), mul * (toIdx(b) - toIdx(a)), 0.16, size);
      gl.depthMask(true);
      range(m, mul * toIdx(R.full[0]), mul * (toIdx(R.full[1]) - toIdx(R.full[0])), 1, size);
    };
    bind(lines); segs(lines, (i) => i, 1);
    if (ui.points) { bind(points); gl.uniform1f(U.uRound, 1); segs(points, (i) => prog.ptBefore[i], 3.5 * dpr); gl.uniform1f(U.uRound, 0); }
    gl.disable(gl.DEPTH_TEST);
    bind(axes); gl.uniform1f(U.uFeed, 1); gl.uniform1f(U.uRapid, 1); range(axes, 0, axes.count, 0.9);
    buildOverlay();                 // the tool axis is sized to the view
    if (overlay.count) {
      bind(overlay); range(overlay, 0, overlay.count, 1);
      gl.uniform1f(U.uRound, 1); gl.uniform1f(U.uSize, 9 * dpr);
      gl.drawArrays(gl.POINTS, overlay.count - 2, 1);
      gl.uniform1f(U.uRound, 0);
    }
    // NC Check's marks last: a problem stays visible even under the tool
    if (ui.marks && marks.count) {
      gl.uniform1f(U.uRound, 1); gl.uniform1f(U.uAlpha, 1);
      bind(markRims); gl.uniform1f(U.uSize, 13 * dpr); gl.drawArrays(gl.POINTS, 0, markRims.count);
      bind(marks); gl.uniform1f(U.uSize, 9 * dpr); gl.drawArrays(gl.POINTS, 0, marks.count);
      gl.uniform1f(U.uRound, 0);
    }
  }
  // what's drawn: `full` at full strength, `dim` faint. Others = show: everything; dim / hide: the editor's op full and
  // the rest faint or gone. "Up to here" stops at the editor's line and leaves out what comes after it.
  // While playing, the playhead stands in for the editor's line, with "up to here" on: what's been cut so far.
  function ranges() {
    const n = prog.n, op = play.active ? (play.seg < n ? prog.opOf[play.seg] : prog.ops.length - 1) : cur.op;
    const inOp = ui.others !== "show" && op >= 0;
    const a = inOp ? prog.opSeg[op] : 0, opEnd = inOp ? prog.opSeg[op + 1] : n;
    let b = opEnd;
    const upTo = ui.upTo || play.active;
    if (play.active) b = Math.min(opEnd, Math.max(a, play.seg));
    else if (ui.upTo && cur.line >= 0) b = Math.min(opEnd, Math.max(a, cur.seg1 > cur.seg0 ? cur.seg1 : firstSegAfter(cur.line)));
    const dim = [];
    if (ui.others === "dim" && inOp) { dim.push([0, a]); if (!upTo) dim.push([opEnd, n]); }
    return { full: [a, b], dim };
  }
  function firstSegAfter(line) { // first segment whose line is > line
    let lo = 0, hi = prog.n;
    while (lo < hi) { const m = (lo + hi) >> 1; if (prog.line[m] <= line) lo = m + 1; else hi = m; }
    return lo;
  }

  // ---------- playback: the tool moves along the path at the predicted speed, times the speed slider ----------
  const play = { active: false, on: false, clock: 0, seg: 0, last: 0, req: 0, revealLine: -1, revealAt: 0 };
  const hms = (s) => { s = Math.max(0, Math.round(s)); return Math.floor(s / 3600) + ":" + String(Math.floor(s / 60) % 60).padStart(2, "0") + ":" + String(s % 60).padStart(2, "0"); };
  const dur = (s) => { s = Math.max(0, Math.round(s)); return s < 60 ? s + " s" : s < 3600 ? Math.floor(s / 60) + ":" + String(s % 60).padStart(2, "0") : Math.floor(s / 3600) + " h " + String(Math.floor(s / 60) % 60).padStart(2, "0") + " m"; };
  const SPEEDS = [1, 2, 5, 10, 20, 50, 100, 200, 500, 1000]; // 1x: real time, as the model predicts it
  const speedOf = (v) => SPEEDS[Math.max(0, Math.min(SPEEDS.length - 1, v | 0))];
  function playStart() {
    if (!prog || !prog.n || !prog.t0) return;
    if (!play.active || play.seg >= prog.n) {
      // from the line typed in, else the editor's line, else the top
      const typed = parseInt($("from").value, 10);
      const line = typed > 0 ? typed - 1 : Math.max(0, cur.line);
      const s = Math.min(prog.n - 1, firstSegAfter(line - 1));
      play.seg = s; play.clock = prog.t0[s];
    }
    play.active = true; play.on = true; play.last = performance.now();
    if (!play.req) play.req = requestAnimationFrame(tick);
    syncPlay(); changed();
  }
  function playPause() { play.on = false; syncPlay(); }
  function playStop() { play.on = false; play.active = false; syncPlay(); buildOverlay(); setCursor(cur.line); }
  function tick(now) {
    play.req = 0;
    if (!play.on || !prog) return;
    const dt = Math.min(0.25, (now - play.last) / 1000);
    play.last = now;
    advance(dt * speedOf(ui.speed));
    if (play.on) play.req = requestAnimationFrame(tick);
  }
  function advance(seconds) {
    play.clock += seconds;
    const n = prog.n;
    while (play.seg < n && prog.t0[play.seg] + prog.dt[play.seg] <= play.clock) play.seg++;
    if (play.seg >= n) { play.seg = n; play.clock = prog.total; play.on = false; }
    const line = prog.line[Math.min(play.seg, n - 1)];
    if (ui.follow && line !== play.revealLine && performance.now() - play.revealAt > 150) {
      play.revealLine = line; play.revealAt = performance.now();
      vscode.postMessage({ type: "reveal", line });
    }
    syncPlay(); changed();
  }
  // where the tool is: part way along the current move
  function playTip() {
    const n = prog.n, s = Math.min(play.seg, n - 1);
    const f = play.seg >= n ? 1 : Math.max(0, Math.min(1, (play.clock - prog.t0[s]) / Math.max(prog.dt[s], 1e-9)));
    const P = prog.pos, i = 6 * s;
    return { s, f, p: [P[i] + (P[i + 3] - P[i]) * f, P[i + 1] + (P[i + 4] - P[i + 1]) * f, P[i + 2] + (P[i + 5] - P[i + 2]) * f] };
  }
  function buildPlayOverlay() {
    const { s, f, p } = playTip(), P = prog.pos;
    const a = [P[6 * s], P[6 * s + 1], P[6 * s + 2]];
    const fr = prog.frames[prog.frame[s]], ax = fr ? [fr.R[2], fr.R[5], fr.R[8]] : [0, 0, 1], L = cam.scale * 0.18;
    const hi = dark() ? [255, 230, 90, 255] : [200, 120, 0, 255];
    // the part of the current move already done, then the tool's axis; the tip is drawn as a dot
    const pos = new Float32Array([...a, ...p, ...p, p[0] + ax[0] * L, p[1] + ax[1] * L, p[2] + ax[2] * L]);
    const col = new Uint8Array([...hi, ...hi, 255, 255, 255, 230, 255, 255, 255, 230]);
    fill(overlay, pos, col, new Uint8Array(4).fill(2));
    void f;
  }
  function syncPlay() {
    const pb = $("play");
    pb.textContent = play.on ? "❚❚ Pause" : play.active && play.seg < (prog ? prog.n : 0) ? "▶ Resume" : "▶ Play";
    $("stop").disabled = !play.active;
    $("speedLbl").textContent = speedOf(ui.speed) + "×";
    if (play.active && prog) {
      const s = Math.min(play.seg, prog.n - 1), o = prog.opOf[s];
      const gap = play.seg < prog.n && play.clock < prog.t0[play.seg] - 1e-6;
      $("here").textContent = (play.on ? "▶ " : "❚❚ ") + hms(play.clock) + " / " + hms(prog.total) + " · line " + (prog.line[s] + 1) +
        (o >= 0 ? " · " + prog.ops[o].name : "") + (gap ? " · tool change / Z home" : "") + (play.seg >= prog.n ? " · end" : "");
      legendCurrent(o);
    }
  }

  // ---------- the legend: what each color means ----------
  let legendOp = -2;
  function buildLegend() {
    const el = $("legend");
    el.style.display = ui.legend && prog ? "block" : "none";
    if (!ui.legend || !prog) return;
    const sw = (rgb, extra) => `<i class="sw${extra || ""}" style="background:rgb(${rgb.join(",")})"></i>`;
    const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
    const rows = [];
    if (ui.color === "op") {
      prog.ops.forEach((o, i) => rows.push(`<div class="row op" data-line="${o.line}" data-op="${i}" title="Go to ${esc(o.name)}">${sw(hex(PALETTE[i % PALETTE.length]))}<span class="nm">${esc(o.name)}</span><span class="t">${o.seconds !== undefined ? dur(o.seconds) : ""}</span></div>`));
    } else if (ui.color === "tool") {
      const seen = new Map();
      prog.ops.forEach((o, i) => { const k = prog.toolIndex[i]; if (!seen.has(k)) seen.set(k, o); });
      for (const [k, o] of seen) rows.push(`<div class="row op" data-line="${o.line}">${sw(hex(PALETTE[k % PALETTE.length]))}<span class="nm">${esc(o.tool || "no tool")}${o.toolDesc ? " " + esc(o.toolDesc) : ""}</span></div>`);
    } else rows.push(`<div class="row">${sw(FEED)}<span class="nm">Cutting (G1 G2 G3)</span></div>`);
    rows.push(`<div class="row">${sw(RAPID)}<span class="nm">Rapid (G0)</span></div>`);
    rows.push(`<div class="row">${sw(dark() ? [255, 230, 90] : [200, 120, 0])}<span class="nm">Your line, or the move playing</span></div>`);
    rows.push(`<div class="row">${sw([255, 255, 255], " dot")}<span class="nm">The tool, with its axis</span></div>`);
    if (check.marks.length) {
      const counts = {};
      for (const mk of check.marks) for (const ty of mk.types) counts[ty] = (counts[ty] || 0) + 1;
      for (const [ty, c] of Object.entries(counts)) rows.push(`<div class="row">${sw(checkOf(ty).rgb, " dot")}<span class="nm">${esc(checkOf(ty).name)}</span><span class="t">${c} line${c === 1 ? "" : "s"}</span></div>`);
    }
    if (ui.points) rows.push(`<div class="row">${sw(dark() ? [235, 235, 235] : [40, 40, 40], " dot small")}<span class="nm">Programmed points</span></div>`);
    rows.push(`<div class="row axes"><b style="color:#e6484d">X</b> <b style="color:#3fb66b">Y</b> <b style="color:#4c8cf0">Z</b> <span class="nm">at the work zero</span></div>`);
    el.innerHTML = `<div class="lh">${ui.color === "op" ? "Operations" : ui.color === "tool" ? "Tools" : "Moves"}</div>` + rows.join("");
    el.querySelectorAll(".row[data-line]").forEach((r) => r.addEventListener("click", () => vscode.postMessage({ type: "goto", line: +r.dataset.line })));
    legendOp = -2;
    legendCurrent(play.active ? prog.opOf[Math.min(play.seg, prog.n - 1)] : cur.op);
  }
  function legendCurrent(o) {
    if (o === legendOp || !ui.legend) return;
    legendOp = o;
    $("legend").querySelectorAll(".row[data-op]").forEach((r) => {
      const on = +r.dataset.op === o;
      r.classList.toggle("cur", on);
      if (on) r.scrollIntoView({ block: "nearest" });
    });
  }

  // ---------- picking: the move nearest the mouse, on screen ----------
  let proj = null;
  function project() {
    if (!projDirty && proj) return proj;
    const M = matrix(), n = prog.n, W = canvas.width, H = canvas.height;
    if (!proj || proj.length !== 6 * n) proj = new Float32Array(6 * n);
    const P = prog.pos;
    for (let v = 0; v < 2 * n; v++) {
      const x = P[3 * v], y = P[3 * v + 1], z = P[3 * v + 2];
      proj[3 * v] = (M[0] * x + M[4] * y + M[8] * z + M[12] + 1) * 0.5 * W;
      proj[3 * v + 1] = (1 - (M[1] * x + M[5] * y + M[9] * z + M[13])) * 0.5 * H;
      proj[3 * v + 2] = M[2] * x + M[6] * y + M[10] * z + M[14];
    }
    projDirty = false;
    return proj;
  }
  function pick(mx, my) {
    if (!prog || !prog.n) return -1;
    const p = project(), dpr = window.devicePixelRatio || 1;
    const x = mx * dpr, y = my * dpr, tol = 7 * dpr;
    const R = ranges(), [a, b] = R.full;
    let best = -1, bestD = tol * tol, bestZ = Infinity;
    for (const [lo, hi] of [R.full, ...R.dim]) for (let i = lo; i < hi; i++) {
      if (prog.rapid[i] ? !ui.rapid : !ui.feed) continue;
      const x0 = p[6 * i], y0 = p[6 * i + 1], x1 = p[6 * i + 3], y1 = p[6 * i + 4];
      if ((x0 < x - tol && x1 < x - tol) || (x0 > x + tol && x1 > x + tol) || (y0 < y - tol && y1 < y - tol) || (y0 > y + tol && y1 > y + tol)) continue;
      const dx = x1 - x0, dy = y1 - y0, L2 = dx * dx + dy * dy;
      const t = L2 > 0 ? Math.max(0, Math.min(1, ((x - x0) * dx + (y - y0) * dy) / L2)) : 0;
      const ex = x0 + t * dx - x, ey = y0 + t * dy - y, d = ex * ex + ey * ey;
      const z = p[6 * i + 2] + t * (p[6 * i + 5] - p[6 * i + 2]);
      // prefer the nearest on screen; between near-equal ones, the one in front, and the one in the editor's op
      const inOp = i >= a && i < b ? 0 : 0.5 * tol * tol;
      if (d + inOp < bestD - 1e-6 || (Math.abs(d + inOp - bestD) < 1e-6 && z < bestZ)) { best = i; bestD = d + inOp; bestZ = z; }
    }
    return best;
  }

  // ---------- mouse ----------
  let drag = null, hoverSeg = -1, hoverReq = 0, lastMouse = null;
  canvas.addEventListener("contextmenu", (e) => e.preventDefault());
  canvas.addEventListener("pointerdown", (e) => {
    canvas.setPointerCapture(e.pointerId);
    const pan = e.button === 2 || e.button === 1 || e.shiftKey;
    drag = { x: e.clientX, y: e.clientY, x0: e.clientX, y0: e.clientY, pan, moved: false };
    hideTip();
  });
  canvas.addEventListener("pointermove", (e) => {
    const r = canvas.getBoundingClientRect();
    lastMouse = { x: e.clientX - r.left, y: e.clientY - r.top };
    if (!drag) { scheduleHover(); return; }
    const dx = e.clientX - drag.x, dy = e.clientY - drag.y;
    drag.x = e.clientX; drag.y = e.clientY;
    if (Math.abs(e.clientX - drag.x0) + Math.abs(e.clientY - drag.y0) > 3) drag.moved = true;
    if (drag.pan) {
      const { r: rr, u } = basis(), k = (2 * cam.scale) / Math.max(1, canvas.clientHeight);
      cam.tx -= (rr[0] * dx - u[0] * dy) * k; cam.ty -= (rr[1] * dx - u[1] * dy) * k; cam.tz -= (rr[2] * dx - u[2] * dy) * k;
    } else {
      cam.yaw -= dx * 0.01;
      cam.pitch = Math.max(-Math.PI / 2, Math.min(Math.PI / 2, cam.pitch + dy * 0.01));
    }
    changed();
  });
  canvas.addEventListener("pointerup", (e) => {
    const d = drag; drag = null;
    if (!d || d.moved || e.button !== 0) return;
    const r = canvas.getBoundingClientRect();
    const i = pick(e.clientX - r.left, e.clientY - r.top);
    if (i >= 0) vscode.postMessage({ type: "goto", line: prog.line[i] });
  });
  canvas.addEventListener("pointerleave", hideTip);
  canvas.addEventListener("wheel", (e) => {
    e.preventDefault();
    const r = canvas.getBoundingClientRect();
    const k = Math.exp(Math.max(-1, Math.min(1, e.deltaY * (e.deltaMode === 1 ? 0.05 : 0.0015))));
    const asp = canvas.width / Math.max(1, canvas.height);
    const ox = ((e.clientX - r.left) / r.width * 2 - 1) * cam.scale * asp, oy = (1 - (e.clientY - r.top) / r.height * 2) * cam.scale;
    const { r: rr, u } = basis();
    cam.tx += (rr[0] * ox + u[0] * oy) * (1 - k); cam.ty += (rr[1] * ox + u[1] * oy) * (1 - k); cam.tz += (rr[2] * ox + u[2] * oy) * (1 - k);
    cam.scale *= k;
    changed();
  }, { passive: false });

  function scheduleHover() {
    if (hoverReq) return;
    hoverReq = requestAnimationFrame(() => {
      hoverReq = 0;
      if (!lastMouse || !prog) return;
      const i = pick(lastMouse.x, lastMouse.y);
      canvas.style.cursor = i >= 0 ? "pointer" : "grab";
      if (i < 0) { hideTip(); return; }
      if (i !== hoverSeg) { hoverSeg = i; vscode.postMessage({ type: "peek", line: prog.line[i] }); }
      showTip(i, null);
    });
  }
  let peekText = {};
  function showTip(i, text) {
    const line = prog.line[i], o = prog.opOf[i];
    const t = text || peekText[line] || "";
    tip.innerHTML = "";
    const a = document.createElement("div"); a.className = "code"; a.textContent = t || "line " + (line + 1); tip.appendChild(a);
    const b = document.createElement("div"); b.className = "muted";
    b.textContent = "line " + (line + 1) + (o >= 0 ? " · " + prog.ops[o].name : "") + (prog.rapid[i] ? " · rapid" : "") + " · click to go there";
    tip.appendChild(b);
    const mk = check.byLine.get(line);
    if (mk) for (let j = 0; j < mk.text.length; j++) {
      const c = document.createElement("div"); c.className = "bad";
      c.style.color = "rgb(" + checkOf(mk.types[j]).rgb.join(",") + ")";
      c.textContent = "⚠ NC Check: " + mk.text[j];
      tip.appendChild(c);
    }
    tip.style.display = "block";
    const W = canvas.clientWidth;
    tip.style.left = Math.min(lastMouse.x + 14, Math.max(4, W - tip.offsetWidth - 4)) + "px";
    tip.style.top = (lastMouse.y + 16) + "px";
  }
  function hideTip() { tip.style.display = "none"; hoverSeg = -1; }

  // ---------- toolbar ----------
  function syncBar() {
    $("feed").checked = ui.feed; $("rapid").checked = ui.rapid; $("points").checked = ui.points;
    $("upto").checked = ui.upTo; $("others").value = ui.others; $("color").value = ui.color;
    $("legendOn").checked = ui.legend; $("follow").checked = ui.follow; $("speed").value = ui.speed; $("marksOn").checked = ui.marks;
  }
  for (const id of ["feed", "rapid", "points", "upto"]) $(id).addEventListener("change", (e) => {
    ui[id === "upto" ? "upTo" : id] = e.target.checked; if (id === "points") buildLegend(); changed();
  });
  $("legendOn").addEventListener("change", (e) => { ui.legend = e.target.checked; buildLegend(); save(); });
  $("marksOn").addEventListener("change", (e) => { ui.marks = e.target.checked; changed(); });
  $("runCheck").addEventListener("click", () => vscode.postMessage({ type: "runCheck" }));
  $("follow").addEventListener("change", (e) => { ui.follow = e.target.checked; save(); });
  $("speed").addEventListener("input", (e) => { ui.speed = +e.target.value; syncPlay(); save(); });
  $("play").addEventListener("click", () => (play.on ? playPause() : playStart()));
  $("stop").addEventListener("click", playStop);
  $("from").addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); play.active = false; playStart(); } });
  $("others").addEventListener("change", (e) => { ui.others = e.target.value; changed(); });
  $("color").addEventListener("change", (e) => { ui.color = e.target.value; if (prog) buildColors(); buildLegend(); changed(); });
  for (const v of Object.keys(VIEWS)) $("v-" + v).addEventListener("click", () => view(v));
  $("fit").addEventListener("click", () => fit());
  $("big").addEventListener("click", () => vscode.postMessage({ type: PANEL ? "maximize" : "openLarge" }));
  window.addEventListener("keydown", (e) => {
    if (e.target && (e.target.tagName === "SELECT" || e.target.tagName === "INPUT")) return;
    const k = e.key.toLowerCase();
    if (k === " ") { e.preventDefault(); if (play.on) playPause(); else playStart(); }
    else if (k === "f") fit(); else if (k === "i") view("iso"); else if (k === "t") view("top");
  });
  new ResizeObserver(() => { if (needFit) fit(); changed(); }).observe(canvas);
  new MutationObserver(() => { if (prog) buildColors(); buildLegend(); changed(); }).observe(document.body, { attributes: true, attributeFilter: ["class"] });

  // ---------- messages from the extension ----------
  // typed arrays arrive as typed arrays (VS Code 1.57+); an older host sends them as {0: .., 1: ..}
  const arr = (T, x) => (x && x.length !== undefined ? new T(x) : new T(Object.values(x || {})));
  function load(m) {
    const n = m.n, pos = arr(Float32Array, m.pos);
    // center the numbers so float32 keeps its precision; remember the shift for the origin axes
    let mn = [Infinity, Infinity, Infinity], mx = [-Infinity, -Infinity, -Infinity];
    for (let i = 0; i < pos.length; i += 3) for (let a = 0; a < 3; a++) {
      const v = pos[i + a]; if (v < mn[a]) mn[a] = v; if (v > mx[a]) mx[a] = v;
    }
    if (!n) { mn = [0, 0, 0]; mx = [1, 1, 1]; }
    const center = [0, 1, 2].map((a) => (mn[a] + mx[a]) / 2);
    for (let i = 0; i < pos.length; i += 3) for (let a = 0; a < 3; a++) pos[i + a] -= center[a];
    const line = arr(Int32Array, m.line), rapid = arr(Uint8Array, m.rapid), end = arr(Uint8Array, m.end), frame = arr(Uint16Array, m.frame);
    // segments are in program order, so each op is one contiguous range
    const ops = m.ops, opSeg = new Int32Array(ops.length + 1), opOf = new Int16Array(n);
    let k = 0;
    for (let o = 0; o < ops.length; o++) {
      while (k < n && line[k] < ops[o].line) { opOf[k] = o - 1; k++; }
      opSeg[o] = k;
    }
    for (; k < n; k++) opOf[k] = ops.length - 1;
    opSeg[ops.length] = n;
    for (let o = ops.length - 1; o >= 0; o--) opSeg[o] = Math.min(opSeg[o], opSeg[o + 1]);
    const ptBefore = new Uint32Array(n + 1);
    for (let i = 0; i < n; i++) ptBefore[i + 1] = ptBefore[i] + (end[i] ? 1 : 0);
    const toolNames = [], toolIndex = ops.map((o) => { const t = o.tool || ""; let j = toolNames.indexOf(t); if (j < 0) { toolNames.push(t); j = toolNames.length - 1; } return j; });
    const sameFile = prog && prog.file === m.file;
    const t0 = m.t0 ? arr(Float32Array, m.t0) : null, dt = m.dt ? arr(Float32Array, m.dt) : null;
    // a new version of the program (an edit, new machine numbers) while playing: carry on from the same runtime
    const wasPlaying = play.active && sameFile && t0 ? { on: play.on, clock: play.clock } : null;
    play.active = false; play.on = false;
    prog = { key: m.key, file: m.file, n, pos, line, rapid, end, frame, frames: m.frames, ops, opSeg, opOf, ptBefore, toolIndex, t0, dt, total: m.total || 0,
      center, size: Math.max(mx[0] - mn[0], mx[1] - mn[1], mx[2] - mn[2], 0.1) };
    for (const f of prog.frames) f.O = f.O.map((v, a) => v - center[a]);
    peekText = {};
    buildColors(); buildAxes();
    empty.style.display = n ? "none" : "block";
    if (!n) empty.textContent = "No moves to draw in this program.";
    infoLine(); buildMarks();
    proj = null; projDirty = true;
    if (saved.cam && saved.cam.file === m.file && !sameFile) { Object.assign(cam, saved.cam.cam); saved.cam = null; changed(); }
    else if (!sameFile) requestAnimationFrame(() => { resize(); view("iso"); });
    if (wasPlaying && n) {
      let s = 0; while (s < n - 1 && t0[s] + dt[s] <= wasPlaying.clock) s++;
      Object.assign(play, { active: true, seg: s, clock: wasPlaying.clock });
      if (wasPlaying.on) playStart();
    }
    $("play").disabled = !t0 || !n;
    buildLegend(); syncPlay();
    setCursor(cur.line);
    changed();
  }
  function setCursor(line) {
    cur.line = line;
    if (!prog) return;
    // the op the line is in, and the moves the line makes
    let o = -1;
    for (let lo = 0, hi = prog.ops.length - 1; lo <= hi;) { const mid = (lo + hi) >> 1; if (prog.ops[mid].line <= line) { o = mid; lo = mid + 1; } else hi = mid - 1; }
    cur.op = o;
    let a = firstSegAfter(line - 1);
    let b = a; while (b < prog.n && prog.line[b] === line) b++;
    cur.seg0 = a; cur.seg1 = b;
    if (b === a && a > 0 && prog.line[a - 1] < line) { cur.seg0 = a - 1; cur.seg1 = a; } // a line with no move: the tool sits where the last move ended
    buildOverlay();
    const op = o >= 0 ? prog.ops[o] : null;
    if (!play.active) {
      $("here").textContent = line >= 0 ? `line ${line + 1}` + (op ? ` · ${op.name}` : "") : "";
      legendCurrent(o);
      if ($("from") !== document.activeElement && line >= 0) $("from").placeholder = "from line " + (line + 1);
    }
    changed();
  }

  window.addEventListener("message", (ev) => {
    const m = ev.data || {};
    if (m.type === "program") load(m);
    else if (m.type === "cursor") setCursor(m.line);
    else if (m.type === "check") setCheck(m);
    else if (m.type === "peek") { peekText[m.line] = m.text; if (hoverSeg >= 0 && prog.line[hoverSeg] === m.line) showTip(hoverSeg, m.text); }
    else if (m.type === "empty") { playStop(); prog = null; check = { marks: [], byLine: new Map(), stale: false, total: 0, checked: false }; buildMarks(); buildLegend(); empty.style.display = "block"; empty.textContent = m.text || "Open a posted NC program to see its toolpath."; info.textContent = ""; $("here").textContent = ""; changed(); }
  });
  syncBar();
  resize();
  changed();
  vscode.postMessage({ type: "ready" });
  window.__ncOps = { get prog() { return prog; }, cam, ui, pick, fit, view, setCursor, buildColors: () => prog && buildColors(), draw: () => { resize(); draw(); },
    play, playStart, playPause, playStop, advance, buildLegend, get check() { return check; }, setCheck }; // for tests and the README clips
})();
