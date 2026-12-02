"use strict";
// Color-coded G-code: each word colored by what it does, with the motion mode carried from line to line, so the
// X/Y/Z of a rapid are red and those of a cut are blue even when the line has no G word (the same colors as the
// toolpath view). Hovering a G or M code says what it does. The classes are pure functions (tested without VS Code);
// the decorations cover the lines on screen and a margin, and follow the scroll.

// ---------- what each word is ----------

const MOTION_NONE = 0, RAPID = 1, CUT = 2;
const NON_MOVE_G = new Set([4, 10, 52, 65, 68, 68.2, 68.3, 92]);
const WORD = /([A-Za-z])\s*([-+]?(?:\d+\.?\d*|\.\d+))/g;

/** Motion mode after each line's G words: 0 none, 1 rapid (G0), 2 cutting (G1/G2/G3 and canned cycles). */
function scanModes(lines) {
  const after = new Uint8Array(lines.length);
  let mode = MOTION_NONE;
  for (let i = 0; i < lines.length; i++) {
    const s = lines[i];
    if (s.indexOf("G") >= 0 || s.indexOf("g") >= 0) {
      const code = stripComments(s);
      let m;
      const re = /[Gg]\s*(\d+(?:\.\d+)?)/g;
      while ((m = re.exec(code))) {
        const g = parseFloat(m[1]);
        if (g === 0) mode = RAPID;
        else if (g === 1 || g === 2 || g === 3 || (g >= 73 && g <= 89 && g !== 80)) mode = CUT;
        else if (g === 80) mode = MOTION_NONE;
      }
    }
    after[i] = mode;
  }
  return after;
}

function stripComments(s) {
  // blank out ( ... ) and ; comments so offsets stay the same
  let out = s.replace(/\([^)]*\)?/g, (c) => " ".repeat(c.length));
  const k = out.indexOf(";");
  if (k >= 0) out = out.slice(0, k) + " ".repeat(out.length - k);
  return out;
}

/**
 * The colored pieces of one line: [{cls, start, end}]. mode: the motion mode after this line's G words (scanModes).
 * Classes: rapid, cut (G0 / G1-3 and the axis words they move), setup (other G codes and their words), mcode, stop
 * (M0 M1 M2 M30), tool (T, M6), feed (F), speed (S), block (N), comment.
 */
function classify(line, mode) {
  const out = [];
  // comments
  const cre = /\([^)]*\)?/g;
  let m;
  while ((m = cre.exec(line))) out.push({ cls: "comment", start: m.index, end: m.index + m[0].length });
  const semi = stripComments(line).indexOf(";");
  if (semi >= 0) out.push({ cls: "comment", start: semi, end: line.length });
  const code = stripComments(line);
  // what kind of line: a move, a setup line whose X/Y/Z aren't a move (G10, G92, G68.2 ...), or neither
  let nonMove = false, machine = false;
  const words = [];
  WORD.lastIndex = 0;
  while ((m = WORD.exec(code))) {
    const L = m[1].toUpperCase(), v = parseFloat(m[2]);
    words.push({ L, v, start: m.index, end: m.index + m[0].length });
    if (L === "G" && NON_MOVE_G.has(v)) nonMove = true;
    if (L === "G" && (v === 53 || v === 28 || v === 30)) machine = true;
  }
  const axisCls = nonMove ? "setup" : machine ? "rapid" : mode === RAPID ? "rapid" : mode === CUT ? "cut" : null;
  for (const w of words) {
    let cls = null, bold = false;
    switch (w.L) {
      case "G":
        if (w.v === 0) { cls = "rapid"; bold = true; }
        else if (w.v === 1 || w.v === 2 || w.v === 3) { cls = "cut"; bold = true; }
        else if (w.v >= 73 && w.v <= 89 && w.v !== 80) { cls = "cut"; bold = true; }
        else cls = "setup";
        break;
      case "M":
        if (w.v === 0 || w.v === 1 || w.v === 2 || w.v === 30) { cls = "stop"; bold = true; }
        else if (w.v === 6) { cls = "tool"; bold = true; }
        else cls = "mcode";
        break;
      case "T": cls = "tool"; bold = true; break;
      case "F": cls = "feed"; break;
      case "S": cls = "speed"; break;
      case "N": cls = "block"; break;
      case "O": cls = "block"; break;
      case "X": case "Y": case "Z": case "A": case "B": case "C": case "U": case "V": case "W":
      case "I": case "J": case "K": case "R":
        cls = axisCls; break;
      default: cls = nonMove ? "setup" : null; // P, Q, L, H, D ...: a code's parameters
    }
    if (cls) out.push({ cls: bold ? cls + "Bold" : cls, start: w.start, end: w.end });
  }
  return out.sort((a, b) => a.start - b.start);
}

// ---------- what each code means (the hover) ----------

