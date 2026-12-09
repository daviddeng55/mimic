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

## Pass 2

| # | Sev | Area | Issue | Fix |
|---|-----|------|-------|-----|
| 2.1 | H | Accuracy | **The 1€ filter made live landmarks worse, not better.** Parameters were picked by feel (minCutoff 1.2 Hz, β 0.02). β is in units of 1/velocity and the coordinates are image-normalised (velocities ≈ 0.5/s), so the filter never opened up during motion. Sweep on the synthetic learner (σ = 0.006): RMS landmark error raw 0.0085 → filtered **0.0242** (3× worse, pure lag). | Swept minCutoff × β; best is 1 Hz / β 40 → 0.0059 (−30 % vs raw). New defaults, documented, and a test that fails if the filter ever does worse than 0.8× raw. |
| 2.2 | M | Accuracy | The demo learner skipped the filter the camera uses, so demo scores did not reflect the real pipeline. | Camera and demo share one `smooth()` step. |
| 2.3 | M | Accuracy | **Left-handed learners were scored as wrong.** A left-hander ties the mirror image of a square knot, which is still a correct square knot, but the coach compared it with the right-handed expert. | `mirrorPack` (swap hands, flip x) plus a "Left-handed" toggle; the rep log stays filed under the original pack. Tests: a mirror-image performance scores ≥ 80 against the mirrored pack and ≥ 25 points lower against the original. |
| 2.4 | L | Perf | `StreamingDTW.push` created a closure per reference frame per camera frame (≈ 40 allocations/frame). | Hot loop inlined. Whole `CoachEngine.push` measured at ~4 µs/frame, against MediaPipe's ~10–20 ms: matching is < 0.1 % of the 33 ms budget. |
| 2.5 | L | UX | Extractor said "no pauses found — lower the sensitivity" when the real problem was no hands detected; playhead was left at the end after extraction; no hint that clicking the stage plays the video. | Specific empty-state message, playhead rewinds, HUD shows "click to play/pause". Verified end-to-end with a generated WebM in headless Chrome (GPU delegate, 60 frames). |
| 2.6 | L | A11y | Canvases had no text alternative; G / V / Esc shortcuts were undiscoverable. | `role="img"` + labels on canvases; key badges on toggles; Esc stops the session. |

## Pass 3

| # | Sev | Area | Issue | Fix |
|---|-----|------|-------|-----|
| 3.1 | H | Accuracy | **Learners were penalised for the expert's occlusions.** When a hand vanishes from the tutorial for more than the 0.2 s gap-fill (the rope or the other hand covers it), the distance treated "expert has no left hand" as ground truth and charged a learner who correctly showed theirs the full missing-hand cost. The expert frame is the reference, so a missing hand there means *unknown*. | `frameDistance(learner, expert)` is now asymmetric: only a hand the expert shows and the learner hides is penalised. Expert frames with no hands at all return a neutral 0.3 so DTW neither rushes into nor avoids them. Test: knocking the expert's left hand out for 1 s in every 3 s costs a good learner < 5 points. |
| 3.2 | M | UI | Dimension lines and angle labels piled on top of each other while the hands cross (most of the knot). | Wrist-to-wrist dimension lines are hidden under 1.6 palm units; angle labels already hide on small hands. |
| 3.3 | M | UI | At ≤ 1000 px the top bar wrapped ("REP / LOG", pack name in three lines). | Tabs never wrap; the pack/locality meta hides below 1000 px; brand text, sheet numbers and part of the title block hide below 640 px. |
| 3.4 | L | UI | Procedure list on the index sheet broke its text flow: the bold step name and the sentence after it landed in separate grid cells, so copy started mid-sentence ("— follow the cyan…"). | Each item is a heading + sentence block; copy rewritten as full sentences. |
| 3.5 | L | UI | In the single-column layout the expert inset stretched to full width (~700 px tall). | Inset capped at 460 px wide. |
| 3.6 | L | Demo | The synthetic demo learner was small in the 4:3 frame, hiding the angle labels. | Demo learner rendered at 1.45× (like someone near a laptop camera). |

