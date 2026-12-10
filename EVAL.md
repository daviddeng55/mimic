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
- (v3) A wrong behaviour other than `static` must also, somewhere on its path, be clearly away
  from standing still at the step's start (gap ≥ 1). Otherwise it looks the same as not
  starting and no coach can name it. This drops `open-hand` on hand-signs step 1 ("make a
  fist" starts from an open hand: gap 0.5) and `skip` on square-knot step 1 (the next step
  ends 0.62 from this one's start). Nothing on the held-out skill is affected.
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

### Diagnosis metrics (what was wrong)

Grading says *whether* a step was right. The coach must also say *what* was wrong. When an
attempt stops without completing (the learner holds still for 1.2 s after moving, or does
nothing for max(4 s, 2× the step)), the coach names one mistake (`src/core/mistakes.ts`) and
speaks one tip for it. Each mistake corresponds to one simulated behaviour:

| behaviour | mistake the coach should name | tip (example) |
|---|---|---|
| `static` | not-started | "Start the move: Cross right over left. Follow the ghost." |
| `half` | incomplete | "Keep going: finish the move all the way to the ghost's end pose." |
| `wrong-direction` | wrong-way | "Other way: turn and move the opposite direction, like the ghost." |
| `skip` | ahead | "That's the next step. First: Tuck the end under." |
| `repeat-prev` | previous | "That's the step before again. Now: …" |
| `mirror-roles` | swapped-roles | "Swap roles: your right hand leads this step." |
| `open-hand` | hand-open | "Close your left hand: grip like the ghost." |
| `flip-palm` | palm-flipped | "Turn your right hand over: palm the other way." |
| `freeze-hand` | hand-still | "Move your left hand too: follow the ghost with it." |
| `wrong-finger` | wrong-fingers | "Wrong fingers: bend your right index, like the ghost." |
| `wave` | off-track | "That's not this step. Watch the ghost do …, then copy it." |

How the mistake is named: every mistake is a **counterfactual built from the expert's own
frames** for the step (the start pose held; the first half; each hand's rotation and the
hands' relative movement reversed; the next step's end; the previous step; the mirror image;
one hand opened flat, turned over, or held still; index ↔ pinky and middle ↔ ring). The
learner's attempt is aligned to each by subsequence DTW (the template in full, ending at the
learner's current frame). The cheapest one names the mistake. If none is close (and none is
clearly better than the rest), the attempt is off-track. If the expert's own step is cheapest,
the tip is a posture detail (*refine*: "Bend your left index more."). No training data: it
works the same for any skill learned from one video.

- **Recall** per mistake: wrong steps of that behaviour where the *first* mistake named was
  the right one. A wrong step that was never diagnosed (e.g. it was falsely passed) is a miss.
- **Precision** per mistake: of the steps where that mistake was named first, the share where
  it was the learner's behaviour (right steps included, so false alarms count against it).
- **False alarms**: right steps where the coach named any mistake.
- **Coach accuracy**: steps handled right end to end: graded right *and* (wrong steps) the
  right mistake named first, or (right steps) no mistake named.

## Results

<!-- eval:results:start -->
Generated by `npm run eval` · 2026-12-10 · grader: 762e22c + uncommitted changes in src/

| split | reps | step attempts (right / wrong) | **step accuracy** | balanced | false pass | false fail | rep accuracy | accepted first try | latency median / p90 | mean score right / wrong |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| dev | 240 | 1200 (791 / 409) | **99.2 %** | 98.8 % | 2.2 % (9) | 0.1 % (1) | 100.0 % | 99.4 % | -0.20 s / 0.00 s | 91.9 / 56.7 |
| test | 240 | 1200 (703 / 497) | **98.7 %** | 98.5 % | 2.6 % (13) | 0.4 % (3) | 100.0 % | 98.4 % | -0.23 s / -0.03 s | 91.5 / 55.4 |

Confusion (steps):

| split | right → pass | right → fail | wrong → fail | wrong → pass |
|---|---:|---:|---:|---:|
| dev | 790 | 1 | 400 | 9 |
| test | 700 | 3 | 484 | 13 |

### Diagnosis: did the coach name the right mistake?

The first mistake the coach names during a step (spoken, with an arrow on the ghost), against the behaviour the learner was given. A right step should get no mistake named (a posture tip, *refine*, is not a mistake). **Coach accuracy** counts a step as handled when it was graded right *and* (wrong steps) the right mistake was named first or (right steps) no mistake was named.

| split | wrong steps | **mistake named right (recall)** | precision | false alarms on right steps | **coach accuracy** | time to tip (median / p90) | right steps that heard any tip |
|---|---:|---:|---:|---:|---:|---:|---:|
| dev | 409 | **84.4 %** (345) | 85.8 % | 0.6 % (5) | **94.2 %** | 5.6 s / 10.1 s | 2.5 % (20) |
| test | 497 | **83.7 %** (416) | 86.1 % | 0.6 % (4) | **92.7 %** | 5.5 s / 10.0 s | 3.0 % (21) |

*Time to tip*: seconds from the start of a wrong step to the coach naming the mistake (steps where it was named right). *Right steps that heard any tip*: steps done right during which the coach said anything at all, a named mistake or a generic "match the ghost" tip (it should stay quiet).

