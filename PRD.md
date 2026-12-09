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
- [ ] **V4 Phone camera** — HTTPS LAN serve, PWA, QR pairing, WebRTC, signalling plugin, tests (P1)
- [ ] **V5 Instructor view** — learners, dashboard, most-failed step, replay with ghost, CSV, tests (I1)
- [ ] **V6 Robot data export** — LeRobot v2.1 zip with dataset card, tests (D1)
- [ ] **V7 Onboarding + demo** — first-run flow, sample data, DEMO.md
- [ ] **R1–R3 Review passes** — bugs, UX, design → REVIEW.md
- [ ] **V8 README** — run, what works, what's left, what needs a real human
