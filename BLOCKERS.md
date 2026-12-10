# Blockers

Things the night build could not do alone, and what was done instead.

## B1 · No real video to evaluate on (06:03)

**Blocked:** measuring Mimic on real people. The repo has no expert tutorial videos and no
recordings of learners, and the build runs without a camera or network. So two things are
untested against reality:

- **Extraction from a real tutorial** (MediaPipe on a real video → step splitting → skill pack).
- **Coaching a real person** (real MediaPipe noise, real mistakes, real lighting).

**Instead:** every accuracy number in EVAL.md and PROGRESS.md comes from simulated learners
in front of simulated cameras (closed loop: the learner reacts to the coach). The simulator now
also turns the camera (roll, tilt, yaw), because that was the largest gap between the eval and a
real desk. The browser paths (worker MediaPipe, phone camera over WebRTC, the 60-second demo)
are covered by e2e tests with a fake camera.

**To unblock:** record 5–10 learners doing the square knot on a laptop webcam (right and wrong,
with notes of what went wrong), plus one or two real expert tutorials, and add them as a
labelled set next to the synthetic one (`eval/`).

- 09:14 — e2e `phone-rep` timed out once ("the rep completing", 60 s) in a full `npm run e2e`
  run; it passed 6/6 times alone (with and without the loop-13 change) and 40/40 on the next
  full run. Looks like load-dependent timing in the two-tab phone test, not a coach regression.
  Not fixed; watch for it.
- 09:17 — a full `npm run e2e` timed out once in `demo-tour` ("waiting for the rod chapter") and
  once in `phone-rep` ("the phone session ending"); the next full run was 40/40. Two Claude
  sessions were running evals at the time, so this is load-dependent timing again.