const G_CODES = {
  0: "Rapid move: as fast as the machine goes, not cutting",
  1: "Straight cutting move at the feed rate (F)",
  2: "Arc, clockwise, at the feed rate. I J K: the center, from the start point",
  3: "Arc, counterclockwise, at the feed rate. I J K: the center, from the start point",
  4: "Dwell: wait (P milliseconds, or X seconds)",
  10: "Set an offset from the program (work offset or tool table)",
  17: "Arcs in the XY plane", 18: "Arcs in the ZX plane", 19: "Arcs in the YZ plane",
  20: "Inch units", 21: "Millimeter units",
  28: "Return to machine home, through the point given",
  30: "Return to the second home position",
  40: "Cutter radius compensation off", 41: "Cutter radius compensation, tool left of the path", 42: "Cutter radius compensation, tool right of the path",
  43: "Tool length compensation on (H: the offset number)", 43.4: "Tool center point control on (TCP): X Y Z are the tool tip on the part",
  49: "Tool length compensation off",
  52: "Local coordinate shift",
  53: "This line's move is in machine coordinates",
  54: "Work offset 1 (G54)", 55: "Work offset 2 (G55)", 56: "Work offset 3 (G56)", 57: "Work offset 4 (G57)", 58: "Work offset 5 (G58)", 59: "Work offset 6 (G59)",
  65: "Call a macro",
  68: "Rotate the coordinates about Z (R: the angle)",
  68.2: "Tilted work plane (3+2): X Y Z the plane's origin; A/B/C, I J K or the vectors its orientation",
  69: "Tilted plane / rotation off",
  73: "Canned cycle: high-speed peck drilling", 74: "Canned cycle: left-hand tapping", 76: "Canned cycle: fine boring",
  80: "Canned cycle off",
  81: "Canned cycle: drill", 82: "Canned cycle: drill with a dwell at the bottom", 83: "Canned cycle: peck drill",
  84: "Canned cycle: tap", 85: "Canned cycle: bore, feed out", 86: "Canned cycle: bore, spindle stop, rapid out",
  87: "Canned cycle: back bore", 88: "Canned cycle: bore, dwell, manual out", 89: "Canned cycle: bore with a dwell, feed out",
  90: "Absolute: X Y Z are positions", 91: "Incremental: X Y Z are distances from where the tool is",
  92: "Set the current position to the X Y Z given",
  93: "Inverse-time feed", 94: "Feed per minute", 95: "Feed per revolution",
  98: "Canned cycle: return to the starting Z", 99: "Canned cycle: return to the R plane",
};
const M_CODES = {
  0: "Program stop: the machine waits for cycle start", 1: "Optional stop: stops only if Optional Stop is on",
  2: "End of program", 30: "End of program, rewind",
  3: "Spindle on, clockwise (S: rpm)", 4: "Spindle on, counterclockwise (S: rpm)", 5: "Spindle stop",
  6: "Tool change (to the T on this line or the last one)",
  7: "Mist coolant on", 8: "Flood coolant on", 9: "Coolant off",
  19: "Spindle orient",
  140: "Hurco: Z to home before the rotaries turn (the editor counts a fixed time for it)",
};
const WORDS = {
  X: "X position", Y: "Y position", Z: "Z position", A: "A axis angle (degrees)", B: "B axis angle (degrees)", C: "C axis angle (degrees)",
  I: "Arc center, X distance from the start", J: "Arc center, Y distance from the start", K: "Arc center, Z distance from the start",
  R: "Arc radius, or a canned cycle's R plane", F: "Feed rate", S: "Spindle speed (rpm)", T: "Tool number", N: "Block number",
  H: "Tool length offset number", D: "Cutter radius offset number", P: "Dwell time, or a parameter", Q: "Peck depth, or a parameter",
};

/** What the word under the cursor means, or null. mode: the line's motion mode; units: "in" or "mm". */
function explain(line, col, mode, units) {
  const code = stripComments(line);
  WORD.lastIndex = 0;
  let m;
  while ((m = WORD.exec(code))) {
    if (col < m.index || col > m.index + m[0].length) continue;
    const L = m[1].toUpperCase(), v = parseFloat(m[2]), word = L + m[2];
    if (L === "G") return G_CODES[v] ? `**${word}**: ${G_CODES[v]}` : `**${word}**: a G code the editor doesn't know`;
    if (L === "M") return M_CODES[v] ? `**${word}**: ${M_CODES[v]}` : `**${word}**: a machine function (M code); check your control's manual`;
    if (L === "F") return `**${word}**: feed rate, ${v} ${units === "mm" ? "mm/min" : "in/min"}`;
    if (L === "S") return `**${word}**: spindle speed, ${v} rpm`;
    if ("XYZABCUVWIJK".includes(L) && mode) {
      return `**${word}**: ${WORDS[L] || L}, on a ${mode === RAPID ? "**rapid** (G0)" : "**cutting move** (G1/G2/G3)"}. The motion mode carries over from the last G0/G1/G2/G3.`;
    }
    return WORDS[L] ? `**${word}**: ${WORDS[L]}` : null;
  }
  return null;
}

module.exports = { scanModes, classify, explain, stripComments, MOTION_NONE, RAPID, CUT };
