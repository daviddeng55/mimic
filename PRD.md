# Mimic — PRD

## Goal

Learn a hand skill from **one** expert video and coach anyone through it live on a webcam.
Everything runs locally in the browser: no paid APIs, no API keys, no server.
First skill: **tying a square knot**.

## User

- **Learner**: someone in front of a laptop webcam who wants to learn a manual skill (first: the square knot)
  and needs to know, step by step, whether their hands match the expert's.
- **Author**: someone with a short tutorial video who wants to turn it into a coachable "skill pack".
  Often the same person as the learner.

Both are non-technical. They should never have to edit JSON or install anything beyond `npm install`.

## Core features

### 1. Expert extractor
- Upload a local tutorial video (mp4/webm/mov — anything the browser can decode).
- Sample frames at a fixed rate (default 15 fps) and run **MediaPipe Hands** (HandLandmarker, VIDEO mode) on each.
- Save per-frame 3D hand landmarks (21 × xyz per hand, with handedness and confidence).
- Split the sequence into steps by **motion pauses** (smoothed landmark velocity, adaptive threshold, minimum pause length).
  Sensitivity is adjustable and boundaries can be added/removed by hand on the timeline.
- Label steps (square-knot defaults are offered) and export a **skill pack JSON**. The pack is also stored locally so the coach can use it right away.

### 2. Live coach
- Webcam + MediaPipe Hands at a 30 fps target.
- Each live frame is turned into a pose feature vector (scale/translation-invariant joint positions, finger flexion angles, hand-to-hand offset)
  and matched against the current expert step with **streaming (open-begin / open-end) dynamic time warping**.
- Overlay the expert's semi-transparent **ghost hands** for the current step on the (mirrored) video, anchored to the learner's hands.
- Show a **per-step match %** (live and final) and the current step's progress.
- When the learner is off for a sustained period, speak **one short tip** via the browser Speech Synthesis API (rate-limited), derived from the
  largest feature discrepancy (e.g. "Bring your hands closer", "Curl your left index finger").
- A camera-free **demo mode** feeds a synthetic learner through the exact same pipeline.

### 3. Rep log
- Every completed (or abandoned) attempt is a *rep*: user landmarks, per-step scores, total score, duration.
- Saved to **IndexedDB only when the consent checkbox is ticked** (off by default, remembered). Nothing is saved otherwise.
- **History page**: total score over reps, per-step score matrix, best/last/trend stats, export JSON, delete everything.

## Success criteria

| # | Criterion | How it is measured |
|---|-----------|--------------------|
| S1 | Matching rewards the right motion and punishes the wrong one | Synthetic fixture: time-warped + noisy + scaled/translated copy of the expert scores **≥ 80 %**, a different motion scores **≤ 45 %** |
| S2 | Score degrades monotonically with error | Fixture: increasing noise levels give non-increasing scores |
| S3 | Step segmentation recovers pauses | Fixture with known pauses: every detected boundary within ±0.5 s of truth, same step count |
| S4 | Coach progresses through a correct performance | Feeding the synthetic learner frame-by-frame completes all steps; a wrong performance does not get high scores |
| S5 | Real-time | Matching + features < 2 ms/frame (unit benchmark; measured ≈ 4 µs); MediaPipe GPU detection ≈ 10–20 ms/frame so the 33 ms budget holds |
| S6 | Privacy | No network requests except loading the MediaPipe model/wasm (served locally from `/public`); no IndexedDB writes without consent |
| S7 | Build health | `npm run build` and `npm test` pass on every milestone commit |

## Architecture