### Known limits after three passes (not fixed; see README)

- MediaPipe runs on the main thread. Detection is ~10–20 ms on a laptop GPU, matching ~4 µs, so 30 fps holds, but a slow GPU or the CPU fallback will drop frames. Moving detection into a worker is the next perf step.
- Score calibration (`c50 = 0.3`) comes from the synthetic fixture. Real MediaPipe noise and person-to-person anatomy will lower scores for good performances somewhat; packs can override `scoring.c50`.
- Extraction seeks frame by frame: robust but ~2–4× slower than real time.
- Headless verification covered the camera path with Chrome's fake device (MediaPipe loads locally, GPU delegate, ~12 ms detection, no network requests) and the extractor with a generated WebM; no test used real hands.

---

# v2 review passes

Three passes over the finished v2 (`feat/mimic-v2`): **R1 bugs**, **R2 UX**, **R3 design**
(blueprint style). Same severity scale. Every fix was re-checked in headless Chrome; the
phone fixes with two pages streaming over real WebRTC (Chrome fake camera).

## R1 — Bugs

| # | Sev | Area | Issue | Fix |
|---|-----|------|-------|-----|
| R1.1 | H | Phone | **The phone's camera stayed on after the session ended.** When the laptop pressed Stop, the phone said "stopped" but kept capturing (camera light on, battery drain), and a failed connection left it the same way. | `endSession()` on the phone stops every track, drops the video, releases the wake lock. Verified: after Stop, the phone has no live tracks. |
| R1.2 | H | Phone | **A dropped phone froze the coach.** If the phone's tab closed, its screen locked or Wi-Fi blipped, the laptop kept "coaching" the last frame; WebRTC took ~18 s to report failure, and there was no way back short of a new QR code. | Three layers: the phone hangs up on `pagehide` (laptop notices in 0.5 s); a watchdog treats 3 s without a video frame as lost (4 s measured with a silent phone); both return to the QR panel **on the same code**, and the phone gets a Reconnect button. |
| R1.3 | H | Phone | **Reconnecting on the same code answered a stale offer.** The laptop re-read the first phone's consumed offer, answered it, and stopped listening, so the reconnecting phone waited forever. | The signalling store drops an offer once it is answered. Unit test added. |
| R1.4 | M | Rep log | With several learners on one device, "Delete all reps" deleted **every learner's** reps for the skill while the sheet showed only one learner's. | The rep log has a learner filter (defaults to the current learner) and the button deletes exactly the reps shown ("Delete these reps", names the learner in the confirm). |
| R1.5 | M | Editor | Unsaved edits were lost silently when switching sheets (only a page reload was guarded). | Drafts are kept in `sessionStorage` when you leave the editor and restored on return ("Restored your unsaved edits"). |
| R1.6 | M | Instructor | CSV opened in Excel showed "ChloÃ©": no byte-order mark. | CSV is written as UTF-8 with BOM. |
| R1.7 | L | Coach | Switching to the phone camera while the calibration panel was open left the panel orphaned. | Opening the phone flow closes calibration first. |
| R1.8 | L | Editor | "Merge ↓" was enabled next to angle steps, where merging is undefined, and silently did nothing. | Disabled unless both steps are pose steps. |
| R1.9 | L | Onboarding | A left-handed newcomer who chose "Watch the demo" got the right-handed demo learner coached in mirror image (low scores on first contact). | The demo learner follows the chosen hand. |
| R1.10 | L | Rep log | The current learner appeared as "You" in the learner filter even after they entered a name. | Uses the learner's stored name. |

## R2 — UX

