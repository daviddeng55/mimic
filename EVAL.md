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
| `skip` | leaves the step out: goes straight to where the next step ends |
| `repeat-prev` | repeats the previous step's motion |
| `open-hand` | the gripping hand stays flat and open |
| `flip-palm` | one hand turned the wrong way round |
| `freeze-hand` | one hand does its part, the other never moves |
| `wrong-finger` | the wrong fingers (index ↔ pinky, middle ↔ ring) |
| `wave` | something unrelated: open hands waving |

**Ground truth rules.**
- A wrong behaviour is only used on a step if it never comes clearly close to the step's end
  pose: a gap of at least 1.5 in the hand model's own parameters, both where it ends up and
  anywhere on its way that is nearer the step's end than its start. 1 means one hand length of
  travel, 34° of wrist rotation, half a finger curl, or a spread change of 0.8. For example,
  `wrong-finger` is never used on a fist, and `wave` is never used where the step ends in a
  similar open hand. The path matters because a live coach cannot know that a learner passing
  through the end pose will move on, and a learner who does has roughly done the step: on the
  wrap, the next quarter circle from this step's start sweeps within 0.7 hand lengths of where
  this step ends; on the square knot, going back to step 1's start for `repeat-prev` at step 2
  rests in a pose 0.6 from step 2's end (hands apart).
- `mirror-roles` is never used on the first step. In auto handedness it looks exactly like a
  left-hander doing the step right, so no grader can call it.
- Right steps carry human pose error up to the fixture's 0.5 level, clipped at 2σ. That is at
  most about 0.3 hand lengths of position, 14° of wrist rotation and 0.15 of a finger curl,
  well inside the 1.5 gap that wrong steps must exceed.

**Rep profiles.** 35 % of reps are clean (all steps right), 40 % are mixed (1–3 wrong steps)
and 25 % are all wrong (one behaviour throughout, or a random one per step). About 35–40 % of
step attempts are wrong. Each planned wrong step takes exactly one random draw whatever
applies to it, so a change to which mistakes apply to one step does not reshuffle the reps
after it.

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
Generated by `npm run eval` · 2026-12-09 · grader: 4ef00cd

| split | reps | step attempts (right / wrong) | **step accuracy** | balanced | false pass | false fail | rep accuracy | accepted first try | latency median / p90 | mean score right / wrong |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| dev | 240 | 1200 (791 / 409) | **99.2 %** | 99.0 % | 1.5 % (6) | 0.5 % (4) | 99.6 % | 99.2 % | -0.21 s / -0.06 s | 91.9 / 56.2 |
| test | 240 | 1200 (703 / 497) | **98.6 %** | 98.4 % | 2.8 % (14) | 0.4 % (3) | 100.0 % | 99.3 % | -0.23 s / -0.07 s | 91.6 / 54.7 |

Confusion (steps):

| split | right → pass | right → fail | wrong → fail | wrong → pass |
|---|---:|---:|---:|---:|
| dev | 787 | 4 | 403 | 6 |
| test | 700 | 3 | 483 | 14 |

### By behaviour (step accuracy, n)

| behaviour | dev | test |
|---|---:|---:|
| flip-palm | 96.9 % (65) | 96.3 % (54) |
| freeze-hand | 100.0 % (17) | 100.0 % (23) |
| half | 100.0 % (16) | 100.0 % (21) |
| mirror-roles | 100.0 % (5) | 75.0 % (4) |
| open-hand | 100.0 % (58) | 98.7 % (77) |
| repeat-prev | 97.1 % (35) | 100.0 % (21) |
| right | 99.5 % (791) | 99.6 % (703) |
| skip | 90.9 % (22) | 91.4 % (35) |
| static | 100.0 % (69) | 95.7 % (93) |
| wave | 100.0 % (60) | 97.1 % (70) |
| wrong-direction | 100.0 % (50) | 100.0 % (86) |
| wrong-finger | 91.7 % (12) | 92.3 % (13) |

### By skill

