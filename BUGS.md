# Bugs

Found by the edge-case tests in [`tests/edgecases.test.ts`](tests/edgecases.test.ts) (no hands,
one hand, fast motion, low light), which drive the live pipeline after MediaPipe (confidence gate →
side stabiliser → teleport gate → 1€ filter → coach engines) with synthetic landmarks shaped like
MediaPipe's failure modes. Each bug was fixed in its own commit, together with the test that
exposed it.

Edge cases that already behaved and are now pinned by tests: an empty scene never starts a rep or
tips; hands vanishing mid-step neither advance nor time out the step, and the "show your hands"
tip is rate-limited; tracking forgets a hand after `lostSec`; calibration asks for hands and
refuses a dark scene; a lone hand whose label flips every frame keeps one side; a one-handed
learner is told to show the other hand; one hand leaving for 1 s costs a few points; 2× speed and
an ≈ 8 fps irregular detector still complete the rep; the 1€ filter follows a fast sweep within
half a palm; dim, jittery tracking with 15 % dropouts still completes a good rep.

| ID | Edge case | Symptom | Cause | Fix |
|---|---|---|---|---|
| B1 | Fast motion | A fast-moving hand that MediaPipe misses for a single frame (motion blur) was dropped for ~0.15 s, three more frames, before tracking resumed. | The teleport gate measured the jump from the last accepted position, which is stale after a missed frame, against a fixed per-frame limit; and a jump was only "confirmed" if the next detection was within 1 palm of it, which a moving hand never is. | `core/tracking.ts`: the allowance is `maxJumpPalms` × frames elapsed since the last sighting (frame interval learned from the stream, capped at 3), and a pending jump is confirmed when the next detection continues from it at a plausible speed (≤ `maxJumpPalms`). A far misdetection right after a missed frame is still rejected (test). |
| B2 | Low light | With MediaPipe's confidence hovering around 0.5 (dim scene), a steady hand was reported only ~42 % of frames: it flickered in and out, the coach kept holding/dropping it and the overlay blinked. | The confidence gate was a single hard threshold (`minScore` 0.5). | `core/tracking.ts`: hysteresis. A detection within 1.5 palm widths of a hand tracked in the last `holdSec` passes at `keepScore` (0.35); new detections still need 0.5, so a weak detection somewhere else is not a hand (test). Now ≥ 90 % tracked. |
| B3 | Low light / one hand | A hand detected only every other frame (dim light, motion blur, a hand at the frame edge) got no smoothing at all: its landmark error equalled the raw jitter, exactly when jitter is worst. | `HandTracking` reset a side's 1€ filter on every frame that side was missing, so each sighting restarted the filter from the raw value. | `core/tracking.ts`: the filter is kept while the hand is `held` (gap ≤ `holdSec`) and reset only once it is `lost`/`absent` (or on a confirmed teleport, as before). Error now < 0.7 × raw. |
| B4 | One hand | When MediaPipe reported one hand twice (two detections on the same hand, labelled Left and Right: it happens with a single hand in view and `numHands: 2`), the coach saw two hands on top of each other: it scored a phantom second hand, drew two skeletons and the inter-hand spacing was 0. | Nothing removed duplicate detections; the side stabiliser simply gave the second copy the other side. | `core/handAssign.ts`: `dedupe()` drops a detection whose every landmark is within 0.3 hand-lengths of a more confident one (a duplicate is ≈ 0.1; two real hands, even clasped, are far above). Tested against clasped mirrored hands and every two-hand frame of the expert square knot: never merged. |
| B5 | No hands | In auto handedness, a learner who showed their hands for a moment and then stepped out of view was committed to "right-handed" 10 s later on no evidence; a left-hander coming back was then coached against the wrong mirror image for the whole rep. | `HandedCoach` decided after `decideAfterSec` of *rep* time, which keeps running while nobody is in view (both hypotheses then tie and the tie goes to "as recorded"). | `core/handedCoach.ts`: only time with hands in view counts toward the decision; it still decides when step 1 finishes. |