| # | Sev | Area | Issue | Fix |
|---|-----|------|-------|-----|
| R2.1 | M | Phone | On a laptop with Wi-Fi **and** a VPN/Ethernet interface the QR code could point at an address the phone can't reach, with no way to change it. | The QR panel lists every LAN address in an ADDRESS picker ("pick the one on your Wi-Fi") and redraws the code on change. |
| R2.2 | M | Layout | With the sixth tab, the top bar's pack readout wrapped into five lines between 1000 and 1260 px. | The readout hides below 1260 px (the title block at the bottom of the sheet still names the skill). |
| R2.3 | M | Instructor | At ≤ 1200 px the fail-rate chart and learner table sat side by side: learner names wrapped ("Ana / R.") and the most-failed label truncated to "T..". | They stack below 1200 px; learner names never wrap; the step label truncates but the MOST FAILED tag never does. |
| R2.4 | M | Editor | Built-in packs opened read-only, but the fields looked editable and nothing said what to do. | Disabled fields look disabled; on a built-in, **Duplicate** becomes the primary button (tooltip: "make an editable copy") and Save is hidden. |
| R2.5 | L | Editor | Angle-only packs (the rod) showed a dead Play button; the tolerance text for a 0° target read "within −4°–4°". | Play is hidden when there is no expert motion; the range is clamped at 0°. |
| R2.6 | L | Phone | The phone page lost its MIMIC header below 640 px (it shared the laptop's hide rule); before streaming, an empty status bar and a blank box showed. | Own header class; the status bar appears only once the laptop sends a status; the stage says CAMERA OFF until the camera runs. |
| R2.7 | L | Index | Angle-only packs showed "0:00.0 · 0 frames"; there was no way from the pack list to the editor. | "—" for packs without expert motion; an **Edit** button per pack. |
| R2.8 | L | Demo | DEMO.md said to pick the *sloppy* learner to show a tip, but sloppy scores 83 and never triggers one. | Script now uses *wrong* (tips within ~5 s, measured: "Bring your hands closer together."). |

## R3 — Design (blueprint style)

Checked every v2 surface against the v1 rules: thin lines, graph-paper grid, measurements
and dimension lines, mono labels, no rounded cards, no shadows, no decorative gradients, no
centred hero. `grep` finds no `border-radius` or `box-shadow` in v2 CSS; the only gradients
are graph-paper grids and the hatch pattern.

| # | Sev | Area | Issue | Fix |
|---|-----|------|-------|-----|
| R3.1 | M | Instructor | The fail-rate bars had no scale: a "long" bar could mean 5 % or 90 %. | A dimension line under the bars with ticks at 0, half and full scale; the scale rounds up to a multiple of 20 % so ticks read as whole numbers (0 · 10 · 20). |
| R3.2 | M | Instructor | The replay showed *where* the hands went but not *how long* each step took, which is the first thing an instructor wants. | A dimension chain under the replay stage: one segment per step, its width the time spent, labelled `S4 … 12.0s`; the current step is ruled in cyan and a click jumps there. Ben's granny-knot rep reads at a glance (S4 12 s, the others 2–3 s). |
| R3.3 | L | Editor / Instructor | The editor preview and the replay canvas lacked the edge rulers of the coach stage, so the three hand views looked like different apps. | All three draw the same rulers (0.25 / 0.50 / 0.75 marks) over the grid. |

Checked and already compliant (built that way during V4 / V7, listed so the check is on record):
the phone's status band is a solid paper-tone band with a 1 px rule (the first draft's
fade-to-black gradient was replaced before V4 was committed); the first-run dialog is a sheet
(graph-paper background, mono header with a `01 / 03` counter, lettered A/B/C schedule rows,
left-aligned copy), not a marketing modal.

### Known limits after the v2 passes (see README)

- No test used real hands, a real phone or a real rod: all v2 verification is synthetic
  (fixtures, rendered rod images, Chrome's fake camera streamed over real WebRTC).
- The phone link needs both devices on one LAN segment without client isolation; there is no
  STUN/TURN by design (nothing leaves the network).
- `npm run phone` uses a self-signed certificate: each phone must accept a browser warning once.
- Thick pipes under ~15° bend can read as straight; the rod detector expects a single dominant rod.
