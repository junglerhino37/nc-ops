# Changelog

## 0.1.0 (2026-11-28)

First release.

- Operations panel: one bookmark per operation, with its predicted time and tool. Jump to an op, or step between
  ops with Ctrl+Alt+↑ / ↓.
- Each operation's time and start runtime at the end of its line in the editor, with an on/off toggle.
- Runtime here: the predicted runtime at the top of the view, which updates as you scroll.
- Look-ahead acceleration time model with tool change, M140 and program start costs. Numbers come from settings or
  a machine JSON file, which NC Ops watches.
- Inch and mm programs, and full circles.
