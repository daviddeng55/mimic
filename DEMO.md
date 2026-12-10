# Mimic — 60-second demo

A script for showing Mimic to someone in one minute. It works on a laptop with **no camera
and no video file**, using the demo mode and bundled sample data. Where a camera or phone
makes the moment better, the camera version is given as an alternative.

**Before you start (once, ~10 s):** `npm install && npm run dev`, then open
<http://localhost:5173>. For a clean first-run experience use a private window. If you will
show the phone camera, run `npm run phone` instead and open the `https://` URL it prints.

**Fastest:** click **▶ 60-second demo** on the index sheet (or open `#/coach?demo=tour`). It runs
by itself with captions: a learner ties the square knot and goes wrong, the coach names each
mistake, draws an arrow to the fix and replays the step on the ghost, the learner gets it right;
then the rod bend measured live; then an end card (*Try it with your camera*). It ends in about
50 s. The script below is the same minute with you talking over it.

| Time | Do | Say |
|---|---|---|
| **0:00** | Open the app. The first-run intro appears. Choose **Watch the 60-second demo** (page 3), or close it and click **▶ 60-second demo**. | "Mimic learns a hand skill from **one** expert video and then coaches anyone through it, live, on a laptop or phone. Everything runs on this machine." |
| **0:05** | The knot starts. Point at the cyan dashed hands, then the white ones. | "Cyan is the expert, white is the learner. Each step is matched with dynamic time warping, so speed doesn't matter, only shape." |
| **0:10** | The first mistake: the caption says *what went wrong*, an amber arrow points from the learner's hand to the ghost's, the ghost replays the step, the NOTE bar shows the tip. | "Not just a red score: it says what's wrong (here the hand is open, it should grip) and points at the fix." |
| **0:14** | The caption turns to *fixed*. Two more mistakes follow (a flipped palm, an unfinished pull). | "The learner took the tip, and the step passes. One tip at a time, spoken if Voice tips is on." |
| **0:36** | The rod chapter. Point at the angle readout and the target arc. | "Second skill, object-aware: it finds the rod and measures the bend live, graded 45° then 90° ± 3°. A stand-in for conduit bending." |
| **0:50** | End card. Click **Close**, tab **06 Instructor**, point at "Most-failed step". | "The instructor sees the whole class, can replay any rep against the ghost, and export every rep as a LeRobot dataset." |
| **1:00** | — | "One video in, a coach out." |

## Camera alternatives (if you have 15 more seconds)

- **Webcam (0:12):** in the intro choose **Calibrate** instead of the demo. Hold both open hands
  up for 3 s; the coach then retargets the expert to your hand proportions. Follow the ghost.
- **Phone (0:30):** on the coach sheet click **Use phone camera**, scan the QR code with a
  phone on the same Wi-Fi, accept the local certificate and tap **Start camera**. The HUD shows
  `● PHONE`, and the phone screen shows the current step and live score.
- **Pack editor (any time):** tab **03 Edit**, drag a step edge on the timeline and set that
  step's tolerance or tip. **Save**, then coach with it.

## If something goes wrong

- **The intro doesn't appear:** it shows once per browser. Use **Show the intro again** on
  the index sheet, or a private window.
- **The instructor sheet is empty:** click **Load sample class** (top right of that sheet).
- **No voice:** tick **Voice tips** on the coach sheet; some browsers need one click on the
  page before they will speak.
- **The phone can't connect:** it must be on the same Wi-Fi, and the laptop must be serving
  `npm run phone` (HTTPS). Some guest and office networks block devices from reaching each other.