```
src/
  core/            pure, framework-free, unit-tested
    types.ts         Landmark, HandFrame, SkillPack, Rep
    features.ts      normalisation + feature vector (positions, flexion angles, inter-hand)
    dtw.ts           batch DTW (Sakoe-Chiba band) + StreamingDTW (open-begin/open-end)
    scoring.ts       cost -> match %
    segment.ts       motion energy + pause detection -> steps
    coachEngine.ts   step state machine, live/final scores, tip triggers
    tips.ts          discrepancy diagnosis -> short tip text
    oneEuro.ts       landmark smoothing filter
    skillpack.ts     build / validate / (de)serialise skill packs
    fixture.ts       synthetic hand model + square-knot-like expert/learner sequences
    stats.ts         rep history stats (trend, best, deltas)
  vision/
    handTracker.ts   MediaPipe HandLandmarker wrapper (GPU -> CPU fallback, local assets)
  store/
    db.ts            IndexedDB (reps, skill packs) + consent flag
  ui/
    draw.ts          blueprint canvas drawing: grid, hand skeleton, angle labels, dimension lines
    dom.ts, chart.ts helpers
  pages/
    home.ts, extract.ts, coach.ts, history.ts
  main.ts          hash router + shell
public/mediapipe/  wasm + hand_landmarker.task (copied/downloaded by scripts/setup-assets.mjs)
tests/             vitest
```

Data flow: video → HandTracker → `HandFrame[]` → `segment` → `SkillPack` (JSON + IndexedDB)
→ Coach: webcam → HandTracker → OneEuro → features → `CoachEngine` (StreamingDTW per step) → UI + speech → Rep → IndexedDB (if consent).

## Milestones

- [x] **M0 Scaffold** — Vite + TS + Vitest, blueprint shell, hash routing, local MediaPipe assets script
- [x] **M1 Matching core** — features, DTW (batch + streaming), scoring, synthetic fixture, tests (S1, S2, S5 benchmark)
- [x] **M2 Expert extractor** — tracker wrapper, frame sampling, segmentation, skill pack export/import, tests (S3)
- [x] **M3 Live coach** — webcam loop, coach engine, ghost hands, per-step %, spoken tips, demo mode, tests (S4)
- [x] **M4 Rep log** — IndexedDB with consent, history page with charts, tests (S6 consent)
- [x] **M5 Docs** — README (run, real video test, what works, what is shaky, next 5)
- [x] **Q1–Q3 Quality passes** — strict review → REVIEW.md → fixes (accuracy, 30 fps, UI polish)

---

# v2 — branch `feat/mimic-v2`

v1 coaches one pose skill from one video on one laptop for one person. v2 makes the
tracking hold up on real people, adds a second kind of skill (an object's **angle**, not a
hand pose), lets an author fine-tune packs, frees the camera from the laptop, adds an
instructor's view across learners, exports the reps as a robot-learning dataset, and makes
the first minute obvious to a newcomer.

## v2 features

1. **Tracking quality.** 1€ smoothing on every landmark, short occlusions held and long ones
   reported (not scored), confidence and teleport gating, and matching that does not care about
   hand size, camera distance, finger proportions or handedness (left-handers are detected
   automatically). A 3-second **calibration** measures the learner's hands (size, bone
   proportions, jitter, label convention, framing, light) and the coach retargets the expert's
   bones to the learner's.
2. **Rod bending (object-aware skill).** A stand-in for conduit bending: bend a rod to a target
   angle. A line detector (Sobel edges → orientation-constrained Hough → segments, written
   in TypeScript, no OpenCV binary) finds the rod's two arms near the hands, measures the bend angle
   live, and grades it against target ± tolerance with a hold time. A protractor, target wedge
   and angle readout are drawn in the blueprint overlay. Packs can mix pose steps and angle steps.
3. **Skill pack editor.** Open any pack: rename it and its steps, drag step boundaries on a
   timeline, set per-step tolerance (pose: match tolerance + pass mark; angle: target, ± degrees,
   hold time) and the tip spoken for each step. Export/import JSON (format v2, reads v1).
4. **Phone camera.** `npm run phone` serves the app over HTTPS on the local network as a PWA.
   The coach shows a QR code; the phone opens it, streams its camera over **WebRTC** straight to
   the laptop (signalling via the local dev server, no STUN/TURN, nothing leaves the LAN).
5. **Instructor view.** Learners, reps, per-step scores, the most-failed step, a replay of any
   rep with the expert's ghost hands, CSV report.
6. **Robot data export.** Reps as a **LeRobot v2.1** dataset (Parquet per episode, `meta/info.json`,
   episodes/tasks/stats) with a Hugging Face dataset card; zipped in the browser.