| mistake (behaviour) | dev precision | dev recall | test precision | test recall |
|---|---:|---:|---:|---:|
| not-started (static) | 90.3 % (56/62) | 80.0 % (56/70) | 92.5 % (74/80) | 74.7 % (74/99) |
| incomplete (half) | 66.7 % (16/24) | 100.0 % (16/16) | 75.0 % (18/24) | 85.7 % (18/21) |
| wrong-way (wrong-direction) | 85.1 % (40/47) | 81.6 % (40/49) | 98.6 % (72/73) | 87.8 % (72/82) |
| ahead (skip) | 78.6 % (11/14) | 55.0 % (11/20) | 83.3 % (25/30) | 71.4 % (25/35) |
| previous (repeat-prev) | 72.2 % (26/36) | 74.3 % (26/35) | 45.9 % (17/37) | 81.0 % (17/21) |
| swapped-roles (mirror-roles) | 80.0 % (4/5) | 80.0 % (4/5) | 60.0 % (3/5) | 75.0 % (3/4) |
| hand-open (open-hand) | 96.5 % (55/57) | 98.2 % (55/56) | 97.1 % (67/69) | 97.1 % (67/69) |
| palm-flipped (flip-palm) | 95.3 % (61/64) | 92.4 % (61/66) | 98.1 % (51/52) | 87.9 % (51/58) |
| hand-still (freeze-hand) | 77.3 % (17/22) | 100.0 % (17/17) | 74.1 % (20/27) | 90.9 % (20/22) |
| wrong-fingers (wrong-finger) | 90.0 % (9/10) | 75.0 % (9/12) | 100.0 % (10/10) | 76.9 % (10/13) |
| off-track (wave) | 82.0 % (50/61) | 79.4 % (50/63) | 77.6 % (59/76) | 80.8 % (59/73) |

Confusion, **dev** (rows: behaviour; columns: first mistake named; — = none):

| behaviour | ahead | hand-open | hand-still | incomplete | not-started | off-track | palm-flipped | previous | refine | swapped-roles | wrong-fingers | wrong-way | — |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| flip-palm |  |  |  |  |  |  | 61 |  |  |  |  | 2 | 3 |
| freeze-hand |  |  | 17 |  |  |  |  |  |  |  |  |  |  |
| half |  |  |  | 16 |  |  |  |  |  |  |  |  |  |
| mirror-roles |  |  |  |  |  | 1 |  |  |  | 4 |  |  |  |
| open-hand |  | 55 | 1 |  |  |  |  |  |  |  |  |  |  |
| repeat-prev |  |  |  | 1 | 3 | 1 | 1 | 26 |  | 1 |  |  | 2 |
| right |  |  |  |  |  | 2 | 1 | 1 | 5 |  | 1 |  | 781 |
| skip | 11 |  |  | 2 | 3 |  |  |  |  |  |  | 2 | 2 |
| static | 1 | 1 |  | 4 | 56 |  |  | 6 | 1 |  |  | 1 |  |
| wave | 1 | 1 | 3 | 1 |  | 50 | 1 | 2 | 1 |  |  | 2 | 1 |
| wrong-direction | 1 |  | 1 |  |  | 7 |  |  |  |  |  | 40 |  |
| wrong-finger |  |  |  |  |  |  |  | 1 |  |  | 9 |  | 2 |

Confusion, **test** (rows: behaviour; columns: first mistake named; — = none):

| behaviour | ahead | hand-open | hand-still | incomplete | not-started | off-track | palm-flipped | previous | refine | swapped-roles | wrong-fingers | wrong-way | — |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| flip-palm |  |  |  |  |  | 5 | 51 |  |  |  |  |  | 2 |
| freeze-hand | 1 |  | 20 | 1 |  |  |  |  |  |  |  |  |  |
| half |  |  | 2 | 18 |  |  |  |  | 1 |  |  |  |  |
| mirror-roles |  |  |  |  |  |  | 1 |  |  | 3 |  |  |  |
| open-hand |  | 67 |  |  |  |  |  |  |  | 1 |  |  | 1 |
| repeat-prev |  |  |  |  | 4 |  |  | 17 |  |  |  |  |  |
| right |  |  | 1 |  |  | 2 |  |  | 3 | 1 |  |  | 696 |
| skip | 25 |  |  |  | 2 | 4 |  | 1 |  |  |  |  | 3 |
| static | 1 |  | 1 | 2 | 74 | 2 |  | 14 | 1 |  |  |  | 4 |
| wave | 1 | 2 | 3 | 2 |  | 59 |  | 2 |  |  |  | 1 | 3 |
| wrong-direction | 2 |  |  |  |  | 4 |  | 2 |  |  |  | 72 | 2 |
| wrong-finger |  |  |  | 1 |  |  |  | 1 |  |  | 10 |  | 1 |

### By behaviour (step accuracy, n)

