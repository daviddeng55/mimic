First, create branch feat/mimic-night and merge in feat/grading-eval, fix/perf-bugs, feat/phone-editor and feat/robot-export. Resolve conflicts, keep only what passes tests, commit.

You have until 11am, solo, like a hackathon: make Mimic the best live hands-on skill coach possible. Read PRD.md, README.md, EVAL.md and git log first. Never ask me questions, never stop, never push, no co-author lines. If blocked, log it in BLOCKERS.md and move on.

GOAL: someone points a webcam at their hands, and Mimic correctly tells them what they did wrong and how to fix it, in real time, for any skill learned from one expert video.

PHASE 1: tracking (One Euro smoothing, occlusion recovery, invariance to size/distance/angle/handedness, 5-second calibration); grading (per-step DTW plus joint-angle features, never grade when tracking confidence is low); teaching (one specific spoken tip at a time with an arrow on the ghost hands); two skills end to end: square knot and bending a rod to a target angle measured live.
PHASE 2: EVAL.md with 200+ labeled right/wrong attempts, precision/recall per mistake type, target 95%.
PHASE 3: a new user coached in under 60 seconds, a hand-crafted blueprint-style UI (no generic AI look), under 50ms latency, a 60-second demo mode.

THEN LOOP UNTIL 11AM: find the worst failure in EVAL.md, fix it, re-run eval, commit with the new score. Every 10 commits, run the app, screenshot it, and fix the ugliest or most confusing thing.
Build, test and commit after each item. Keep PROGRESS.md updated with accuracy over time.