| skill | dev | test |
|---|---:|---:|
| hand-signs | 98.3 % (400) | 96.3 % (400) |
| square-knot | 99.3 % (400) | 99.8 % (400) |
| wrap | 100.0 % (400) | 99.8 % (400) |

### By condition

| condition | dev | test |
|---|---:|---:|
| 16:9 camera | 99.1 % (445) | 98.0 % (355) |
| 24 fps | 98.8 % (260) | 97.7 % (215) |
| 30 fps | 99.3 % (570) | 99.0 % (625) |
| 4:3 camera | 98.8 % (500) | 98.9 % (525) |
| calibrated | 98.7 % (600) | 99.0 % (585) |
| expert: knot-b | 99.5 % (200) | — |
| expert: knot-c | — | 99.5 % (200) |
| expert: knot-d | — | 100.0 % (200) |
| expert: knot-shipped | 99.0 % (200) | — |
| expert: signs-a | 99.5 % (200) | — |
| expert: signs-b | 97.0 % (200) | — |
| expert: signs-c | — | 98.5 % (200) |
| expert: signs-d | — | 94.0 % (200) |
| expert: wrap-a | 100.0 % (200) | — |
| expert: wrap-b | 100.0 % (200) | — |
| expert: wrap-c | — | 100.0 % (200) |
| expert: wrap-d | — | 99.5 % (200) |
| left-handed | 100.0 % (190) | 97.1 % (205) |
| not calibrated | 99.7 % (600) | 98.2 % (615) |
| portrait camera | 100.0 % (255) | 98.8 % (320) |
| profile: all-wrong | 97.8 % (225) | 95.6 % (295) |
| profile: clean | 99.8 % (490) | 100.0 % (415) |
| profile: mixed | 99.2 % (485) | 99.2 % (490) |
| right-handed | 99.0 % (1010) | 98.9 % (995) |
| ≤ 20 fps | 99.2 % (370) | 98.3 % (360) |

### Largest error clusters

**dev** (10 errors)

- 2 × hand-signs · step 2 · flip-palm · false pass (dev-hand-signs-039, dev-hand-signs-073)
- 2 × hand-signs · step 4 · skip · false pass (dev-hand-signs-019, dev-hand-signs-073)
- 2 × square-knot · step 4 · right · false fail (dev-square-knot-017, dev-square-knot-052)
- 1 × hand-signs · step 2 · wrong-finger · false pass (dev-hand-signs-027)
- 1 × hand-signs · step 4 · repeat-prev · false pass (dev-hand-signs-051)
- 1 × hand-signs · step 4 · right · false fail (dev-hand-signs-014)
- 1 × square-knot · step 2 · right · false fail (dev-square-knot-054)

**test** (17 errors)

- 3 × hand-signs · step 2 · static · false pass (test-hand-signs-037, test-hand-signs-057, test-hand-signs-061)
- 2 × hand-signs · step 2 · flip-palm · false pass (test-hand-signs-004, test-hand-signs-049)
- 2 × hand-signs · step 4 · skip · false pass (test-hand-signs-017, test-hand-signs-061)
- 2 × hand-signs · step 4 · wave · false pass (test-hand-signs-025, test-hand-signs-075)
- 1 × hand-signs · step 1 · skip · false pass (test-hand-signs-017)
- 1 × hand-signs · step 2 · wrong-finger · false pass (test-hand-signs-017)
- 1 × hand-signs · step 4 · open-hand · false pass (test-hand-signs-049)
- 1 × hand-signs · step 4 · right · false fail (test-hand-signs-030)

<!-- eval:results:end -->

## Log

Every change to the grader or to the eval set, with the eval before and after. Each was
committed separately. Rows 0–4 are on eval set v1; from row 5 on, set v2 (row 5 says what
changed and gives the same grader on both, on identical reps).