| behaviour | dev | test |
|---|---:|---:|
| flip-palm | 95.5 % (66) | 98.3 % (58) |
| freeze-hand | 100.0 % (17) | 100.0 % (22) |
| half | 100.0 % (16) | 100.0 % (21) |
| mirror-roles | 100.0 % (5) | 100.0 % (4) |
| open-hand | 100.0 % (56) | 98.6 % (69) |
| repeat-prev | 97.1 % (35) | 100.0 % (21) |
| right | 99.9 % (791) | 99.6 % (703) |
| skip | 95.0 % (20) | 91.4 % (35) |
| static | 98.6 % (70) | 96.0 % (99) |
| wave | 98.4 % (63) | 97.3 % (73) |
| wrong-direction | 100.0 % (49) | 98.8 % (82) |
| wrong-finger | 83.3 % (12) | 92.3 % (13) |

### By skill

| skill | dev | test |
|---|---:|---:|
| hand-signs | 97.5 % (400) | 96.3 % (400) |
| square-knot | 100.0 % (400) | 100.0 % (400) |
| wrap | 100.0 % (400) | 99.8 % (400) |

### By condition

| condition | dev | test |
|---|---:|---:|
| 16:9 camera | 99.1 % (445) | 97.7 % (355) |
| 24 fps | 98.1 % (260) | 98.1 % (215) |
| 30 fps | 99.3 % (570) | 98.7 % (625) |
| 4:3 camera | 98.8 % (500) | 99.0 % (525) |
| calibrated | 98.8 % (600) | 99.5 % (585) |
| expert: knot-b | 100.0 % (200) | — |
| expert: knot-c | — | 100.0 % (200) |
| expert: knot-d | — | 100.0 % (200) |
| expert: knot-shipped | 100.0 % (200) | — |
| expert: signs-a | 98.5 % (200) | — |
| expert: signs-b | 96.5 % (200) | — |
| expert: signs-c | — | 98.0 % (200) |
| expert: signs-d | — | 94.5 % (200) |
| expert: wrap-a | 100.0 % (200) | — |
| expert: wrap-b | 100.0 % (200) | — |
| expert: wrap-c | — | 99.5 % (200) |
| expert: wrap-d | — | 100.0 % (200) |
| left-handed | 99.5 % (190) | 97.6 % (205) |
| not calibrated | 99.5 % (600) | 97.9 % (615) |
| portrait camera | 100.0 % (255) | 99.1 % (320) |
| profile: all-wrong | 97.3 % (225) | 95.9 % (295) |
| profile: clean | 100.0 % (490) | 100.0 % (415) |
| profile: mixed | 99.2 % (485) | 99.2 % (490) |
| right-handed | 99.1 % (1010) | 98.9 % (995) |
| ≤ 20 fps | 99.7 % (370) | 98.9 % (360) |

### Largest error clusters

**dev** (10 errors)

- 3 × hand-signs · step 2 · flip-palm · false pass (dev-hand-signs-029, dev-hand-signs-039, dev-hand-signs-073)
- 2 × hand-signs · step 2 · wrong-finger · false pass (dev-hand-signs-019, dev-hand-signs-027)
- 1 × hand-signs · step 2 · right · false fail (dev-hand-signs-014)
- 1 × hand-signs · step 2 · static · false pass (dev-hand-signs-034)
- 1 × hand-signs · step 4 · repeat-prev · false pass (dev-hand-signs-051)
- 1 × hand-signs · step 4 · skip · false pass (dev-hand-signs-073)
- 1 × hand-signs · step 4 · wave · false pass (dev-hand-signs-028)

**test** (16 errors)

- 3 × hand-signs · step 2 · static · false pass (test-hand-signs-057, test-hand-signs-059, test-hand-signs-061)
- 2 × hand-signs · step 4 · skip · false pass (test-hand-signs-017, test-hand-signs-061)
- 2 × hand-signs · step 4 · wave · false pass (test-hand-signs-025, test-hand-signs-075)
- 1 × hand-signs · step 1 · skip · false pass (test-hand-signs-054)
- 1 × hand-signs · step 2 · flip-palm · false pass (test-hand-signs-004)
- 1 × hand-signs · step 2 · wrong-finger · false pass (test-hand-signs-017)
- 1 × hand-signs · step 4 · open-hand · false pass (test-hand-signs-049)
- 1 × hand-signs · step 4 · right · false fail (test-hand-signs-042)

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
| 6 | **eval set v3 (ground truth; nothing in the coach changed).** Open-hand on hand-signs "make a fist" was named *not-started* or *incomplete* 0 + 9 times (dev + test): the hand that should close stays open, which is what not starting looks like, since the step starts from an open hand. A new rule (see the ground truth rules) drops the two behaviour/step pairs that never clearly leave the start pose. The plan sampler draws a new set of reps. Same coach (`fcfe3ee`): grading v2 99.5 % / 98.8 %, v3 99.3 % / 98.7 %; diagnosis recall v2 85.1 % / 83.3 %, v3 85.6 % / 85.1 % | 99.3 % | 98.7 % |
| — | tried, not adopted: a stricter end-pose check that lets the worst finger decide (finger power 6 or 12 for the end match only). It stops a held fist from completing "point" (test-hand-signs-037/057/061: an uncalibrated learner with 15 % longer fingers, where even the matching fist costs 0.145, so a point costs only 0.20). But dev has no such case and lost one marginal right step (99.2 → 99.1 %), and adopting it on the test split's evidence would be tuning on the held-out set | 99.2 % | 98.6 % |

