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
| 05:53 | 217524b | loop 4: the estimator learns yaw too (camera off to one side: 62.8 → 97.8 % dev, 65.8 → 97.5 % test) | 99.5 / 98.8 | 77.5 / 78.7 | 77.1 / 82.2 | 91.0 / 89.6 |
| 06:02 | 44a9530 | loop 5: name a reversed step that clearly beats the right one (wrong-direction → off-track was the top cell) | 99.5 / 98.8 | 78.7 / 79.9 | 78.1 / 83.3 | 91.4 / 90.0 |
| 06:47 | a45b7be | loop 6: "stopped half way" only after 2.5 × the expert's step time (right → incomplete was the top false alarm) | 99.5 / 98.8 | 79.5 / 82.5 | 78.1 / 83.8 | 92.4 / 90.3 |
| 07:01 | 6547175 | loop 7: a generic tip no longer blocks the long-attempt diagnosis (it fired at ~10 s and the step timed out at 12 s with nothing named) | 99.5 / 98.8 | 83.4 / 85.5 | 81.9 / 85.7 | 93.8 / 91.8 |
| 07:08 | a1a7a4a | loop 8: a tip is no longer dropped when the handedness lead changes on its frame | 99.5 / 98.8 | 84.1 / 84.9 | 82.5 / 85.2 | 94.0 / 92.1 |
| 07:19 | 48808e1 | loop 9: "nearly" needs the right movement to fit well (≤ 0.3), else off-track | 99.5 / 98.8 | 85.1 / 85.1 | 83.3 / 84.7 | 94.3 / 92.4 |
| 07:33 | cab8ee0 | eval set v3: two behaviour/step pairs that cannot be told from not starting dropped (same coach) | 99.3 / 98.7 | 85.6 / 85.6 | 85.1 / 86.7 | 94.3 / 93.2 |
| 07:45 | 7f319e0 | loop 10: with a resting hand in view, the hypothesis whose working hand moves leads (the resting hand was being diagnosed) | 99.3 / 98.7 | 85.1 / 85.1 | 85.3 / 86.9 | 94.2 / 93.3 |
| 08:11 | 788a59f | loop 11: tracking measures landmark jitter live and smooths harder on a noisy camera (2× jitter: grading 95.1 → 99.3 %, false alarms 24 → 1; 3×: 73 → 96 %) | 99.3 / 98.7 | 84.8 / 84.8 | 85.3 / 86.7 | 94.1 / 93.2 |
| 08:28 | 406e52d | loop 12: holding still judged against the measured jitter (2× jitter: recall 77 → 81 % dev, 73 → 80 % test; clean cameras unchanged) | 99.3 / 98.7 | 84.8 / 84.8 | 85.3 / 86.7 | 94.1 / 93.2 |
| 09:05 | 08ef5f2 | loop 13: the coach learns the learner's pace and stretches its timers (1.5× slower learners: false alarms 32 → 20 dev, 29 → 19 test) | 99.3 / 98.5 | 84.8 / 84.8 | 84.5 / 86.2 | 94.0 / 92.7 |
| 09:18 | 0224ed6 | loop 14: the settle wait also stretches with the learner's pace (false alarms at the eval's pace 9 / 6 → 5 / 4; 1.5× slower 20 / 19 → 15 / 13; dev recall −1.2) | 99.3 / 98.5 | 83.6 / 84.4 | 84.5 / 86.6 | 93.9 / 92.8 |
| 09:59 | aacd773 | loop 15: the camera-angle estimator learns from one-hand skills (a resting hand blocked it); tilt 25°: grading 96.6 → 99.3 % dev, 95.8 → 98.5 % test, false alarms 15 / 18 → 8 / 10 | 99.2 / 98.7 | 84.6 / 86.1 | 83.7 / 86.0 | 94.3 / 92.6 |
| 10:09 | 905392c | loop 16: no mistake named before the camera angle is learned (roll 15°: false alarms 20 / 19 → 9 / 7; roll −10° + tilt 15°: 22 / 15 → 11 / 6; level unchanged) | 99.2 / 98.7 | 84.4 / 85.8 | 83.7 / 86.1 | 94.2 / 92.7 |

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
- Loop 4: yaw (camera off to one side) added to the simulator and the estimator: 20° yaw
  failed 56 % of right steps, now 2.3 %. Latency re-profiled with the estimator on: p50 16 ms,
  p95 32 ms (p95 21 ms at 4× CPU throttle), no long tasks.
- Loop 5: wrong-direction → off-track was the largest confusion cell (10 dev, 11 test). The
  reversed-step template explained those attempts far better than the step itself, but a
  runner-up (often "previous") was within the clarity margin. A reversed step that beats the
  right one by ≥ 0.25 is now named. wrong-way recall 64 → 76 % (dev).
- Held-out skill (06:05): added **fold**, a fifth-hour skill nothing was tuned on
  (`EVAL_SPLIT=holdout`): grading 98.3 %, diagnosis R 78.0 / P 84.6, 1 false alarm. Generalises
  like the tuned skills; its weak spots (hand-open recall, a small step 4) are logged in EVAL.md
  and deliberately not tuned on.
- Tried a learned mistake decision (softmax over the template costs, trained on dev): dev R 90 /
  P 94, test 79.5 / 85.5, but the held-out skill fell to 64 / 69 (rules: 78 / 85). Not
  adopted; the held-out skill did its job. Experiment kept in eval/.
- Rod teaching: a curved amber arrow along the protractor from the measured arm to the target
  (`BEND +28°` / `EASE BACK 4°`); the written bend tip follows the live reading and turns into
  "On target: hold it there" once within tolerance (it used to keep "Bend about 45 degrees
  more" while the rod sat at 48°).
- Screenshot pass 2 (10 commits after the first): all 12 scenes re-shot in docs/screenshots/night
  (new: rod-arrow). The most confusing thing found: closing the tab during the demo's rod chapter
  left the rod as the active pack, so the next visit opened on "Rod bend" instead of the knot.
  The demo now keeps the knot stored as active throughout; e2e checks it (40/40).
- Eval now reports *time to tip*: 6.1 s (dev) / 6.4 s (test) median from the start of a wrong
  step to the right mistake named, p90 10 s.
- Screenshot pass 3 (10 commits after pass 2): the most confusing thing left on the coach
  sheet was the second percentage, labelled "Step if ended now", next to "Live match". It is
  now "Step score so far", with a tooltip saying what each number means.
- Screenshot pass 4 (10 commits after pass 3): after a rep, the score panel still showed "Step
  score so far: —" under the rep total; it is now hidden once the rep is complete. Latency
  re-profiled with the jitter meter in tracking: frame → feedback p50 27 ms, p95 28.5 ms;
  main-thread result handling 0.2 ms; no long tasks.
- Screenshot pass 5 (10 commits after pass 4): the stage HUD's handedness read `AUTO…`, which
  looks like clipped text, and then `AUTO→RIGHT`, which reads like a code. It now says
  `CHECKING HANDEDNESS`, then `RIGHT-HANDED` / `LEFT-HANDED` (`(SET)` when chosen by hand).
  A wrapped right-hand HUD line stays right-aligned. All 12 scenes OK.
- 10:19 — all of tonight's stresses at once (1.5× jitter, camera roll 10° + tilt 15°, learners
  1.3× slower): grading 98.2 / 98.0 % (dev / test), diagnosis recall 72.6 / 72.0 %, held-out
  grading 89.5 %. Each stress alone costs ~4 points of recall, together ~12. Logged in EVAL.md
  ("All at once") as the next thing to fix.

