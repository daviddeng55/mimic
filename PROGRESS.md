# Night build progress

Branch `feat/mimic-night`. Goal (NIGHT.md): point a webcam at your hands, and Mimic tells you
what you did wrong and how to fix it, in real time, for any skill learned from one expert video.

## Accuracy over time

Measured by `npm run eval` (EVAL.md): 240 simulated reps per split, 1 200 step attempts each.
*Grading* = pass/fail verdict per step. *Diagnosis* = the right mistake named (recall /
precision over wrong steps; false alarms on right steps). *Coach* = graded right and the right
thing said.

| time | commit | change | grading dev / test | diagnosis dev (R / P) | diagnosis test (R / P) | coach dev / test |
|---|---|---|---:|---:|---:|---:|
| 04:05 | a58886e | merged grading-eval, perf-bugs, phone-editor, robot-export | 99.3 / 98.7 | — | — | — |
| 04:20 | 2354dd2 | mistake diagnosis (counterfactual templates) + per-mistake eval | 99.3 / 98.7 | 69.9 / 74.1 | — | 88.9 / — |
| 04:35 | f8044e0 | settle/tie/off-track tuning (D2–D3) | 99.3 / 98.7 | 78.2 / 79.2 | 76.7 / 81.2 | 91.5 / 89.6 |
| 04:55 | a409b0f | correction arrow on the ghost, ghost replays the step after a mistake | 99.3 / 98.7 | 78.2 / 79.2 | 76.7 / 81.2 | 91.5 / 89.6 |
| 04:15* | 6d2aece | never grade on bad tracking (needed hand missing / low confidence) | 99.4 / 98.7 | 77.5 / 79.3 | 75.3 / 80.3 | 91.3 / 88.9 |
| 04:35 | 0a14f86 | mistakes demo learner (closed loop) | 99.4 / 98.7 | 77.5 / 79.3 | 75.3 / 80.3 | 91.3 / 88.9 |
| 05:00 | 585903f | first minute (one-click start), 60-second demo mode, HUD merge fix | 99.4 / 98.7 | 77.5 / 79.3 | 75.3 / 80.3 | 91.3 / 88.9 |
| 05:10 | next | loop 1: "previous" needs late movement (static → previous was the worst cell) | 99.4 / 98.7 | 79.5 / 81.3 | 77.3 / 82.6 | 91.9 / 89.8 |

## Log

- 04:03 Created `feat/mimic-night` from `feat/mimic-v2`; committed the v3 W0–W2 working tree
  (step splitting, scene cuts, expert video). Merged the four branches. Conflicts: auto
  handedness (kept grading-eval's "decide on clear evidence", which also fixes perf-bugs' B5),
  coach.ts (worker hand tracking + latency meter merged with the expert clip/Watch; the worker
  path now respects Watch's pause), phone reconnect + worker start. 295 tests pass.

- Times before 04:15 were estimated from commit order; the clock read 04:31 when checked, so
  the earlier rows' times are approximate (marked *).
- Phase 3: latency measured with `scripts/profile-coach.mjs` (worker path, GPU): frame →
  feedback p50 15 ms / p95 32 ms; with the CPU throttled 4×, p50 27 ms / p95 29 ms; no long
  tasks. A diagnosis costs ~5 ms (14 templates), templates ~4.5 ms once per step. One click
  from a first visit to the camera calibrating: 0.8 s (e2e `first-minute`). The 60-second demo
  reaches its end card at 50 s (e2e `demo-tour`).
- Loop 1: worst cell was static → "previous" (16 on dev). A learner who never starts still
  shows the tail of the previous step at the start of the window; the fix asks for movement in
  the window's second half before calling it "previous".

