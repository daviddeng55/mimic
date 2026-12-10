# Grading eval

How accurately does the live coach grade a step: does it pass the steps a learner did right
and fail the steps they did wrong? This file defines the eval set, the verdict, the metrics,
and keeps the results and the log of changes made to the grader.

Run it with `npm run eval` (about 20 s). It rewrites the results block below and
`eval/results/*.json`. `npm test` runs a smaller subset as a regression guard.

## What is graded

The live coach grades every step of a rep as it happens. A step **passes** when the coach
completed it and its score is at least 60 % (`FAIL_BELOW`). It **fails** when it timed out or
scored below 60 %. This is the app's own definition (`stepFailed` in `src/core/instructor.ts`,
used by the instructor sheet's fail rates). Grading accuracy is the share of step attempts
whose verdict matches the ground truth.

Each attempt goes through the same path as a camera frame on the coach sheet
(`src/pages/coach.ts`, `process()`):

```
landmarks → HandTracking.process (confidence gate, side stabiliser, teleport gate, 1€ filter)
          → HandedCoach.push (auto handedness; expert retargeted to the learner's bones if calibrated)
          → CoachEngine (streaming DTW per step, completion, timeout, score)
```

## The eval set

Everything is synthetic, built from the fixture's hand model (`src/core/fixture.ts`). No
real video is used: see "Limits" below.

### Skills and experts

| skill | hands | steps | what distinguishes the steps |
|---|---|---|---|
| Square knot (the shipped demo) | 2 | cross, tuck, cross back, tuck, pull | both hands' paths, wrist turns, grips |
| Hand signs | 1 | fist, point, V, thumbs up, open with palm turned away | finger shapes, one wrist turn |
| Wrap a cord round a post | 2 | four quarter turns round a post, then pull tight | where the right hand is relative to the left |

Each skill has two expert recordings per split, with different seeds, anatomy and noise. The
expert packs are built the way the extractor builds a real pack: landmarks at 15 fps with
tracking noise, then gap fill, then smoothing, then pause segmentation. The dev split also
uses the shipped square-knot pack itself. The pause segmenter miscounts the hand-signs steps
(finger-only motion), so those packs use the script's step boundaries, padded the way the
segmenter pads.

### The learner (closed loop)

Live grading is interactive, so the learner is too. A simulated learner follows the coach
like a person would:

- it does the current step, then holds the end pose;
- it moves on, after a reaction delay, when the coach moves on;
- it retries the step (same technique, fresh noise) when the coach has not moved on after a
  short wait.

A wrong step therefore gets several chances to be wrongly accepted before it times out, and a
grading mistake on one step affects the next ones, just as it would live.

Every step of every rep is planned as **right** or as one of these **wrong** behaviours.
Each wrong behaviour is a technique error, not sloppiness:

| behaviour | what the learner does |
|---|---|
| `static` | does not perform the step (holds the start pose) |
| `half` | stops part-way |
| `mirror-roles` | the other hand leads (mirror image of the step: left over right instead of right over left) |
| `wrong-direction` | moves the opposite way (position and wrist turn reversed) |
| `skip` | does the next step's motion instead |
| `repeat-prev` | repeats the previous step's motion |
| `open-hand` | the gripping hand stays flat and open |
| `flip-palm` | one hand turned the wrong way round |
| `freeze-hand` | one hand does its part, the other never moves |
| `wrong-finger` | the wrong fingers (index ↔ pinky, middle ↔ ring) |
| `wave` | something unrelated: open hands waving |

**Ground truth rules.**
- A wrong behaviour is only used on a step if its end pose is clearly not the step's end
  pose: a gap of at least 1.5 in the hand model's own parameters. 1 means one hand length of
  travel, 34° of wrist rotation, half a finger curl, or a spread change of 0.8. For example,
  `wrong-finger` is never used on a fist, and `wave` is never used where the step ends in a
  similar open hand.