### Diagnosis log

| # | change | dev recall / precision | test recall / precision |
|---|---|---:|---:|
| D0 | first version: templates + diagnose when still 0.5 s (0.2 s windows) | 48.4 % / 25.6 % (382 false alarms) | — |
| D1 | "still" compares 0.25 s windows half a second apart (slow movement is not still); settle 1.3 s; "not started" only after max(4 s, 2× step) with no movement; long-attempt fallback 10 s | 69.9 % / 74.1 % (8) | — |
| D2 | settle 1.2 s; "previous" wins a near tie (≤ 0.02) with "not started" (a repeat of the previous step ends at this step's start pose) | 73.8 % / 75.9 % (10) | — |
| D3 | off-track at template cost > 0.4 (was 0.5), checked before *refine*; a mistake that beats every other template by ≥ 0.15 (cost ≤ 0.65) is named even above 0.4 | 78.2 % / 79.2 % (11) | 76.7 % / 81.2 % (6) |
| D4 | never grade on bad tracking: frames where a hand the step needs is missing beyond the 0.4 s hold, or detected below 0.6 confidence, are not matched, scored or diagnosed (time still runs). Grading dev 99.3 → 99.4 %. Ungraded frames still count in the attempt's history, so a mistake is named once tracking is back | 77.5 % / 79.3 % (12) | 75.3 % / 80.3 % (7) |
| D5 | "previous" needs movement late in the attempt: if the second half of the window strays from the last frame by less than 0.3 × the previous step's own range, the only movement was the tail of the previous step, so the learner has **not started** (static learners were named "previous" 16× on dev) | 79.5 % / 81.3 % (12) | 77.3 % / 82.6 % (7) |
| D6 | a learner who never held still for the whole attempt (diagnosed on the long timer) is not called **not started**: the start-pose template only matched the moments they passed back through it (wrong-direction learners going back and forth were named "not started" 7× on dev, 8× on test) | 80.2 % / 82.0 % (12) | 78.3 % / 83.7 % (7) |
| D7 | camera-angle estimator on (see *Camera angle* below): with a level camera it costs a little diagnosis, because a learner's own consistent wrist turn is partly read as camera | 78.2 % / 80.0 % (14) | 77.5 % / 82.3 % (8) |
| D8 | the estimator also learns yaw (a camera off to one side) | 77.5 % / 78.7 % (16) | 77.1 % / 82.2 % (8) |
| D9 | a reversed step is named even when another template is nearly as cheap, if it costs ≤ 0.6 and beats the step done right by ≥ 0.25 (wrong-direction learners were called off-track 10× on dev, 11× on test) | 78.7 % / 79.9 % (16) | 78.1 % / 83.3 % (8) |
| D10 | "you stopped half way" waits until the learner has spent 2.5 × the expert's time on the step (correct learners pausing mid-move 2 s in were told they stopped half way: 9 of 16 dev false alarms). Swept 1.2 / 1.5 / 2 / 2.5 / 3 / 4 × → FA 16 / 15 / 10 / 7 / 7 / 7; held-out skill unchanged (78.0 / 84.6, 1 FA) | 79.5 % / 82.5 % (7) | 78.1 % / 83.8 % (5) |
| D11 | **a generic tip no longer locks out naming the mistake.** The low-score tip ("close your right grip") fired ~2.5 s and again ~9.5–10 s into a wrong step; every tip held diagnosis back 2.5 s, so the 10 s long-attempt diagnosis was blocked until the 12 s step timeout: the step ended with no mistake named (open-hand, wave, wrong-direction, 18 of the dev + test "—" cells). Now only a named mistake holds the next one back 2.5 s; a generic tip, 1 s (swept 0 / 0.5 / 1 / 2.5 s on dev: 82.4 / 82.6 / 83.4 / 79.5 %). Time to tip 6.2 → 5.4 s. Held-out skill: R 78.0 → 80.1 %, P 84.6 → 83.1 %, 1 FA, tip 6.1 → 4.8 s | 83.4 % / 85.5 % (7) | 81.9 % / 85.7 % (5) |
| D12 | **tips survive a change of lead between the two handedness hypotheses.** While the coach is still deciding whether the learner mirrors the expert, both engines run and only the leader's tips are spoken, but a tip was dropped whenever the lead changed on that very frame. Both engines had used up that diagnosis, so the mistake was never named (traced on dev-square-knot-021: "off-track" diagnosed at 10.1 s by both engines, nothing reached the learner). Now the tip of whichever hypothesis leads after the frame is spoken. Held-out skill: R 80.9 / P 83.8, 1 FA | 84.1 % / 84.9 % (7) | 82.5 % / 85.2 % (5) |
| D13 | "nearly, a detail is off" only while the right movement explains the attempt well (template cost ≤ 0.3); above that, with no mistake clearly better, it is off-track. Correct steps called *refine* cost 0.08–0.26, while wrong ones only just fit (0.33–0.40: wave from an open hand on "make a fist" matches the start of the right movement). Flat from 0.28 to 0.33; held-out unchanged | 85.1 % / 85.1 % (7) | 83.3 % / 84.7 % (5) |
| D14 | eval set v3 (grading log 6): drops two behaviour/step pairs that look the same as not starting (open-hand on "make a fist", skip on knot step 1). Same coach. Also tried, not adopted: a smaller gap for naming a reversed step (0.25 → 0.15 / 0.1: dev +0.5 / +0.7 points, test −0.2) | 85.6 % / 85.6 % (8) | 85.1 % / 86.7 % (5) |
| D15 | **with the other hand resting in view, diagnose the hand that moves.** Until the coach has decided whether the learner mirrors the expert, two hypotheses run and the leader (lower live cost) speaks. With a one-hand skill and the other hand resting in view, the mirrored hypothesis follows the resting hand. During a wrong attempt (palm flipped) a still hand can fit better than the moving one, so the resting hand was diagnosed: *off-track* with the palm-flip template at 0.65, against 0.12 for the real hand (all 4 test flip-palm → off-track cells had a resting hand). Now a hypothesis whose working hand has moved ≥ 0.5 × the expert's move beats one whose working hand has moved < 0.25 ×. On the eval it fixes 3 steps and changes 4 *wave* on "make a fist" from off-track to hand-open / wrong-way: those were right by accident, diagnosed on the resting hand. Net dev −0.5, test +0.2 points; held-out unchanged. Kept because diagnosing the resting hand is wrong, and a resting hand in view is common on a real webcam | 85.1 % / 85.1 % (8) | 85.3 % / 86.9 % (5) |
| D16 | **adaptive smoothing for noisy cameras** (see "Noisy camera"): on the eval's own cameras one dev step changes (84.8 %) and test gains a false alarm (6); at 2× jitter recall goes 71.1 → 77.0 % (dev), 67.6 → 72.6 % (test), and false alarms 24 → 1, 13 → 4 | 84.8 % / 84.8 % (8) | 85.3 % / 86.7 % (6) |
| D17 | **holding still is judged against the measured jitter** (max(0.12, 0.55 × jitter) between 0.25 s windows; the tracker's jitter now travels with each frame). On the eval's cameras nothing changes; at 2× jitter recall goes 77.0 → 80.9 % (dev), 72.6 → 80.1 % (test), with false alarms 1 → 5, 4 → 6 (0.65 × gave 82.6 / 81.3 % with 13 / 11 false alarms); at 3× it goes 66.0 → 79.0 %, 60.8 → 77.7 % | 84.8 % / 84.8 % (8) | 85.3 % / 86.7 % (6) |
| D18 | **learned pace** (see "Slow learners"): the diagnosis timers and the step timeout stretch with how much slower than the expert the learner works. With learners 1.5× slower, false alarms 32 → 20 (dev), 29 → 19 (test). At the eval's pace: dev unchanged, test recall 85.3 → 84.5 %, step accuracy 98.7 → 98.5 % (a longer timeout lets two wrong steps through). Held-out: 80.9 % / 84.4 %, 0 false alarms | 84.8 % / 84.8 % (9) | 84.5 % / 86.2 % (6) |
| D19 | **the settle wait stretches with pace too** (1.2 s × pace before a learner who stopped moving is diagnosed; this change landed in commit 0224ed6). Most of the false alarms left with slow learners fired on the settled trigger 2–5 s into the step, when a slow beginner paused mid-move. Learners 1.5× slower: false alarms 20 → 15 (dev), 19 → 13 (test). At the eval's pace: false alarms 9 → 5, 6 → 4; dev recall 84.8 → 83.6 % (5 steps), test unchanged; coach accuracy 94.0 → 93.9 %, 92.7 → 92.8 %. Held-out: 80.1 % / 83.7 %, 0 false alarms (1.5× slower: 1, was 5) | 83.6 % / 84.4 % (5) | 84.5 % / 86.6 % (4) |
| D20 | **the camera-angle estimator learns from one-hand skills** (`core/view.ts`). It only took (learner, expert) frame pairs where both showed exactly the same hands. On `hand-signs` the learner's other hand rests in view, so it never got a pair: 177 of 966 diagnoses under a 15° roll came with no fit at all. Now a pair needs only the expert's hands, and a resting extra hand is ignored, as the distance ignores it. One hand constrains the turn less: a flipped palm can pass for a turned camera. So the gain needed to turn goes 8 → 15 % (12 %: level recall 83.1 / 82.5 %; 20 %: tilt 25° false alarms 19 / 14). Tilt 25°: step accuracy 96.6 → 99.3 % (dev), 95.8 → 98.5 % (test), false alarms 15 → 8, 18 → 10. Level camera: dev recall 83.6 → 84.6 %, test 84.5 → 83.7 %, coach accuracy 93.9 → 94.3 %, 92.8 → 92.6 %. Held-out: 81.6 % / 85.2 %, 0 false alarms. Also tried re-correcting the stored attempt with the latest estimate before diagnosing: no gain | 84.6 % / 86.1 % (5) | 83.7 % / 86.0 % (5) |
| D21 | **no mistake named before the camera angle is learned**: through a 15° roll, 36 of 42 false alarms were on steps 1–2, mostly with the estimator not fitted yet (estimate still 0°). Now diagnosis waits for 4 fits (or 8 s into the step). Roll 15°: false alarms 20 → 9 (dev), 19 → 7 (test), recall 82.2 → 84.1 %, 80.7 → 80.9 %. Roll −10° + tilt 15°: 22 → 11, 15 → 6. Level camera: dev 84.6 → 84.4 % (1 step), test unchanged, time to tip unchanged (5.6 s) | 84.4 % / 85.8 % (5) | 83.7 % / 86.1 % (4) |
| — | tried, not adopted (after D12): two cues for the largest cell left, *static* named *previous* (13 on test). (a) "went back to the previous step's start": static learners named previous got within 0.22 × the previous step's reach of its start (median), the same as real repeats (0.20). (b) "share of the attempt away from where it ended": 0.27 vs 0.42 on test, but dev overlaps (0.40 vs 0.52). 13 of the 19 cases follow a step the learner also did not do: they catch up by making the previous step's movement (0.6 s) and then stand, which is what a repeat of the previous step looks like. The labels stay as they are, and the ambiguity is counted against the coach | — | — |
| — | tried, not adopted (after D10): faster tips from shorter waits. Settle 1.2 → 0.9 / 0.7 s: time to tip 6.2 → 5.7 / 5.3 s (dev), recall 79.5 → 80.2 / 79.0 %, but false alarms 7 → 15 / 24 (test 5 → 11 / 17). Idle 4 s / 2× → 3 s / 1.5×: test recall 78.1 → 77.1 %, false alarms 5 → 10. Also tried a "back and forth" cue for waving (path travelled ÷ furthest reach): wave p50 4.5 vs 3.6–5.1 for the other mistakes and 4.5 for correct steps, so no signal over tracking noise | 80.2 % / 81.2 % (15) at 0.9 s | 79.1 % / 83.3 % (11) at 0.9 s |
| — | tried, not adopted: name mistakes sooner for learners who keep moving (fallback timer 10 s → 7 / 5 / 4 s). Time to tip 6.1 → 5.9 / 5.0 / 4.0 s, but recall 78.7 → 75.3 / 73.6 / 69.9 % and false alarms 16 → 17 / 35 / 67. Most of the wait is the move itself plus 1.2 s of stillness: a wrong move can only be named once it is done | 75.3 % / 74.9 % (17) at 7 s | 73.4 % / 75.4 % (12) at 7 s |
| — | tried, not adopted: a **learned decision** (softmax regression over the template costs and movement cues, trained on dev's diagnoses; `eval/train.eval.ts`). Dev R 90.2 / P 94.1, test 79.5 / 85.5, but the **held-out skill fell to 63.8 / 68.7** (rules: 78.0 / 84.6). With three training skills it learns their cost scales; scale-free features did no better (holdout 54–60 %). Kept in `eval/` for when there is real, varied data | 90.2 % / 94.1 % (4) | 79.5 % / 85.5 % (7) |
| — | tried, not adopted: leave the first 0.3–1 s of a step out of the diagnosis (the tail of the previous step): dev unchanged (78.0–78.7 % recall), test +1.6 at 1 s; not adopted, since only the test split moved | 78.7 % / 80.1 % (14) at 1 s | 79.7 % / 84.8 % (9) at 1 s |
| — | tried, not adopted: also diagnose after 0.6–0.9 s of stillness while the live match is low. +0.5–0.8 recall, +4–8 false alarms | 79.0 % / 79.2 % (15) | — |

### Held-out skill

"Any skill learned from one expert video" is only a claim until a skill nothing was tuned on
is tried. `EVAL_SPLIT=holdout npm run eval` runs **fold** (two hands fold a cloth: pinch the
near corners, lift them together, fold over, let go and press flat, smooth outwards). It was
added at 06:05 after all the tuning above, with its own experts and seeds, and is not used for
any tuning decision since.

| split | steps (right / wrong) | step accuracy | diagnosis recall / precision | false alarms | coach accuracy |
|---|---:|---:|---:|---:|---:|
| holdout (fold) | 400 (259 / 141) | **98.3 %** | 78.0 % / 84.6 % | 1 | 91.8 % |
| holdout (fold), after D11 | 400 (259 / 141) | **98.3 %** | 80.1 % / 83.1 % | 1 | 92.5 % |
| holdout (fold), after D12 | 400 (259 / 141) | **98.3 %** | 80.9 % / 83.8 % | 1 | 92.8 % |

Where it differs from the tuned skills: **hand-open** recall is 42 % (7 of 12 called
"hand-still": in this skill an open hand that is not pinching the cloth also does not lift it
the way the expert's does), and 6 of the 7 grading errors are on step 4 ("let go and press
flat"), a small movement that a wrong attempt can pass. Fixing either would be tuning on the
holdout, so they are logged here instead.

### Camera angle

The eval's cameras were all level and facing, like the expert's. A real webcam is not: a laptop
looks down at hands on a desk, a phone leans on something. Positional features turn with the
camera, so a turned camera reads as a turned hand. `EVAL_VIEW='{"roll":15,"tilt":-10}'` turns
every learner camera (degrees; roll in the image plane, tilt about the horizontal axis, yaw
about the vertical axis).

The coach now learns the camera's turn relative to the expert's view while coaching
(`core/view.ts`): it keeps pairs of (learner frame, the expert frame DTW matched it to), and once
a second a pattern search finds the roll × tilt × yaw that brings the best-matching 60 % of pairs
closest under the grading distance itself (prior toward level, ≥ 8 % gain to move, 40 % step
toward the fit). A camera turn affects every frame the same way; a learner's own errors do not,
and the trimmed fit leaves a mistake's frames out. The estimate carries across reps from the
same camera. A fit costs ~1 ms.

Step accuracy (dev / test; false fail = right steps failed):

| camera | without the estimator | with it | with it, after D20 |
|---|---:|---:|---:|
| level | 99.4 % / 98.7 % | 99.4 % / 98.7 % | 99.2 % / 98.7 % |
| roll 15° | 59.3 % / 63.1 % (false fail 61 %) | 97.3 % / 97.3 % (3.3 %) | **96.9 % / 96.8 %** |
| tilt 25° | 54.3 % / 58.6 % (false fail 69 %) | 96.0 % / 95.8 % (5.8 %) | **99.3 % / 98.5 %** |
| roll −10°, tilt 15° | 68.3 % / 70.3 % (false fail 48 %) | 98.3 % / 97.3 % (2.1 %) | **99.3 % / 98.7 %** |
| yaw 20° (camera off to one side) | 62.8 % / 65.8 % (false fail 56 %) | 97.8 % / 97.5 % (2.3 %) | **97.9 % / 97.5 %** |

Diagnosis through a turned camera, after D20 (recall / precision / false alarms, dev; test):

| camera | before D20 | after D20 | after D21 |
|---|---:|---:|---:|
| roll 15° | 78.7 % / 78.0 % / 20; 80.5 % / 80.2 % / 22 | 82.2 % / 80.2 % / 20; 80.7 % / 80.2 % / 19 | **84.1 % / 84.7 % / 9; 80.9 % / 82.4 % / 7** |
| tilt 25° | 78.2 % / 78.0 % / 15; 79.1 % / 80.0 % / 18 | 78.2 % / 79.6 % / 8; 78.7 % / 80.8 % / 10 | 77.5 % / 79.3 % / 8; 78.7 % / 81.5 % / 7 |
| roll −10°, tilt 15° | — | 78.2 % / 76.4 % / 22; 78.1 % / 78.4 % / 15 | 78.7 % / 78.7 % / 11; 77.7 % / 79.9 % / 6 |
| yaw 20° | — | 83.4 % / 84.6 % / 7; 81.5 % / 82.7 % / 9 | — |
| held-out skill, tilt 25° | 64.5 % / 77.8 % / 4 | 68.8 % / 83.6 % / 4 | 68.8 % / 82.2 % / 4 |

D21 holds back naming a mistake until the estimator has fitted 4 times (about 5 s of frames in
which the learner shows the expert's hands), or 8 s into the step if it cannot. Before that,
through a turned camera, a right step 1 looked like a wrong-way or off-track attempt. Recall
through a turned camera is still 0–7 points below a level one: the estimator's trimmed fit
leaves out the 40 % of pairs that fit worst, and some of a mistake's frames turn it anyway. `npm test`
guards a 12° roll + 15° tilt slice at ≥ 93 %.

### All at once

A more realistic webcam session puts the night's stresses together: 1.5× the eval's landmark
jitter, a camera rolled 10° and tilted 15°, and learners 1.3× slower
(`EVAL_CAM='{"noiseX":1.5}' EVAL_VIEW='{"roll":10,"tilt":15}' EVAL_HUMAN='{"speedX":1.3}'`).
Measured after D21:

| split | step accuracy | diagnosis recall / precision | false alarms | coach accuracy | time to tip (median / p90) |
|---|---:|---:|---:|---:|---:|
| dev | 98.2 % | 72.6 % / 73.3 % | 11 | 88.8 % | 7.2 s / 10.3 s |
| test | 98.0 % | 72.0 % / 73.8 % | 13 | 86.3 % | 6.9 s / 10.6 s |
| held-out skill | 89.5 % | 65.2 % / 73.6 % | 9 | 77.0 % | 6.6 s / 10.1 s |

Grading holds up on the tuned skills. Naming the mistake loses about 12 points, against about 4
for each stress alone, and tips come later because every wait stretches. The held-out skill
suffers most (grading 98.5 → 89.5 %). That is the next thing to fix: the camera-angle estimator
and the jitter-aware stillness were each tuned with the other stresses off.

Most of the extra loss is learners who never start: *static* named *previous* 19 → 39 and
*incomplete* 10 → 30 (dev + test). Only 30 of 168 were caught by the idle trigger (101 of 165
with a clean, level camera), so the coach believes they moved. Tried, not adopted: judging
stillness on the frames before the camera correction, in case each update of the learned turn
read as movement. Recall was 71.6 / 72.4 % (was 72.6 / 72.0 %), so that is not the cause. At
1.5× jitter the meter reads ~0.19 palm widths, so 0.55 × jitter stays below the fixed 0.12
threshold. The jitter-aware stillness does not engage, yet noise already inflates the window
distance.

### Noisy camera

The eval's cameras have the landmark jitter of a decent webcam in good light (wrist σ 1.2–3.5 %
of the hand's size, more at the fingertips and in depth). Dim light or a poor webcam doubles or
triples it. `EVAL_CAM='{"noiseX":2}'` multiplies every learner camera's jitter. `{"fps":15}`
and `{"frameDrop":0.15,"dropoutX":3}` stress the frame rate and dropped frames.

Frame rate and drops hardly matter (15 fps: 99.0 % / 98.8 %, recall 83.6 % / 84.1 %; drops: 99.3 % /
98.8 %, 84.6 % / 83.9 %). Jitter does: at 3× the coach failed a quarter of the steps done right.
Tracking now **measures the jitter live** (`JitterMeter` in `core/tracking.ts`: the median over
landmarks of the second difference, in palm widths, as a running median over 3 s; 0.13 at the
eval's noise, 0.25 at 2×, 0.36 at 3×). Above 0.15 it **smooths harder**, moving the 1€ filter from
minCutoff 1 / β 40 to 0.35 / 12 by 0.25 (and 50 % further beyond). No calibration is needed, and
a clean camera is not touched.

| learner camera (dev / test) | step accuracy, fixed smoothing | step accuracy, adaptive | diagnosis recall / precision, adaptive | false alarms, fixed → adaptive |
|---|---:|---:|---:|---:|
| eval noise | 99.3 % / 98.7 % | 99.3 % / 98.7 % | 84.8 % / 84.8 %, 85.3 % / 86.7 % | 8 → 8, 5 → 6 |
| 2× jitter | 95.1 % / 96.8 % | **99.3 % / 98.8 %** | 80.9 % / 81.3 %, 80.1 % / 81.6 % | 24 → 5, 13 → 6 |
| 3× jitter | 73.3 % / 74.9 % | **95.8 % / 97.3 %** | 79.0 % / 75.3 %, 77.7 % / 76.4 % | 150 → 27, 119 → 25 |
| held-out skill, 2× jitter | 86.0 % | **97.0 %** | 76.6 % / 79.4 % | 23 → 2 |

The coach also knows the jitter: holding still means two 0.25 s windows within max(0.12,
0.55 × jitter) of each other. Before that, jitter alone read as movement, and a learner standing
still never "settled". The not-started tip waited for the 10 s long-attempt trigger, which
assumes they started, and they were told "previous step" or "half way" instead (at 2×,
static → previous 51 times). Naming the mistake still degrades with noise (85 % → 80–81 % →
78–79 %): the finer distinctions (which finger, palm flipped on a pointing hand) are the first
to go. `npm test`
checks that the meter scales with the noise and that a clean stream is left as it was.

### Slow learners

The eval's learners take 0.75–2× the expert's time. Beginners can be slower.
`EVAL_HUMAN='{"speedX":1.5}'` makes every learner 1.5× slower again (up to 3× the expert). With
fixed timers, a slow but correct learner pausing mid-move was told they had stopped half way or
were repeating the previous step: false alarms went from 8 / 6 to 32 / 29 (dev / test).

The coach now **learns the learner's pace**: the median of (time taken ÷ expert's time) over
their last 6 steps completed without a tip, divided by 1.6 and clamped to 1…3. The diagnosis
timers (earliest diagnosis, idle, "half way", long attempt) and the step timeout stretch by it.
A learner at the expert's pace (ratios up to ~1.6 with reaction time) is unaffected.

| learners (dev / test) | step accuracy | diagnosis recall / precision | false alarms on right steps |
|---|---:|---:|---:|
| eval pace, fixed timers | 99.3 % / 98.7 % | 84.8 % / 84.8 %, 85.3 % / 86.7 % | 8, 6 |
| eval pace, learned pace | 99.3 % / 98.5 % | 84.8 % / 84.8 %, 84.5 % / 86.2 % | 9, 6 |
| 1.5× slower, fixed timers | 98.7 % / 97.8 % | 80.2 % / 76.6 %, 81.1 % / 79.8 % | 32, 29 |
| 1.5× slower, learned pace | **98.8 % / 98.0 %** | **80.7 % / 79.1 %, 80.5 % / 80.8 %** | **20, 19** |
| held-out skill, 1.5× slower, learned pace | 98.0 % | 77.3 % / 79.0 % | 5 |
| eval pace, + settle time stretched by pace (D19) | 99.3 % / 98.5 % | 83.6 % / 84.4 %, 84.5 % / 86.6 % | **5, 4** |
| 1.5× slower, + settle time stretched by pace (D19) | 98.8 % / 98.0 % | 79.5 % / 79.1 %, 80.3 % / 81.6 % | **15, 13** |
| held-out skill, 1.5× slower, + settle (D19) | 98.0 % | 76.6 % / 80.6 % | 1 |

A reference of 1.3 instead of 1.6 cut false alarms a little more (20 / 18) but stretched the
60-second demo's timing. Its learner works at ~1.4× the expert, so a "half way" step timed out
before the corrected attempt finished.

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