7. **Onboarding + demo.** First-run flow (what it is, consent, name, handedness, calibrate or demo),
   bundled sample data (sample learners and reps generated on-device from the shipped synthetic
   fixtures) and a 60-second script in DEMO.md.

## v2 success criteria

| # | Criterion | How it is measured |
|---|-----------|--------------------|
| T1 | Hand size / camera distance invariance | Same synthetic performance at 0.6×–1.6× scale and different aspect/offset scores within ±5 points, all ≥ 80 |
| T2 | Anatomy invariance | A learner with 20 % longer fingers scores higher with bone retargeting than without, and ≥ 80 |
| T3 | Handedness | Mirror-image performance: auto mode scores ≥ 80 and picks "left"; normal performance picks "right" |
| T4 | Occlusion | 15 % single-hand dropout in bursts costs < 5 points; a 3 s total loss neither advances nor times out a step |
| T5 | Calibration | Recovers palm size within 5 %, bone ratios within 5 %, flags mirrored labels and moving / missing hands |
| A1 | Angle accuracy | Synthetic rod images (0–120°, any rotation, noise, clutter, gripping hands): median error ≤ 2°, worst ≤ 4.5° (dark rod ≤ 5°; a pipe 6 % of frame height ≤ 7° from 15°); no detection when there is no rod; < 25 ms/frame |
| A2 | Angle grading | Hold within tolerance completes the step; overshoot / undershoot give the right direction tip |
| E1 | Editor | Boundary edits keep steps ordered and non-overlapping; tolerances change engine behaviour; v1 packs import |
| P1 | Phone | Signalling store unit tests; two headless Chrome pages stream video over WebRTC through the local server |
| I1 | Instructor | Aggregates (pass rate, most-failed step) and CSV escaping unit-tested; replay aligns ghost to rep |
| D1 | Dataset | Parquet files read back with correct shapes; info.json/episodes/tasks consistent; card present |

## v2 milestones

- [x] **V0 Plan** — branch, this checklist
- [x] **V1 Tracking quality** — confidence/teleport gating, occlusion states, auto handedness, bone retargeting, calibration step, invariance tests (T1–T5)
- [x] **V2 Rod bending skill** — line/bend detector, angle steps in packs + engine, protractor overlay, synthetic rod scenes, demo, tests (A1–A2)
- [x] **V3 Skill pack editor** — editor sheet, timeline drag, tolerances, tips, pack format v2, tests (E1)
- [x] **V4 Phone camera** — HTTPS LAN serve, PWA, QR pairing, WebRTC, signalling plugin, tests (P1)
- [x] **V5 Instructor view** — learners, dashboard, most-failed step, replay with ghost, CSV, tests (I1)
- [x] **V6 Robot data export** — LeRobot v2.1 zip with dataset card, tests (D1)
- [x] **V7 Onboarding + demo** — first-run flow, sample data, DEMO.md
- [x] **R1–R3 Review passes** — bugs, UX, design → REVIEW.md
- [x] **V8 README** — run, what works, what's left, what needs a real human

---

# v3 — the core loop on real footage

v2 made Mimic broad. v3 makes the two features everything else depends on — **learning a skill
from one video** and **coaching someone through it** — work well on a real tutorial, not just on
synthetic hands. It was planned after running a real, freely licensed tutorial through the app
(*Square knot suture technique with two hands*, CC BY 3.0, Wikimedia Commons; 48 s, 854×480):

- The matcher holds up on real hands. The tutorial fed back in as a webcam scores 81–99 per step
  (93 total), handedness is detected correctly, and the coach runs at 24–30 fps.
- **Step splitting does not.** The expert never pauses cleanly, so pause detection cut the knot
  into 9 uneven pieces (0.8 s to 7 s). There is also a title card, a caption overlay and a cut to
  a one-hand close-up at the end. An author has to fix all of this by hand.
- **The coach grades more than it teaches.** A learner sees a cyan skeleton but never the
  expert's real hands or the rope. The ghost only moves when the learner does, so it can't show
  someone who is stuck what comes next. Tips are words; nothing on screen points at the finger
  that is wrong. After a rep there is a number, but no "what to fix" or "practise this step".

## v3 features

