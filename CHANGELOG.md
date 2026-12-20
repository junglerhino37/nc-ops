# Changelog

## 0.7.5 (2026-12-20)

- **Security:** `ncOps.check.folder` and `ncOps.check.python` now come only from your own user settings. Before, a
  folder's `.vscode/settings.json` could set them, so checking a program in a folder from someone else could run a
  program of their choosing. If you set either one in a workspace's settings, or with `${workspaceFolder}`, set it
  again in your user settings.

## 0.7.4 (2026-12-02)

- The last places the old name showed: the test program the calibration wizard writes is now
  `O9001 (SOFTJAW TIMING TEST)` (a test program saved from an earlier version is still recognised), the hover for an
  unknown G code and the M140 note say "the editor", and the demo programs are `(SOFTJAW DEMO)`.
- First release published to the Marketplace by the release workflow (Trusted Publishing).

## 0.7.3 (2026-12-01)

- **On the VS Code Marketplace.** Search for **SoftJaw G Code Editor** in the Extensions view, publisher SoftJaw
  Design. The extension id is now `softjawdesign.nc-ops` (it was `softjaw.nc-ops`). If you installed an earlier
  version from a .vsix, uninstall that one first so the two don't run side by side. The `ncOps.*` settings are
  unchanged.

## 0.7.2 (2026-11-30)

- **Drag the red line** along an op's bar to move through the op: the cursor goes to the line running at that point,
  and the runtime, "Program ends at" and the toolpath follow. Press on any op's bar to jump into it partway.
- The panel's footer shows SoftJaw G Code Editor 0.7.2.

## 0.7.1 (2026-11-30)

- **A red line on the op you are in** slides along that op's bar in the runtime panel's list as the highlighted line
  moves through it, so you can see how far into each op you are at a glance.
- The panel's footer shows SoftJaw G Code Editor 0.7.1.

## 0.7.0 (2026-11-30)

- **Renamed to SoftJaw G Code Editor** (it was NC Ops), with a new icon: a twist drill on the toolpath it cut. The
  extension id (`softjaw.nc-ops`) and every `ncOps.*` setting stay the same, so nothing needs setting up again.
- **When the program ends, on the clock.** The runtime panel shows **Program ends at 3:42 PM · 12:48 to go**: the
  time the program finishes if the highlighted line is running now. It moves with the clock (every second) and with
  the cursor, and the op line under it says when that op ends. The status bar shows the end time too.
- **The runtime panel follows the highlighted line** (the cursor), not the top of the view; when the cursor is
  scrolled off it falls back to the top of the view, and it says which.
- **Go to a line or an N number**: a box at the top of the runtime panel. `54938` goes to that line, `N54927` to
  that block.
- The panel's footer shows the version (SoftJaw G Code Editor 0.7.0).

## 0.6.0 (2026-11-29)

