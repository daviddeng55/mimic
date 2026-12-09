# Mimic — 60-second demo

A script for showing Mimic to someone in one minute. It works on a laptop with **no camera
and no video file**, using the demo mode and bundled sample data. Where a camera or phone
makes the moment better, the camera version is given as an alternative.

**Before you start (once, ~10 s):** `npm install && npm run dev`, then open
<http://localhost:5173>. For a clean first-run experience use a private window. If you will
show the phone camera, run `npm run phone` instead and open the `https://` URL it prints.

| Time | Do | Say |
|---|---|---|
| **0:00** | Open the app. The first-run intro appears. | "Mimic learns a hand skill from **one** expert video and then coaches anyone through it, live, on a laptop or phone. Everything runs on this machine." |
| **0:07** | **Next** → type a name → **Next** → **Start demo**. | "No camera needed for this. A simulated learner is about to tie a square knot." |
| **0:12** | The coach sheet runs the demo learner. Point at the cyan dashed hands, then the score panel. | "Cyan is the expert, white is the learner. Each step is matched with dynamic time warping, so speed doesn't matter, only shape. Scores come in as each step finishes." |
| **0:22** | Click **wrong** in the DEMO LEARNER row. Within ~5 s a tip appears in the NOTE bar (and is spoken if Voice tips is on), e.g. "Bring your hands closer together." | "When the learner drifts, it says what to fix: a short, specific tip, not just a red score." |
| **0:30** | Switch the skill pack to **Rod bend 45° → 90°** (top right). The rod scene starts. | "Second skill: it's object-aware. A line detector finds the rod and measures the bend, here graded 45° then 90° ± 3°. A stand-in for conduit bending." |
| **0:40** | Tab **06 Instructor**. Point at the tile "Most-failed step" and the FINDING line. | "The instructor sees the whole class. Ben keeps failing step 4: he's tying a granny knot." |
| **0:47** | Click **Replay** on a row with an orange `47*`. | "Replay any rep against the expert ghost, so you can see exactly where it goes wrong." |
| **0:53** | Close the replay, scroll to **Schedule G**, click **Download dataset (.zip)**. | "And every rep exports as a LeRobot dataset with a dataset card: human demonstrations for training robots, from the same sessions." |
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
