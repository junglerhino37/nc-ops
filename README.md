# NC Ops for VS Code

**Bookmarks for every operation in a posted CNC program, each with a predicted run time.**

Open a posted G-code file (`.nc`, `.hnc`, `.tap`, `.ngc`, …) and NC Ops lists its operations in a side panel, like
bookmarks. Next to each one is how long it will take on the machine. The times come from a look-ahead motion model,
the way a modern control actually moves, not from distance ÷ feed. As you scroll, a second panel shows the predicted
runtime at the line you're looking at, so you can hold it up against the control's own runtime readout.

![NC Ops: the operations list, the time on each op's line, and the runtime panel](images/overview.jpg)

## See it work

**Jump between operations.** Click a bookmark and the editor goes to that operation. The runtime panel and the
status bar follow.

![Clicking operations in the list jumps the editor to each one](images/jump.gif)

**Scroll, and the runtime follows.** Here the view scrolls from the end of one operation into the next: the panel
switches op, the list moves its highlight, and the predicted runtime climbs.

![Scrolling through the program: the runtime panel follows](images/scroll.gif)

**Times on or off.** The clock button in the panel title, or the clock in the status bar, shows or hides the time
on each operation's line.

![Turning the inline operation times off and on](images/toggle.gif)

## What you get

- **Operations, as bookmarks.** One entry per operation, with its time and tool. Click one to jump to it. Step
  between ops with the arrows in the panel title or **Ctrl+Alt+↑ / ↓**. Hover an op for its split into feed, rapid
  and tool change time, and the runtime when it starts and ends.
- **Times in the editor.** `⏱ 9:38 · @ 0:08:12` at the end of each operation's line: how long it takes and the
  runtime when it starts. Turn this on or off with the clock button in the panel title, or click the clock in the
  status bar.
- **Runtime here, as you scroll.** The predicted runtime at the top line of the editor, with its N block number. It
  also shows which operation you're in, how far through it you are, and the time left. The op list scrolls along
  with you.
- **Bookmark marks** in the gutter and the scrollbar, so op boundaries are easy to see in a 300,000-line file.
- **A calibration wizard** that fits the times to your machine from the run times your control shows: no numbers to
  look up.

![Scrolled into an operation: the runtime panel shows 3:20 into 9:38](images/runtime-follows-scroll.jpg)

![Hovering an operation: its time split into feed, rapid and tool change](images/hover-and-inline.jpg)

## Install

- **VS Code Marketplace:** search for **NC Ops** in the Extensions view, or run `ext install softjaw.nc-ops` from
  Quick Open (Ctrl+P).
- **From a release:** download `nc-ops.vsix` from
  [Releases](https://github.com/junglerhino37/nc-ops/releases/latest), then run
  `code --install-extension nc-ops.vsix` (or *Extensions → … → Install from VSIX*).

Then open a posted program and click the NC Ops icon (a bookmark with a clock) in the activity bar. To try it right
away, open [`examples/demo.nc`](examples/demo.nc).

## How it finds operations

CAM posts write each operation's name as a comment line, for example `(OP1 Rough 12 bull T3500)` or `(Pocket1)`.
NC Ops treats every whole-line `( … )` comment as an operation, except the tool list (`(T1 D=0.5 …)`) and the
`(Machine)` block at the top. That matches Autodesk Fusion's posts. If your post writes other comments too, set
**`ncOps.opHeaderPattern`** to a regular expression that only operation lines match (it's tested against the text
inside the parentheses).

## How it predicts time

The program is replayed the way a control with look-ahead moves:

- Every move is a straight segment with its programmed feed (arcs are split into chords of 5° or less), and G0
  moves at the rapid rate.
- The axes share one acceleration. Each move speeds up, cruises and slows down (a trapezoid), and the planner looks
  ahead so it doesn't slow down when it doesn't have to.
- Corners limit speed: a sharp corner forces a near-stop and a gentle one barely slows down (junction deviation,
  the same corner rule grbl uses). Arcs also respect `v ≤ √(a·r)`.
- Fixed costs come on top: seconds per tool change (`M6`), per `M140` (on a Hurco, Z home plus the rotary
  reorientation between operations), and at program start.

This is why the times run longer than the CAM system's estimate. Short moves never reach their programmed feed, and
CAM estimates (Fusion's included) ignore acceleration.

**Defaults:** the numbers were fitted on a Hurco VM10Ui 5-axis against its own runtime readout:

| | Default | Setting |
|---|---|---|
| Rapid | 1102 in/min | `ncOps.motion.rapidIpm` |
| Acceleration | 45 in/s² | `ncOps.motion.accelInS2` |
| Corner tolerance | 0.002 in | `ncOps.motion.junctionDeviationIn` |
| Tool change | 47 s | `ncOps.motion.toolChangeS` |
| `M140` (Z home + reorient) | 8 s | `ncOps.motion.zHomeS` |
| Program start | 0 s | `ncOps.motion.programStartS` |

On the program they were fitted on, the model lands within 1 s of the control on every stretch of cutting.

### Fit it to your machine: the wizard

You don't need to know any of these numbers. Click the **beaker** in the Operations panel title (or *NC Ops: Fit
times to my machine…*, or the link under the runtime panel):

1. **Run a program and note the run time** the control shows at the end. That one time is enough to start. For
   sharper numbers, also note the clock at the start of an operation or two; the wizard lists every place you can
   read it.
2. **Type the times in**, the way the control shows them (`0:33:50`).
3. Click **Work out my machine's numbers.** NC Ops back-solves the acceleration, corner tolerance, tool change time
   and cycle-start time that fit your times. It shows each reading before and after, and saves the numbers with one
   click.

No timed run yet? **Make a test program** creates a 4-minute air cut with Z at machine home and no spindle. It has
five short sections (long feeds, tiny back-and-forth hops, corners, arcs, rapids, plus tool changes if you like),
each ending at an M0 stop where you read the clock. **Try it with example readings** walks you through the whole
thing with times from a made-up machine. Those example numbers can't be saved by accident.

![The calibration wizard: example readings in, the machine's numbers out](images/calibrate.gif)

How it works: between two readings, the real time is the planner's motion time plus a whole number of tool changes,
Z homes and the start. For each acceleration and corner tolerance, those fixed costs are solved by least squares.
Each one is held near its current value when your readings can't tell it apart, so one total time won't throw the
tool change time off. On the program the defaults came from, its six photos of the control give 43.5 in/s² (against
the 45 fitted by hand) and land every photo within a second.

**Share your numbers** from the result: it opens a GitHub issue with them, so the next person with your machine can
skip the test.

### A machine file

To share one set of numbers across projects, or to keep them in version control, put them in a machine file and
point **`ncOps.machineFile`** at it (`~` and `${workspaceFolder}` work). NC Ops watches the file, so new numbers
show up as soon as you save it:

```json
{
  "rapid_ipm": 1102,
  "motion_fit": {
    "accel_in_s2": 45,
    "junction_deviation_in": 0.002,
    "tool_change_s": 47,
    "op_change_same_tool_s": 8,
    "program_start_s": 0
  }
}
```

The `ncOps.motion.*` settings override the file.

## Limits

- Canned cycles (`G81`–`G89`) aren't timed yet. Posts that write drilling as `G1`/`G0` moves are fine.
- Rotary moves (A/B/C) aren't timed on their own. On a Hurco, the `M140` cost covers the reorientation between
  operations.
- Units: inch (`G20`) and mm (`G21`) both work. The machine numbers are always in inches.
- Only `( … )` comments mark operations; `;` comments don't.

## Development

```sh
npm test          # the model (hand-checked trapezoids, mm vs inch, the demo program) and the extension against a VS Code stub
npm run demo      # rebuild examples/demo.nc
npm run package   # nc-ops.vsix
```

No dependencies: plain JavaScript, and the VS Code API.

## Credits

Made by **Chris Rouxel** at [SoftJaw Design](https://www.softjawdesign.com), a one-machinist 5-axis CNC shop in
Houston, Texas. It came out of programming our own jobs in Autodesk Fusion for a Hurco VM10Ui. Its page is
[softjawdesign.com/nc-ops](https://www.softjawdesign.com/nc-ops/), next to our other
[free tools](https://www.softjawdesign.com/fusion-add-ins/).

[MIT License](LICENSE). Not made or endorsed by Autodesk or Hurco; their names are trademarks of their owners.