- `mirror-roles` is never used on the first step. In auto handedness it looks exactly like a
  left-hander doing the step right, so no grader can call it.
- Right steps carry human pose error up to the fixture's 0.5 level, clipped at 2σ. That is at
  most about 0.3 hand lengths of position, 14° of wrist rotation and 0.15 of a finger curl,
  well inside the 1.5 gap that wrong steps must exceed.

**Rep profiles.** 35 % of reps are clean (all steps right), 40 % are mixed (1–3 wrong steps)
and 25 % are all wrong (one behaviour throughout, or a random one per step). About 40 % of
step attempts are wrong.

### Variation in every rep

| | range |
|---|---|
| pace | 0.75–2× the expert's duration, ±10–35 % per movement, a mid-step pause in 15 % of attempts |
| pose error | 0–0.5 (fixture units) |
| reactions | 0.2–0.8 s to start the next step; retries after 1.2–3 s |
| start | hands rise into view from below the frame, then 0.3–2 s before step 1 |
| handedness | 15 % left-handers (mirror image); the coach runs in **auto** handedness, the default |
| anatomy | fingers and thumb 0.88–1.15× the model's length; half the learners calibrate first |
| one-handed skill | the idle hand rests in view in 40 % of reps |
| camera | 4:3 (480 p), 16:9 (720 p), 3:4 and 9:16 phone portrait; 30, 24, 20 or 15 fps with ±25 % frame jitter and up to 5 % dropped frames |
| framing | hands 0.36–1.35× the script's size (portrait stands further back), off-centre |
| landmark noise | 1.2–3.5 % of the hand's size plus a 0.7 px floor; 1.2–2.2× more at the fingertips; 1.5–3× more in depth; slow shape wobble of the finger curls and wrist |
| tracking failures | dropout bursts (up to 3 % of frames, 2–8 frames long); the hidden hand lost 10–50 % of the time while the hands overlap; handedness flips of 1–3 frames (3× more likely in an overlap) and both hands given one label; a mis-tracked finger for 2–6 frames; hands out of frame are not detected |

### Splits

| split | reps | used for |
|---|---|---|
| `dev` | 240 (80 per skill), 1 200 step attempts | finding and fixing failures |
| `test` | 240 (80 per skill), 1 200 step attempts | held out. Different seeds and different expert recordings; only reported |

## Metrics

- **Step accuracy**: correct verdicts divided by step attempts. This is the headline.
- **Balanced accuracy**: 1 − (false pass rate + false fail rate) / 2.
- **False pass**: wrong steps that passed. **False fail**: right steps that failed.
- **Rep accuracy**: a rep is right when every step is right. The coach passes it when every
  step passes.
- **Accepted first try**: right steps the coach accepted on the learner's first attempt.
- **Latency**: time from the end of the learner's first attempt to the coach finishing a right
  step. It is negative when the coach accepts before the movement has fully stopped.

The target is 95 % step accuracy on both splits.

## Results

<!-- eval:results:start -->
Generated by `npm run eval` · 2026-12-09 · grader: c5a2911 + uncommitted changes in src/

| split | reps | step attempts (right / wrong) | **step accuracy** | balanced | false pass | false fail | rep accuracy | accepted first try | latency median / p90 | mean score right / wrong |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| dev | 240 | 1200 (705 / 495) | **87.6 %** | 85.2 % | 28.5 % (141) | 1.1 % (8) | 90.8 % | 98.9 % | -0.27 s / -0.09 s | 92.8 / 66.0 |
| test | 240 | 1200 (720 / 480) | **87.4 %** | 84.9 % | 27.5 % (132) | 2.6 % (19) | 93.3 % | 97.2 % | -0.25 s / -0.09 s | 91.8 / 64.2 |

Confusion (steps):

| split | right → pass | right → fail | wrong → fail | wrong → pass |
|---|---:|---:|---:|---:|
| dev | 697 | 8 | 354 | 141 |
| test | 701 | 19 | 348 | 132 |