- **NC Ops is a front end for [NC Check](https://github.com/junglerhino37/nc-check)**, the free checker that replays a posted
  program against a voxel model of the stock. **Check with NC Check** (the shield in the Operations and Toolpath
  panels, or **✓ Check** in the toolpath view) sends the open program to it. The first time, it asks where NC Check
  is. It finds the program's check bundle beside it, or asks once and remembers. Its progress shows in a
  notification you can cancel, and its output in the *NC Check* output panel.
- **What it finds shows up where you work:**
  - every crash, gouge, rapid through material and vise contact is an error on its line, in the Problems panel and
    as a squiggle;
  - a colored mark sits at each flagged line in the toolpath view, with a legend row per kind and the finding in
    the hover;
  - each op in the list shows its air-cut time and the count of moves with problems.
- **The stock viewer** (the stock after each op, in 3D) opens in a tab, and so does the report.
- Results live beside the program, in `<program>.nccheck/`. A check run from the command line shows up when you
  open the program, and a check older than the file says so.
- Settings: `ncOps.check.folder`, `ncOps.check.python`, `ncOps.check.voxel`, `ncOps.check.useGpu`.

## 0.5.0 (2026-11-29)

- **Play the program** in the toolpath view. Type a line (or leave it empty to start at the editor's line) and press
  **▶ Play**, or press space. The tool moves along the path at the speed the time model predicts, so a finishing
  pass crawls and a rapid flies. The speed slider runs from 1× (real time) to 1000×, and the clock shows the predicted
  runtime. Tool changes and Z homes take their time too. **Editor follows** moves the editor along with it, and **■**
  stops playback and goes back to following the editor.
- **Legend:** what each color means, for the color you picked. Coloring by op lists the operations with their
  times, and the one playing or under the cursor is highlighted (click one to go to it). Coloring by tool lists
  the tools with their descriptions.

## 0.4.0 (2026-11-29)

- **Color-coded G-code.** Rapids are red and cutting moves blue, the same colors as the toolpath view. That includes
  the X, Y and Z of a line with no G word, colored by the motion mode carried over from the last G0/G1/G2/G3. Setup G
  codes are teal, M codes purple, stops and program end orange on a highlight, tools and M6 yellow, feeds green, speeds
  lavender, block numbers grey, comments green. Turn it off with `ncOps.colorCode`, or from the Operations panel's
  … menu. Each color can be changed in your theme (`workbench.colorCustomizations`, `ncOps.rapid` and so on).
- **Hover a code to see what it does:** G and M codes, plus F, S, T and the axis words ("Z0.1: Z position, on a
  rapid"). Turn it off with `ncOps.explainCodes`.

## 0.3.0 (2026-11-29)

- **Toolpath view:** the program in 3D, in the NC Ops sidebar or larger in an editor tab (**Open large**, then
  **Maximize**). Drag to spin, right-drag to pan, scroll to zoom. Show or hide cutting moves, rapids and the
  programmed points. The other operations go faint or hidden, or show them all. **Up to here** draws only the moves up
  to the editor's line. Color by operation, tool or move type.
- **Click a move to go to its line.** Hovering a move shows its block and its operation.
- The view follows the editor: the line's moves light up, with the tool at the end of them.
- **3+2 programs:** each tilted plane (`G68.2` with the table angles, the plane's vectors, or Euler angles) is turned
  back onto the part, so the operations land on the faces they cut. New example: `examples/five-sides.nc`.
- Times: a `G68.2 X Y Z …` line is no longer read as a rapid to that point (and neither are `G10`, `G52`, `G92`).
  Programs with tilted planes come out a little shorter.

## 0.2.0 (2026-11-28)

- **Fit times to my machine:** a wizard (the beaker in the Operations panel). Type the run times your control
  showed (just the total is enough) and NC Ops back-solves acceleration, corner tolerance, tool change and
  cycle-start time, shows each reading before and after, and saves them with one click.
- **Test program:** a 4-minute air cut (Z at machine home, no spindle) with an M0 stop after each section, built to
  separate the numbers. **Example readings** walk you through it without a machine.
- **Share your machine's numbers** as a GitHub issue, so others with the same machine can skip the test.
- The Operations list keeps showing the last program while another tab (like the wizard) is in front.

## 0.1.1 (2026-11-28)

- README: short clips of jumping between operations, the runtime panel following the scroll, and turning the
  inline times on and off.

## 0.1.0 (2026-11-28)

First release.

- Operations panel: one bookmark per operation, with its predicted time and tool. Jump to an op, or step between
  ops with Ctrl+Alt+↑ / ↓.
- Each operation's time and start runtime at the end of its line in the editor, with an on/off toggle.
- Runtime here: the predicted runtime at the top of the view, which updates as you scroll.
- Look-ahead acceleration time model with tool change, M140 and program start costs. Numbers come from settings or
  a machine JSON file, which NC Ops watches.
- Inch and mm programs, and full circles.