| # | change | dev | test |
|---|---|---:|---:|
| 0 | baseline (grader as of `48f7cce`) | 86.7 % | 87.3 % |
| 1 | side stabiliser: continuity may overrule two distinct handedness labels for at most 5 frames, so a label flip while the hands cross no longer becomes a swap for the rest of the rep | 87.6 % | 87.4 % |
| 2 | frame distance: fingers combined by a power-3 mean within a hand, hands and the inter-hand term by a power-4 mean (were a plain mean and an RMS), so one wrong finger or one wrong hand is no longer diluted. Swept on dev: powers (1,2) 87.6 %, (3,2) 90.5 %, (1,4) 90.1 %, (3,4) 92.9 %, (4,4) 93.0 % with the inter weight raised to 1, which gave no gain | 92.9 % | 90.7 % |
| 3 | a step completes only while the learner's current pose matches the expert frame it is aligned to at ≥ 70 % (`endScore`). Progress is relative: a learner who heads somewhere else (the next step, the previous one, a wave) ends up "at the end" of the step because no frame of the step fits better, and the mean cost of the path was diluted by the good start. Swept on dev: 50 → 96.0 %, 60 → 96.8 %, 70 → 97.4 %, 75 → 97.7 %, 80 → 97.3 % (false fails start rising at 80); took 70, the less strict of the two best. Also tried and dropped: a coverage term (power mean over expert frames of the best match each had), best 93.2 % at power 2 without `endScore` and no gain with it | 97.4 % | 95.1 % |
| 4 | auto handedness commits only on clear evidence: on a step the better hypothesis scored ≥ 60 and beat the mirrored one by ≥ 20 points. Until then both engines stay on the same step (when one ends it, the other ends it with the same result) and the next step decides; a rep with no clear step is decided on the totals. The old rule committed at the end of step 1 or after 10 s on any margin, and every wrong decision came from the 10 s cut-off with margins of 1–20 points after a wrong first step. Wrong-handed reps: dev 13 → 5, test 17 → 6. Swept on dev: min score 60/70/75/80 × margin 20/30 all within 97.7–97.8 %; the 10 s mid-step decision kept (only when clear) made no difference and was dropped. What is left is structural: the square knot's steps 3–4 are the mirror image of steps 1–2, so a right-hander repeating step 1's motion at step 3 looks exactly like a left-hander's correct step 3 | 97.8 % | 95.7 % |
| 5 | **eval set v2 (ground truth; the grader is unchanged).** The worst cluster left (skip false passes, 27 on dev + test) was mislabelled. The synthetic `skip` played the next step's keyframes from this step's start, and the next step starts where this one ends, so the learner passed through, or paused at, this step's end on the way. On hand-signs step 1 it rested at a fist with the index finger half bent (gap 0.9) and the coach completed "make a fist"; the rest of the motion then completed step 2 with no attempt of the learner's own. Now `skip` goes straight to the next step's end, and every wrong behaviour must stay ≥ 1.5 from the step's end along its whole path (see the ground truth rules), not only at its end. That drops: skip on knot 4, hand-signs 2 and wrap 1–4; repeat-prev on knot 2–3 and hand-signs 2; open-hand and wave on hand-signs 2–3; wave on wrap 3. The plan sampler now takes one draw per wrong step, which draws a new set of reps. Same grader (`4ef00cd`) on identical reps: v1 labels 97.8 % / 95.6 %, v2 labels 99.2 % / 98.6 % | 99.2 % | 98.6 % |
| — | tried, not adopted: a stricter end-pose check that lets the worst finger decide (finger power 6 or 12 for the end match only). It stops a held fist from completing "point" (test-hand-signs-037/057/061: an uncalibrated learner with 15 % longer fingers, where even the matching fist costs 0.145, so a point costs only 0.20). But dev has no such case and lost one marginal right step (99.2 → 99.1 %), and adopting it on the test split's evidence would be tuning on the held-out set | 99.2 % | 98.6 % |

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
  set, because a human judge would disagree with themselves on those. Nor are mistakes that
  pass close to the step's end pose on their way (set v2), so a grader that accepts a
  near-miss in passing is not penalised here.
- **Rod (angle) steps are not in this eval.** Their grading is a threshold on a measured angle
  and is covered by the A1–A2 tests.