### By behaviour (step accuracy, n)

| behaviour | dev | test |
|---|---:|---:|
| flip-palm | 90.7 % (75) | 85.5 % (69) |
| freeze-hand | 100.0 % (5) | 100.0 % (26) |
| half | 86.4 % (22) | 92.6 % (27) |
| mirror-roles | 100.0 % (3) | 83.3 % (6) |
| open-hand | 46.5 % (71) | 56.9 % (58) |
| repeat-prev | 65.6 % (64) | 61.0 % (41) |
| right | 98.9 % (705) | 97.4 % (720) |
| skip | 33.3 % (51) | 17.2 % (58) |
| static | 85.7 % (77) | 91.5 % (59) |
| wave | 78.8 % (80) | 77.1 % (70) |
| wrong-direction | 92.1 % (38) | 91.8 % (61) |
| wrong-finger | 33.3 % (9) | 20.0 % (5) |

### By skill

| skill | dev | test |
|---|---:|---:|
| hand-signs | 83.0 % (400) | 85.8 % (400) |
| square-knot | 91.8 % (400) | 91.3 % (400) |
| wrap | 88.0 % (400) | 85.3 % (400) |

### By condition

| condition | dev | test |
|---|---:|---:|
| 16:9 camera | 85.8 % (480) | 90.6 % (340) |
| 24 fps | 87.6 % (145) | 90.2 % (205) |
| 30 fps | 87.5 % (655) | 86.7 % (640) |
| 4:3 camera | 88.7 % (435) | 87.5 % (550) |
| calibrated | 87.3 % (630) | 85.3 % (605) |
| expert: knot-b | 88.0 % (200) | — |
| expert: knot-c | — | 91.5 % (200) |
| expert: knot-d | — | 91.0 % (200) |
| expert: knot-shipped | 95.5 % (200) | — |
| expert: signs-a | 85.0 % (200) | — |
| expert: signs-b | 81.0 % (200) | — |
| expert: signs-c | — | 89.0 % (200) |
| expert: signs-d | — | 82.5 % (200) |
| expert: wrap-a | 84.5 % (200) | — |
| expert: wrap-b | 91.5 % (200) | — |
| expert: wrap-c | — | 83.5 % (200) |
| expert: wrap-d | — | 87.0 % (200) |
| left-handed | 91.7 % (145) | 88.0 % (175) |
| not calibrated | 87.9 % (570) | 89.6 % (595) |
| portrait camera | 88.8 % (285) | 83.9 % (310) |
| profile: all-wrong | 73.8 % (290) | 71.0 % (290) |
| profile: clean | 100.0 % (400) | 98.8 % (405) |
| profile: mixed | 85.7 % (510) | 87.7 % (505) |
| right-handed | 87.0 % (1055) | 87.3 % (1025) |
| ≤ 20 fps | 87.8 % (400) | 87.0 % (355) |

### Largest error clusters

**dev** (149 errors)

- 10 × hand-signs · step 2 · repeat-prev · false pass (dev-hand-signs-002, dev-hand-signs-003, dev-hand-signs-015, dev-hand-signs-027, …)
- 8 × hand-signs · step 3 · repeat-prev · false pass (dev-hand-signs-002, dev-hand-signs-004, dev-hand-signs-006, dev-hand-signs-027, …)
- 7 × wrap · step 1 · open-hand · false pass (dev-wrap-001, dev-wrap-018, dev-wrap-026, dev-wrap-035, …)
- 6 × hand-signs · step 3 · open-hand · false pass (dev-hand-signs-014, dev-hand-signs-020, dev-hand-signs-038, dev-hand-signs-054, …)
- 6 × square-knot · step 1 · open-hand · false pass (dev-square-knot-004, dev-square-knot-011, dev-square-knot-015, dev-square-knot-042, …)
- 6 × wrap · step 1 · skip · false pass (dev-wrap-003, dev-wrap-032, dev-wrap-041, dev-wrap-054, …)
- 6 × wrap · step 2 · skip · false pass (dev-wrap-032, dev-wrap-044, dev-wrap-054, dev-wrap-058, …)
- 5 × hand-signs · step 1 · skip · false pass (dev-hand-signs-003, dev-hand-signs-023, dev-hand-signs-036, dev-hand-signs-064, …)

