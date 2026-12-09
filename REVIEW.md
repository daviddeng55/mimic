# Code review log

Three strict review passes over the finished v1, focused on matching accuracy, performance
(30 fps target) and UI polish. Each issue lists what was wrong, why it matters and what changed.
Severity: **H** = wrong results or broken flow, **M** = noticeable quality or perf cost, **L** = polish.

## Pass 1

| # | Sev | Area | Issue | Fix |
|---|-----|------|-------|-----|
| 1.1 | H | Accuracy | **Hand dropout tanked scores.** MediaPipe loses a hand for a few frames whenever the rope or the other hand occludes it, which is constant while tying a knot. Each lost frame was scored as "hand missing" (distance 0.9). Measured: 10 % dropout took a perfect learner from 95 % to 83 %, 20 % to 73 %. | `CoachEngine` holds a missing hand at its last pose for up to 0.4 s (causal). 20 % dropout now scores within 1 point of a clean run. Regression test added. |
| 1.2 | H | Accuracy | **A learner who did nothing could pass a step.** Holding the start pose then leaving the frame "completed" step 1 at 38 %: with no hands every expert frame is equally bad, so open-end DTW jumped to the end and the pass floor (30 %) accepted it. | (a) No DTW update while no hand is in view — progress freezes and a "bring both hands back" tip is offered instead; (b) a step's whole-step alignment must now span ≥ 50 % of the expert's duration in learner time (`StreamState.fullSpan`), so it cannot be matched by a few frames; (c) pass floor raised to 45 %. Two regression tests (static learner, learner leaves). |
| 1.3 | H | Flow | **Steps timed out while the learner was off camera** (e.g. picking up the rope), ending the rep with zeros. | Timeouts count only time with a hand in view (`pauseWhenNoHands`). Test added. |
| 1.4 | M | Accuracy | **One hand completely wrong still scored ~70 %**: per-frame distance was a mean over hands, so a perfect right hand hid an open left hand. | Per-frame distance is now a weighted RMS of the per-hand and inter-hand terms. One-hand-wrong drops to ~60 % live (tip fires), good/wrong separation unchanged (S1 tests). |
| 1.5 | M | Accuracy | Streaming DTW progress ran ahead of the learner: a long path's mean cost barely moves when bad cells are appended, so "furthest frame within slack of the best" overshot (0.72 instead of 0.5 mid-way in the unit test). | Progress score adds the current local mismatch and shrinks short paths towards a prior cost (`(D + 0.3·4)/(L + 4)`), so a 1-frame "fresh start" cannot beat an alignment that explains the whole motion. |
| 1.6 | H | UI | **Overlay misaligned with the video**: `max-height` on the stage broke its aspect ratio; the canvas stretched non-uniformly while the video was cropped (`object-fit: cover`). Skeletons sat off the hands. | Stage width is derived from the camera aspect and viewport height; video uses `object-fit: fill` on a box of exactly its aspect; `fitCanvas` sizes from the laid-out box. |
| 1.7 | M | Perf | Grid + rulers (~110 stroke calls) were redrawn on every camera frame; the expert inset redrew at 60 Hz although it only changes at the pack's 15 fps. | Static layers are painted once into a cached canvas (`cachedLayer`) and blitted; the inset redraws only when its frame changes. |
| 1.8 | M | Perf/UX | HUD detection time was dominated by MediaPipe warm-up (first call ≈ 6 s) — it read 650 ms for a minute. | The first frames are excluded from the FPS/latency averages (now reads ~12 ms). |
| 1.9 | M | Robustness | Rep recording was unbounded (a 10-minute session ≈ 7 MB in IndexedDB). | Landmarks are recorded for the first 180 s of a rep (scores continue). |
| 1.10 | L | UX | First spoken tip could not come before 7 s into a rep (cooldown seeded at rep start). | First tip possible after 2 s. |
| 1.11 | L | UX | The demo learner type could only be picked before starting. | A "Demo learner" switch sits in the control row while a demo runs; changing it restarts the rep. |
| 1.12 | L | Data | Importing a pack whose id already exists silently overwrote it. | Collisions get a fresh id and a "(copy)" suffix. |
| 1.13 | L | UX | Extraction showed rate but no time remaining. | Status line shows an ETA. |
| 1.14 | L | Code | `endRep(_why)` took an unused argument. | Removed. |
