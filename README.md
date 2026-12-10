# Mimic

Mimic learns a hand skill from **one expert video** and coaches anyone through it live, on a
laptop webcam or a phone. It shows ghost hands to follow, a match score for every step and a
short spoken tip when you drift. Instructors see the whole class, and the reps export as a
robot-learning dataset.

Built-in skills:

- **Square knot.** A hand-pose skill: two hands, five steps.
- **Rod bend 45° → 90°.** An object-aware skill: the camera measures the bend angle of a rod.
  It stands in for conduit bending.

Everything runs on your machine. There are no paid APIs, no API keys and no cloud. Camera
frames, videos and reps never leave the device (or your local network, for the phone camera).

```
SHEET 01 Index       skill packs, demo, intro
SHEET 02 Extract     tutorial video → MediaPipe Hands → steps (split at pauses) → skill pack
SHEET 03 Edit        rename steps, drag boundaries on a timeline, tolerances, tips, angle steps
SHEET 04 Coach       webcam or phone → tracking → streaming DTW / rod angle → ghost, score, tips
SHEET 05 Rep log     one learner's progress: trend, step × rep matrix, table
SHEET 06 Instructor  all learners, most-failed step, replay with ghost, CSV, LeRobot dataset
```

## Run it

You need Node 20 or newer and a Chromium browser (Chrome, Edge or Arc). Firefox and Safari
should work but have not been tested on the laptop side.

```bash
npm install        # copies the MediaPipe runtime + downloads the free hand model once (7.8 MB)
npm run dev        # http://localhost:5173
```

The first visit opens a short intro. Choose **Watch the demo** to see everything without a
camera. [DEMO.md](DEMO.md) is a 60-second presenter script.

Other scripts:

```bash
npm test               # 227 unit tests in 20 files (vitest); no camera, no browser
npm run validate:dataset -- mimic-lerobot-every-rep.zip   # check an exported dataset (Node 22.18+)
npm run build          # type-check + production build into dist/
npm run preview        # serve the build
npm run phone          # dev server on your LAN over HTTPS (self-signed), for the phone camera
npm run phone:preview  # same with the production build (installable PWA, offline cache)
```

Browsers only allow the camera on `http://localhost` or `https://`. That is why the phone needs
`npm run phone`.

### Use your phone as the camera

1. On the laptop run `npm run phone`, then open the `https://localhost:5173` URL it prints.
   Accept the certificate warning: the certificate was generated on this laptop.
2. Open **Coach → Use phone camera**. A QR code appears. If the laptop has several network
   addresses (Wi-Fi plus a VPN, for example), pick the Wi-Fi one under ADDRESS.
3. Scan the code with a phone on the same Wi-Fi. Accept the certificate warning, then tap
   **Start camera**.
4. The phone streams over WebRTC straight to the laptop, which runs the coach. The phone screen
   shows the current step and live score. **Stop** on the laptop turns the phone's camera off.
   If the phone drops out, the laptop waits on the same code and the phone shows **Reconnect**.

Signalling uses two tiny endpoints on the local Vite server (`server/signalPlugin.ts`). There is
no STUN or TURN and no third party. Video goes phone → laptop only.

## What the night build added (feat/mimic-night)

The goal: point a webcam at your hands and Mimic tells you **what you did wrong and how to fix
it**, live. Measured on 2 400 simulated step attempts ([EVAL.md](EVAL.md), progress over the
night in [PROGRESS.md](PROGRESS.md)):

