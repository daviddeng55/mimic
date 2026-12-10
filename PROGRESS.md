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
| 05:05 | next | never grade on bad tracking (needed hand missing / low confidence) | 99.4 / 98.7 | 77.5 / 79.3 | 75.3 / 80.3 | 91.3 / 88.9 |

## Log

- 04:03 Created `feat/mimic-night` from `feat/mimic-v2`; committed the v3 W0–W2 working tree
  (step splitting, scene cuts, expert video). Merged the four branches. Conflicts: auto
  handedness (kept grading-eval's "decide on clear evidence", which also fixes perf-bugs' B5),
  coach.ts (worker hand tracking + latency meter merged with the expert clip/Watch; the worker
  path now respects Watch's pause), phone reconnect + worker start. 295 tests pass.
