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
| 04:04 | a58886e | merged grading-eval, perf-bugs, phone-editor, robot-export | 99.3 / 98.7 | — | — | — |
| 04:16 | 2354dd2 | mistake diagnosis (counterfactual templates) + per-mistake eval | 99.3 / 98.7 | 69.9 / 74.1 | — | 88.9 / — |
| 04:22 | f8044e0 | settle/tie/off-track tuning (D2–D3) | 99.3 / 98.7 | 78.2 / 79.2 | 76.7 / 81.2 | 91.5 / 89.6 |
| 04:27 | a409b0f | correction arrow on the ghost, ghost replays the step after a mistake | 99.3 / 98.7 | 78.2 / 79.2 | 76.7 / 81.2 | 91.5 / 89.6 |
| 04:30 | 6d2aece | never grade on bad tracking (needed hand missing / low confidence) | 99.4 / 98.7 | 77.5 / 79.3 | 75.3 / 80.3 | 91.3 / 88.9 |
| 04:33 | 0a14f86 | mistakes demo learner (closed loop) | 99.4 / 98.7 | 77.5 / 79.3 | 75.3 / 80.3 | 91.3 / 88.9 |
| 04:49 | 585903f | first minute (one-click start), 60-second demo mode, HUD merge fix | 99.4 / 98.7 | 77.5 / 79.3 | 75.3 / 80.3 | 91.3 / 88.9 |
| 04:53 | b3623a0 | loop 1: "previous" needs late movement (static → previous was the worst cell) | 99.4 / 98.7 | 79.5 / 81.3 | 77.3 / 82.6 | 91.9 / 89.8 |
| 04:57 | 492eb05 | loop 2: no "not started" for a learner who kept moving (wrong-direction → not-started) | 99.4 / 98.7 | 80.2 / 82.0 | 78.3 / 83.7 | 92.2 / 90.2 |
| 05:33 | 4c642d9 | loop 3: camera-angle estimator. **Turned camera (roll 15°): 59.3 → 97.3 % dev, 63.1 → 97.3 % test**; tilt 25°: 54 → 96 % | 99.4 / 98.7 | 78.2 / 80.0 | 77.5 / 82.3 | 91.3 / 89.7 |
| 05:53 | next | loop 4: the estimator learns yaw too (camera off to one side: 62.8 → 97.8 % dev, 65.8 → 97.5 % test) | 99.5 / 98.8 | 77.5 / 78.7 | 77.1 / 82.2 | 91.0 / 89.6 |

## Log

- 04:03 Created `feat/mimic-night` from `feat/mimic-v2`; committed the v3 W0–W2 working tree
  (step splitting, scene cuts, expert video). Merged the four branches. Conflicts: auto
  handedness (kept grading-eval's "decide on clear evidence", which also fixes perf-bugs' B5),
  coach.ts (worker hand tracking + latency meter merged with the expert clip/Watch; the worker
  path now respects Watch's pause), phone reconnect + worker start. 295 tests pass.

- Phase 3: latency measured with `scripts/profile-coach.mjs` (worker path, GPU): frame →
  feedback p50 15 ms / p95 32 ms; with the CPU throttled 4×, p50 27 ms / p95 29 ms; no long
  tasks. A diagnosis costs ~5 ms (14 templates), templates ~4.5 ms once per step. One click
  from a first visit to the camera calibrating: 0.8 s (e2e `first-minute`). The 60-second demo
  reaches its end card at 50 s (e2e `demo-tour`).
- Loop 1: worst cell was static → "previous" (16 on dev). A learner who never starts still
  shows the tail of the previous step at the start of the window; the fix asks for movement in
  the window's second half before calling it "previous".
- Loop 2: wrong-direction had the lowest recall (62 %); 7 of its misses were "not started" on
  the long timer: the learner went back and forth and the start-pose template matched the
  moments they passed the start. A learner who never held still is not called "not started".
- Loop 3: the worst failure was not in the table: the eval's cameras were all level. Added
  camera roll/tilt to the simulator (`EVAL_VIEW`): a 10° roll failed a third of right steps,
  15° roll or 25° tilt failed 60–70 %. The coach now learns the camera's turn relative to the
  expert's view (core/view.ts, trimmed pattern-search fit on DTW-matched pairs, ~1 ms) and
  grades as if level: 96–98 % at those angles. HUD shows "CAMERA ROLL n° TILT m°" once it is
  noticeable; the estimate carries across reps. Cost with a level camera: ~2 points of
  diagnosis recall on dev (1 on test).