| | |
|---|---|
| **Names the mistake** | When an attempt stalls, the coach compares it with counterfactual versions of the expert's own step (not started, half done, reversed, the next or previous step, hands' roles swapped, a hand left open, palm flipped, one hand frozen, wrong fingers) and names the closest: *"Turn your right hand over: palm the other way."* The right mistake is the first thing said for 84 % of wrong steps (dev and test), precision 86 %, a median 5.5 s into the step. Under 1 % of right steps get a mistake named, and 3 % hear any tip at all. Precision / recall per mistake type and confusion matrices are in EVAL.md. |
| **Shows the fix** | One tip at a time, spoken if Voice tips is on, with an amber arrow from your hand part to the ghost's (fingertip, grip, palm, or a turn arrow for a flipped palm). After a named mistake the ghost replays the step from its start. |
| **A resting hand is not the student** | For one-hand skills with the other hand in view, the coach diagnoses the hand that moves. It used to sometimes follow the resting hand while deciding handedness. |
| **Never grades on bad tracking** | A frame missing a hand the step needs, or detected below 0.6 confidence, is not matched, scored or diagnosed; the HUD says `NOT GRADED · TRACKING UNSURE`. |
| **Any camera angle** | The coach learns your camera's roll, tilt and yaw relative to the expert's view while you practise and grades as if level, including one-hand skills with the other hand resting in view. A webcam turned 15° used to fail 60 % of right steps; now 1–3 %. It names no mistake until the turn is learned, so a turned camera triggers about as few false alarms as a level one. The HUD shows the learned turn (`CAMERA ROLL 12°`). |
| **Any camera quality** | Tracking measures landmark jitter live and smooths harder on a noisy webcam. Holding still is judged against that jitter, so a learner standing still is not mistaken for one moving. At twice the eval's jitter, grading stays at 99 % (was 95 %) and the right mistake is named for 80 % of wrong steps (was 73–77 %). In poor light the HUD adds `JITTERY: MORE LIGHT HELPS`. |
| **Any pace** | The coach learns how much slower than the expert you work and waits proportionally longer before deciding you stopped half way. For learners 1.5× slower, false alarms on right steps drop from 32 to 15. |
| **Any skill** | A held-out skill that nothing was tuned on (folding a cloth) grades at 98.5 % and names the right mistake for 81 % of wrong steps (precision 84 %, no false alarm in 259 right steps): close to the tuned skills, not equal. |
| **First minute** | The intro's first page: **Start practising now** (camera on, 3 s calibration, coaching: 0.8 s to calibrating in e2e) or **▶ 60-second demo**. |
| **60-second demo** | A self-running, captioned tour: a simulated learner ties the knot and goes wrong, the coach names each mistake, points at the fix and the learner gets it right; then the rod bend; then an end card. From the index sheet, the intro, or `#/coach?demo=tour`. |
| **Latency** | Frame → feedback p50 16 ms, p95 32 ms (worker MediaPipe, GPU); 21 ms p95 with the CPU throttled 4×. Diagnosing a mistake ~5 ms; a camera-angle fit ~1 ms once a second. |

What could not be done without people is in [BLOCKERS.md](BLOCKERS.md): every number above is
from simulated learners and cameras.

## What's in v2

