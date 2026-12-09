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