1. **Steps that make sense on real tutorials.** Split by a target **step count** (the deepest,
   best-spaced motion valleys, chosen by dynamic programming), or **mark steps while the video
   plays** (each mark snaps to the nearest motion valley). Pause detection stays as *Auto*.
   **Scene cuts** are detected from the image during extraction; steps never span a cut, and the
   cuts are shown on the timeline. Each step reports its **hand coverage** and flags steps that
   are probably not part of the skill (one hand only, or no motion).
2. **The expert's own video in the coach.** The tutorial video is kept with the pack
   (IndexedDB, local) and shared by its copies. The coach plays the current step's clip in the
   side panel, looped, at 1× or ½×, with the expert's skeleton on top. **Watch** (key W) plays
   the step large on the stage. A pack can be exported **with its video** as a `.zip` and
   imported back.
3. **Guided pace.** In *Guided* mode each step opens with a short **watch → your turn** countdown.
   *Flow* mode keeps v2's continuous rep. When the learner stalls, the **ghost runs ahead** and
   previews the rest of the step, marked NEXT, then returns to the learner.
4. **Finger-level feedback on the stage.** Each of the learner's fingers is tinted by how far
   it is from the expert (white → amber → red). The worst finger gets a callout with a direction
   (for example `L INDEX · BEND +30°`). Thresholds are set from real tracking noise.
5. **Debrief and drill.** After a rep: each step's main issue (the tip that fired most),
   comparison with the learner's best, and **Practise step N** for the weakest step. Drill mode
   loops one step until it passes three times in a row.
6. **Real-footage tests.** Landmark fixtures extracted from the CC BY tutorial (the expert; a
   mirrored, zoomed, 1.15× faster copy; the one-hand technique) back unit tests for
   segmentation, scoring, handedness and finger feedback on real MediaPipe output.

## v3 success criteria

| # | Criterion | How it is measured |
|---|-----------|--------------------|
| X1 | Count split | Real tutorial, 5 steps: boundaries land in motion valleys, no step < 1.5 s, no step spans the cut; synthetic fixture with known pauses: every boundary within ±0.5 s |
| X2 | Marked split | Marks up to 0.6 s off a valley snap to it; steps stay ordered and ≥ 2 frames |
| X3 | Cuts | The real tutorial's cut (44 s) is found and the title fade (5 s) is not a step; no false cuts elsewhere in it |
| V1 | Video with pack | Saved, shared by duplicates, deleted with the last pack that uses it; zip round-trip restores pack and video |
| V2 | Clip playback | The coach's clip stays inside the step's time range (±1 frame) at 1× and ½× |
| G1 | Guided pace | Watch phases do not count towards a step's timeout or score; the demo learner pauses with them |
| G2 | Ghost preview | After 1.2 s without progress the ghost advances ahead of the learner and comes back |
| F1 | Finger feedback | Real self-match: ≥ 90 % of finger readings white (under threshold); one finger curled 45° the wrong way is the one called out, in the right direction |
| D1 | Debrief | The top issue per step is the most frequent tip of that step; drill counts passes and resets on a fail |
| R1 | Real scoring | Mirrored + zoomed + faster copy of the tutorial: auto picks left, total ≥ 80; one-hand technique scores at least 15 points lower |

## v3 milestones

- [x] **W0 Plan** — this section; real-footage harness (headless Chrome + fake camera)
- [x] **W1 Step splitting** — count split, marks, cut detection, coverage flags, tests (X1–X3)
- [x] **W2 Expert video** — media store, clip panel, Watch on stage, zip export/import, tests (V1–V2)
- [ ] **W3 Finger feedback** — engine finger errors, tinted skeleton, callout, tests (F1)
- [ ] **W4 Guided pace + ghost preview** — watch/countdown phases, ghost preview, tests (G1–G2)
- [ ] **W5 Debrief + drill** — per-step issues, best comparison, drill loop, tests (D1)
- [ ] **W6 Real-footage tests** — fixtures + attribution, scoring/handedness on real data (R1)
- [ ] **W7 Review passes** — bugs, UX, design → REVIEW.md
- [ ] **W8 README** — what changed, measured results, what still needs a human
