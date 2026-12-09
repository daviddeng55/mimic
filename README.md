# Mimic

Mimic learns a hand skill from **one expert video** and coaches anyone through it live on a
webcam. It shows semi-transparent ghost hands to follow, a match percentage for every step, and a
short spoken tip when you drift. The first skill is **tying a square knot**.

Everything runs in the browser on your machine. There are no paid APIs, no API keys and no
server. Camera frames and videos never leave the page.

```
SHEET 01 Index      skill-pack library, import/export
SHEET 02 Extract    tutorial video → MediaPipe Hands → steps (split at pauses) → skill pack JSON
SHEET 03 Coach      webcam → streaming DTW against the current step → ghost hands, match %, voice tip
SHEET 04 Rep log    every attempt (with consent) → trend line, step × rep matrix, table
```

## Run it

Requirements: Node 20 or newer, and a Chromium-based browser (Chrome, Edge or Arc) for the best
MediaPipe GPU support. Firefox and Safari should work but have not been tested.

```bash
npm install        # also runs scripts/setup-assets.mjs (see below)
npm run dev        # http://localhost:5173
```

`npm install` copies the MediaPipe wasm runtime into `public/mediapipe/` and downloads the free
`hand_landmarker.task` model (7.8 MB, from Google's public model bucket, no key) once. After that
the app works offline. If the download fails, the app loads the model from the same public URL
at runtime instead. Run `npm run setup` to try the download again.

Other scripts:

```bash
npm test           # 90 unit tests (vitest), no camera needed
npm run build      # type-check + production build into dist/
npm run preview    # serve the build
```

The browser only allows camera access on `http://localhost` or `https`.

### Try it without a camera or a video

Open **Coach** and click **Run demo learner**. A synthetic learner (`good`, `sloppy` or
`wrong`) performs the built-in synthetic square-knot pack through exactly the same pipeline the
webcam uses (filter, matcher, tips, rep log). Tick the consent box first and the reps will
appear in the **Rep log**. **Rep log → Preview with sample data** shows the charts filled in
without saving anything.

## Test with a real square-knot video

1. **Get a video.** Recording your own works best: prop a phone up, face it, and tie a square
   knot with a thick rope or a shoelace. Some guidelines:
   - Keep both hands and the knot in frame the whole time, against a plain, contrasting
     background with even light.
   - **Pause for about 1 second between moves.** Steps are split at pauses: right over left,
     tuck and pull, left over right, tuck and pull, pull tight.
   - Keep it to 20–60 s, at 720p or higher.
   - Any tutorial file you have the rights to also works (`.mp4`/H.264, `.webm` or `.mov`,
     whatever your browser can decode).
2. **Extract** (sheet 02). Drop the file and pick the camera setting:
   - `facing`: the expert faces the camera, like a webcam.
   - `pov`: filmed over the shoulder or first person.

   Click **Extract landmarks**. At 15 fps this takes roughly 2–4× the video's length. The status
   line reports the share of frames with hands detected; under ~70 %, re-shoot.
3. **Check the steps.** The motion-energy graph shows the dashed pause threshold. Adjust
   **Sensitivity** and **Min pause** until you have five steps. You can also scrub the timeline
   and use **Split at playhead**, **Merge ↓** and **Del**. Five steps get the square-knot names
   and tips automatically; edit them as you like.
4. **Save & coach.** Stand where your hands fill roughly a third of the frame and hold them still
   for a moment (the rep starts when hands are seen). Then follow the cyan ghost. Each step
   completes when you reach its end pose with at least a 45 % match. A step you can't finish
   times out and is marked `*`.
5. If you are **left-handed**, tick **Left-handed**. The coach then matches against the mirror
   image of the expert (a mirrored square knot is still a square knot).
6. **Download JSON** on sheet 02, or **Export** on the index, saves the pack. **Import skill
   pack JSON** loads one back.

Useful shortcuts on the coach: `R` restarts the rep, `N`/`→` skips a step, `G` toggles the ghost,
`V` toggles voice, `Esc` stops.

## How it works

```
src/core/          pure TypeScript, no DOM, fully unit-tested
  features.ts      155-d pose vector per frame: 20 joints relative to the wrist ÷ palm size,
                   15 flexion angles per hand, hand-to-hand offset, presence mask.
                   frameDistance(learner, expert) = weighted RMS of per-hand terms; asymmetric
                   (a hand the expert video lost is "unknown", not "absent")
  dtw.ts           batch DTW (Sakoe-Chiba band) + StreamingDTW: subsequence DTW, open begin/end,
                   O(M) per frame, progress = furthest expert frame consistent with the motion
  coachEngine.ts   per-step state machine: live %, completion (progress ≥ 92 %, ≥ 45 % match,
                   alignment spans ≥ 50 % of the expert's duration), timeouts that pause when
                   you're off camera, 0.4 s dropout hold, tip triggering
  tips.ts          biggest discrepancy → one short sentence (grip, single finger, wrist turn,
                   hand spacing, height, hand out of view)
  segment.ts       motion energy (central difference, palm-normalised) → adaptive threshold → steps
  smooth.ts        expert clean-up: gap fill ≤ 0.2 s, zero-phase smoothing
  oneEuro.ts       live landmark filter (tuned: −30 % error vs raw on the fixture)
  ghost.ts         places the expert's two-hand configuration on the learner (shared anchor)
  handAssign.ts    stable left/right labels; infers whether MediaPipe's labels are mirrored
  skillpack.ts     validation, compaction, mirroring
  fixture.ts       synthetic hand model + square-knot script + learner variants (tests & demo)
src/vision/        MediaPipe HandLandmarker wrapper (GPU → CPU fallback, local assets)
src/store/         IndexedDB (packs, reps) + consent flag
src/pages/         the four sheets; src/ui/ canvas drawing, DOM helpers, speech
```

A skill pack is plain JSON: `{ format: "mimic.skillpack", version: 1, fps, source: { width,
height, view }, frames: [{ t, hands: [{ side, score, lm: [63 numbers] }] }], steps: [{ label,
tip, start, end }] }`. Landmarks are MediaPipe's image-normalised x/y/z, rounded to 4 decimals.

**Privacy.** Reps (your landmarks and scores) are written to IndexedDB only while "Save my reps
on this device" is ticked. It is off by default, and saving without it throws (tested). The Rep
log can export or delete everything. Speech uses the browser's local voices.

## What works

Verified by tests (`npm test`, 90 tests across 12 files) and by driving the built app in headless
Chrome:

- **Matching.** On the synthetic fixture, a time-warped (±35 %), rescaled, shifted, jittery
  copy of the expert scores **≥ 80 %**, typically 93–96 %. A different motion scores **≤ 45 %**
  (≈ 14–20 %). Scores fall monotonically with noise and pose error. The granny-knot mistake
  (wrong crossing on steps 3–4) scores ≥ 20 points lower across those two steps combined.
- **Coaching flow.** A correct performance completes all 5 steps in order, each near the true
  boundary (±1.5 s). Wrong motions and someone just holding the start pose don't complete
  steps. Hands dropping out (20 % of frames), the learner leaving the frame, and occlusions in
  the expert video barely move the score.
- **Segmentation.** It recovers the fixture's 5 steps with boundaries within ±0.5 s at 15 and
  30 fps, clean or jittery.
- **Tips.** The tip names the right hand or finger for the problem: open or closed grip, a
  single finger, hand spacing, height, wrist turn, a hand out of view. It works with mirrored
  handedness labels and avoids repeating itself.
- **Performance.** The whole matcher (features + streaming DTW + state machine) costs about
  **4 µs per frame**. In headless Chrome with the GPU delegate, MediaPipe detection measured
  ~10–12 ms per frame on the fake camera device, and zero network requests were made after load.
- **Extractor.** The video path (seek → detect → gap-fill → segment) ran on a generated WebM.
  The step editor, save, export and import all work.
- **Rep log.** Save with consent, then per-skill history: trend line with crosshair tooltip,
  step × rep matrix, best/last/Δ/trend tiles, delete and export.

## What's shaky

- **No test used real hands.** Every accuracy number above comes from a synthetic hand model.
  Real MediaPipe output on a hand gripping rope is noisier and drops fingers more often.
- **Score calibration** (`c50 = 0.3`, the cost that maps to 50 %) was tuned on synthetic data.
  Good real performances will probably score in the 60s–80s rather than the 90s. Different hand
  proportions between you and the expert also cost a few points. Edit `scoring.c50` in a pack
  to adjust.
- **Step splitting needs pauses.** A fluid tutorial with no stops between moves comes out as
  one or two steps, and you have to split them by hand.
- **Left/right wording.** "Raise your *left* hand" relies on MediaPipe's handedness labels plus
  a geometric check. It can be wrong for the first few seconds, or if you cross your arms for
  most of the rep. The HUD shows `L/R SWAPPED` when it auto-corrects.
- **POV videos** are rotated 180° to approximate a facing view, which ignores camera pitch. A
  steep over-the-shoulder angle will match less well than a front-on recording.
- **Main-thread inference.** 30 fps holds on a laptop GPU. On the CPU fallback (no WebGL2),
  expect a noticeably lower frame rate (not measured). The demo and the matcher are unaffected.
- **Extraction speed.** Frame-by-frame seeking is reliable but slow for long videos.
- The rope itself isn't tracked. Mimic judges your hands, not the knot.

## Next 5 improvements

1. **Calibrate on real data.** Record ~10 people tying square knots, then fit `c50` and the
   feature weights so the scores rank them the way a human judge would. Ship the result as
   per-skill defaults, plus a 10-second "warm-up" that measures each learner's own jitter.
2. **Worker inference.** Run MediaPipe in a Web Worker on an `OffscreenCanvas`/`ImageBitmap`
   pipeline. That frees the main thread for drawing and keeps 30 fps on slower machines.
3. **Use MediaPipe world landmarks** (metric, hand-centred 3D) for the finger features. The
   features currently come from image coordinates. World landmarks remove most of the
   camera-angle sensitivity, which would make POV and facing videos interchangeable.
4. **Rope awareness.** Add a lightweight segmentation of the rope near the hands, so the coach
   can check which end is over the other: the one mistake (granny knot) that hand pose alone
   only weakly separates.
5. **Faster, smarter extraction.** Decode with `requestVideoFrameCallback`/WebCodecs at full
   speed and resample to a fixed rate. Then suggest step boundaries from pose change as well
   as pauses, so fluid tutorials split correctly without manual edits.

## Project notes

- `PRD.md` has the plan and milestone checklist. `REVIEW.md` has the three review passes:
  what was wrong, how it was found and what changed.
- `BLOCKERS.md` doesn't exist because nothing needed three failed attempts.
- Work is on branch `feat/mimic-v1`, one commit per milestone or pass, not pushed.