| Area | What you get |
|---|---|
| **Tracking quality** | Raw landmarks pass through a confidence gate, a side stabiliser, a teleport gate and the 1€ filter. Short occlusions are held; long ones are reported on the stage (a labelled box, `LEFT · LOST 1.2 S`) and not scored. Matching ignores hand size, camera distance and aspect. **Handedness is automatic**: during step 1 the coach compares you with the expert and with its mirror image, then keeps the better fit. A 3-second **calibration** measures your palm size, bone proportions, jitter, label convention, framing and light, then retargets the expert's bones to yours. |
| **Rod bending** | A line detector written in TypeScript, with no OpenCV binary: Sobel → non-max suppression → orientation-constrained Hough → segments → arm pairing near the hands. It measures the bend live and grades it against target ± tolerance with a hold time. A protractor, target wedge and readout appear in the overlay, with tips like "Bend about 6 degrees more." / "Too far. Ease back about 4 degrees." Packs can mix pose steps and angle steps. |
| **Pack editor** | Rename the pack and its steps. Drag step edges on a motion-energy timeline (or press `[` / `]` at the playhead). Split, merge, delete and reorder steps, and add angle steps. Per-step **match tolerance** and **pass mark** (pose steps) or **target / ± degrees / hold** (angle steps), plus the spoken tip. Built-ins are read-only: duplicate them to edit. Export or import JSON. Pack format v2 still reads v1. |
| **Phone camera** | HTTPS on the LAN, a PWA (manifest, service worker, icons), QR pairing with an address picker, WebRTC at up to 1280×720 with resolution kept over frame rate, live status back to the phone, and loss detection with reconnect. |
| **Instructor view** | Learners and reps; per-learner best, last-3, trend and sparkline; fail rate by step; the **most-failed step** as a written finding; a learner × step score matrix; replay of any rep with the expert ghost and a step-duration chain; CSV export (one row per rep × step, UTF-8, formula-safe). |
| **Robot data** | Reps as a **LeRobot v2.1** dataset built and zipped in the browser. **Download every rep** exports the whole rep log, including fails. One Parquet file per rep holds `observation.state` (float32[128]: both hands' 21×xyz plus presence), `action` (the next state), step index and **label**, step score, per-step and per-episode **success / fail** (`step.success`, `next.success`) and bend angle, at exactly 15 fps. It includes `meta/info.json`, `tasks.jsonl`, `episodes.jsonl` (with `success` and `failed_steps`), `episodes_stats.jsonl`, `stats.json`, `steps.json` and a Hugging Face **dataset card**. Learners are pseudonymised by default. The schema is [docs/dataset-schema.md](docs/dataset-schema.md). A validator checks every export before it downloads, and `npm run validate:dataset` runs the same checks from the command line. |
| **Onboarding + demo** | A first-run intro (what it is; name, hands and consent; then calibrate, demo or explore). The demo mode uses a **bundled sample class**: five simulated learners whose 27 reps are produced on-device by running synthetic motion through the real coach. A learner picker on the coach and rep log. [DEMO.md](DEMO.md). |

Screenshots of each milestone are in [`docs/screenshots/`](docs/screenshots) (`v2-*.png`).

## What works (measured)

Everything below is verified by `npm test` and by driving the app in headless Chrome. The phone
was tested as two pages streaming over real WebRTC with Chrome's fake camera.

- **Invariance (T1–T4).**
  - Hand size and distance: the same performance scored at 0.6×–1.6× scale and at other
    aspects and offsets lands within ±5 points, all ≥ 80 (97.5–97.6 without noise).
  - Anatomy: 20 % longer fingers score higher with retargeting than without.
  - Handedness: a mirror-image performance scores ≥ 80 in auto mode, and auto picks "left".
  - Occlusion: 15 % single-hand dropout in bursts costs < 5 points. A 3 s total loss neither
    advances nor times out a step.
- **Calibration (T5).** Recovers palm size and bone ratios within 5 %. Flags mirrored labels,
  moving hands, missing hands and dark scenes.
- **Rod angle (A1–A2).** Over 200 synthetic rod images (0–120°, any rotation, noise, clutter,
  gripping hands):
  - median error 0.68°, p90 2.45°, worst 3.8°;
  - a dark rod ≤ 4.9°; a thick pipe ≤ 6.5° from 15° of bend;
  - no detection when there is no rod; about 7.5 ms per frame.

  Holding within tolerance completes a step, and overshoot or undershoot gives the right-way
  tip. In-browser rod demo: steps 100 / 90 / 90, total 93.
- **Editor (E1).** 500 random boundary drags never produce overlapping or too-short steps.
  Tolerances change the coach: a more lenient tolerance raises a sloppy learner's score by
  more than 10 points, and a 99.5 % pass mark makes the step time out. Round-trips keep the
  angle checks, tolerances and tips. v1 packs import. Unsaved edits survive switching sheets.
- **Phone (P1).**
  - Signalling store tests cover pairing, consumed offers, validation, size limits and expiry.
  - Headless: QR → phone page → WebRTC → coach on the phone's video at ~20 fps with
    1280×720 frames, over HTTP and over HTTPS from the LAN IP with the production build. The
    service worker is active.
  - Loss detection takes 0.5 s for a closed tab and 4 s for a silent stream. The phone then
    reconnects on the same code.
- **Instructor (I1).** Fail counts, most-failed step (ties go to the lower mean), trends and
  CSV quoting/formula-neutralising are unit-tested. Replay frames align with their step. The
  sample class shows its intended story: Ben's granny knot makes step 4 the most-failed step.
- **Dataset (D1).** Parquet files read back in JS (hyparquet) and independently in Python
  (pyarrow 21). Checked against `info.json` and `episodes.jsonl`: shapes, `action == next
  state`, `timestamp == frame_index / fps`, global `index`, `next.done` and per-episode stats.
  27 sample episodes → 6,527 frames, 3.1 MB zipped.
- **Dataset labels and validator (D2, V1).**
  - Step labels and success / fail are checked frame by frame against the episode records.
    Success means the rep reached the end and every step passed (completed, score ≥ 60, the
    instructor view's rule). The sample class exports 22 successes and 5 fails.
  - The validator passes clean exports with zero issues and catches each of 41 deliberate
    corruptions with the expected code.
  - A test keeps `docs/dataset-schema.md` in step with the features, the episode fields and the
    validator's codes.
  - In headless Chrome, **Download every rep** gave 27 episodes that pass the CLI validator.
  - pyarrow 21 reads the new string and bool columns with the declared types.
- **v1 still holds.** Synthetic good performances score 93–96 % and wrong motions ≤ 45 %. The
  matcher costs about 4 µs per frame; MediaPipe detection ~10–12 ms per frame on the headless
  GPU delegate.

## What needs a real human to test

None of these can be faked convincingly with synthetic data or headless Chrome:

1. **Real hands on a real webcam.** Every accuracy number above comes from a synthetic hand
   model. Real MediaPipe output on hands gripping a rope is noisier and drops fingers.
   - Check that a good real performance scores in a sensible range (expected: 60s–80s).
   - Check that calibration completes in about 3 s.
   - Check that auto handedness picks correctly for a left-hander.
2. **A real rod or pipe.** The detector was tuned on rendered images. Try a matte dowel or
   conduit against a plain background, then a cluttered one, under a desk lamp and under daylight.
   - Check that the reading stays within ~3–5° of a protractor.
   - Check that a hand sliding along the rod doesn't flip the reading.
3. **A real phone on real Wi-Fi.**
   - iOS Safari and Android Chrome: the self-signed certificate prompt, camera permission,
     back vs front camera, screen lock and wake-lock behaviour.
   - Routers with client isolation (guest and office networks) will block it: confirm the error
     message is understandable.
   - Measure end-to-end latency (not measured yet).
4. **A real tutorial video through Extract → Edit.** Check whether the pause-based steps make
   sense and whether the editor is quick enough to fix them.
5. **An instructor reading the dashboard.** Does "most-failed step" plus the replay tell them
   what to teach? Is the CSV what their spreadsheet expects?
6. **A LeRobot user loading the dataset** with `LeRobotDataset(root=...)`. The layout follows
   v2.1 and reads in pyarrow, but the `lerobot` package itself was not run (not installed here).
7. **Voice tips on different OS voices**, and the intro with a screen reader.

## What's left / known limits

- **Score calibration** (`c50 = 0.3`) comes from synthetic data. Packs can now set tolerance
  per step in the editor, but defaults fitted on real people are still missing.
- **Main-thread inference.** 30 fps holds on a laptop GPU. The CPU fallback and the rod
  detector together will drop frames on slow machines; moving detection into a Worker is next.
- **Rod detector limits.**
  - It expects one dominant, roughly straight-armed rod.
  - Thick pipes under ~15° of bend can read as straight.
  - It measures the bend in the image plane, so a rod tilted towards the camera reads smaller.
  - In demo mode, packs that mix pose and angle steps only animate the rod.
- **Phone link.**
  - It needs one LAN segment and no client isolation; there is no STUN/TURN by design.
  - It works over the dev/preview server only: there is no standalone signalling server for a
    static deploy.
  - The signalling endpoints are unauthenticated on your LAN. Room codes are random and
    expire after 10 minutes, but anyone on the same network could post to them.
- **Instructor view is per device.** Learners and reps live in this browser's IndexedDB. There
  is no sync between devices (by design: no server). Export CSV or the dataset to combine them.
- **Dataset.**
  - No video is included, only landmarks.
  - `action` is the next observed state, not a robot command.
  - `license: other` until the exporter sets one.
- **Extraction** still seeks frame by frame, at 2–4× real time.
- Mimic judges hands and the rod angle, not the rope: the knot itself isn't seen.

## How it works

```
src/core/            pure TypeScript, no DOM, unit-tested
  features.ts        155-d pose vector; asymmetric frameDistance (a hand the expert lost is "unknown")
  dtw.ts             StreamingDTW: subsequence DTW, open begin/end, O(M) per frame
  coachEngine.ts     per-step state machine; pose steps (DTW) and angle steps (hold within ± tol)
  handedCoach.ts     auto handedness: as-recorded vs mirrored engines, commit after step 1
  tracking.ts        confidence gate → side stabiliser → teleport gate → 1€ filter → held/lost states
  calibration.ts     3-s calibration: palm size, bone ratios, jitter, labels, framing, light
  retarget.ts        expert bones rescaled to the learner's proportions
  angle.ts           angle scoring, median+EMA angle filter, angle tips
  rodScene.ts        synthetic rod images (tests + demo)
  packEdit.ts        editor operations (ordered, non-overlapping, ≥ 2 frames)
  instructor.ts      class summary, most-failed step, CSV
  sampleData.ts      sample class: synthetic learners run through the real coach
  dataset.ts         LeRobot v2.1 writer (Parquet via hyparquet-writer, zip via fflate)
  segment.ts, smooth.ts, oneEuro.ts, ghost.ts, handAssign.ts, skillpack.ts, tips.ts, fixture.ts
src/vision/          MediaPipe HandLandmarker wrapper; rodDetector.ts (Sobel/Hough bend detector)
src/net/             signalStore.ts (in-memory mailbox), phoneLink.ts (WebRTC both ends)
server/              signalPlugin.ts: /api/lan and /api/signal on the Vite dev/preview server
src/store/           IndexedDB: packs, reps, learners; consent; prefs
src/pages/           the six sheets + phone.ts (bare phone page)
public/              manifest, service worker, icons, MediaPipe assets
```

A skill pack (format v2) is plain JSON:

```
{ format: "mimic.skillpack", version: 2, fps,
  source: { width, height, view },
  frames: [{ t, hands: [{ side, score, lm: [63] }] }],
  steps: [{ label, tip?, start, end, c50?, pass?, angle?: { target, tol, holdSec } }] }
```

Angle steps may have no frames (`start = end`).

**Privacy.**
- Reps (landmarks + scores) and calibration are stored only while "Save my reps on this device"
  is ticked. It is off by default, and saving without it throws (tested).
- The sample class is generated data, flagged `sample`, and can be removed in one click.
- Dataset export pseudonymises learners and keeps dates to the day.
- Speech uses the browser's local voices.

## Project notes

- `PRD.md` has the v1 and v2 plans with the v2 milestone checklist (all ticked).
- `REVIEW.md` holds the v1 passes and the v2 bug, UX and design passes, each issue with its fix.
- `DEMO.md` is the 60-second demo script.
- `BLOCKERS.md` doesn't exist: nothing in v2 was blocked.
- Branch `feat/mimic-v2`, one commit per milestone or pass. Nothing has been pushed.
