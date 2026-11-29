# Changelog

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