**test** (151 errors)

- 11 × wrap · step 1 · skip · false pass (test-wrap-003, test-wrap-004, test-wrap-013, test-wrap-022, …)
- 8 × hand-signs · step 1 · skip · false pass (test-hand-signs-004, test-hand-signs-032, test-hand-signs-045, test-hand-signs-051, …)
- 7 × wrap · step 2 · skip · false pass (test-wrap-029, test-wrap-038, test-wrap-041, test-wrap-044, …)
- 6 × hand-signs · step 5 · wave · false pass (test-hand-signs-007, test-hand-signs-008, test-hand-signs-017, test-hand-signs-025, …)
- 6 × wrap · step 4 · skip · false pass (test-wrap-010, test-wrap-029, test-wrap-038, test-wrap-044, …)
- 5 × hand-signs · step 2 · skip · false pass (test-hand-signs-035, test-hand-signs-039, test-hand-signs-044, test-hand-signs-046, …)
- 5 × hand-signs · step 3 · repeat-prev · false pass (test-hand-signs-009, test-hand-signs-044, test-hand-signs-051, test-hand-signs-055, …)
- 5 × square-knot · step 3 · right · false fail (test-square-knot-028, test-square-knot-029, test-square-knot-056, test-square-knot-061, …)

<!-- eval:results:end -->

## Log

Every change to the grader, with the eval before and after. Each was committed separately.

| # | change | dev | test |
|---|---|---:|---:|
| 0 | baseline (grader as of `48f7cce`) | 86.7 % | 87.3 % |
| 1 | side stabiliser: continuity may overrule two distinct handedness labels for at most 5 frames, so a label flip while the hands cross no longer becomes a swap for the rest of the rep | 87.6 % | 87.4 % |

### Baseline findings

Traced attempt by attempt (`EVAL_TRACE=<id> npm run eval -- trace`):

1. **One wrong finger or one wrong hand is diluted.** The frame distance averages 20 joint
   positions and 15 flexion angles per hand, then takes an RMS over the hands. A fist where
   the expert points costs about 0.13 (a 90 % match). A flat hand where the expert pinches
   costs about 0.15 (86 %).
2. **Part of a movement can pass.** The step score is the mean cost over the alignment, and
   alignment may begin anywhere. A learner who only makes half the movement, or makes the
   next step's movement, matches enough of the expert's frames to score in the 60s–90s, and
   the step completes.
3. **Auto handedness commits after a botched first step.** It compares the two hypotheses on
   step 1 only. When step 1 is wrong, it picks the mirror image about half the time, and every
   later (right) step is then graded against the wrong hand.
4. **The side stabiliser locks in swapped hands.** It trusts wrist continuity over MediaPipe's
   labels whenever they disagree "clearly". A 1–3 frame label flip while the hands cross
   becomes a swap that lasts until the end of the rep (97–174 frames in 4 of 40 knot reps).
   The live score drops to about 7 % while the learner does the step right.

## Limits

- **Synthetic hands.** The hand model, the MediaPipe-like noise and the tracking failures are
  models. Real MediaPipe output on a real person (rope in hand, motion blur, unusual light)
  will differ. The eval measures the grading logic under realistic conditions. It does not
  measure MediaPipe itself.
- **Ground truth by construction.** "Wrong" means a technique error defined in the hand
  model's parameters. Sloppy-but-correct performances (pose error above 0.5) are not in the
  set, because a human judge would disagree with themselves on those.
- **Rod (angle) steps are not in this eval.** Their grading is a threshold on a measured angle
  and is covered by the A1–A2 tests.
