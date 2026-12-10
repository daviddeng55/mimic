# Mimic robot-learning dataset: schema

**Profile `mimic.hands/1`** on top of **LeRobot `v2.1`**.

Mimic exports learner reps as a robot-learning dataset. Each rep becomes one episode, with these
values on every frame:

- timestamps
- 21 MediaPipe landmarks for each hand
- the step being performed and its label
- the step's score and whether it passed
- whether the whole episode succeeded

This document is the contract. `src/core/datasetValidate.ts` checks it, and
`npm run validate:dataset` runs that check from the command line. A test
(`tests/datasetSchemaDoc.test.ts`) fails if a feature, an episode field or a validator code is
missing from this page.

- Exporter: `src/core/dataset.ts` (`buildDataset`). In the app it is **Rep log → Instructor →
  Schedule G → Download dataset**.
- Validator: `src/core/datasetValidate.ts` (library) and `scripts/validate-dataset.ts` (CLI). The
  validator shares no code with the exporter, so a writer bug can't hide behind the same bug in
  the checker.

---

## 1. Which reps are included

**Every saved rep with at least one landmark frame** becomes one episode. That includes reps that
were stopped early, timed out or failed. They are labelled as fails, not dropped, because
negative examples are data too.

- **Ordering.** Episodes are ordered by recording time (`createdAt`, then rep id).
  `episode_index` 0 is the oldest.
- **Reps with no frames.** A rep with zero frames has nothing to put in an episode. It is left
  out, and the dataset card says how many were left out.
- **Instructor view filters.** The view can narrow the export to one skill or one learner, or to
  finished reps only. **Every rep** ignores those filters and exports every rep currently in the
  rep log, sample reps included if they are loaded. Sample reps are marked `synthetic`.

## 2. Layout

```
mimic-dataset/
├─ README.md                       dataset card (Hugging Face front matter)
├─ meta/
│  ├─ info.json                    schema: features, fps, totals, paths, Mimic block
│  ├─ tasks.jsonl                  task_index → task text (one task per skill)
│  ├─ episodes.jsonl               one line per episode: length, task, success, scores, learner
│  ├─ episodes_stats.jsonl         per-episode min / max / mean / std / count of each numeric feature
│  ├─ stats.json                   the same, pooled over the dataset
│  └─ steps.json                   step labels and kinds per task
└─ data/chunk-000/
   ├─ episode_000000.parquet       frames of episode 0
   └─ …
```

The download is a zip with everything under one `mimic-dataset/` folder. There are no videos
(`total_videos: 0`, `video_path: null`). Chunks hold 1,000 episodes each.

## 3. Frame features (Parquet columns)

Each episode file has exactly these 14 columns, in this order. The physical Parquet type is
given for readers that don't use LeRobot. All columns are non-null.

| Feature | dtype | shape | Parquet | Meaning |
|---|---|---|---|---|
| `observation.state` | float32 | [128] | list\<float\> | Both hands' landmarks and presence flags. See §4. |
| `action` | float32 | [128] | list\<float\> | The **next** frame's `observation.state`. The last frame repeats its own state. No robot was driven: this is the behaviour-cloning target. |
| `observation.bend_angle` | float32 | [1] | float | Measured rod bend in degrees on angle steps; NaN on pose steps and when no rod was seen. |
| `timestamp` | float32 | [1] | float | Seconds since the episode start, exactly `frame_index / fps`. |
| `frame_index` | int64 | [1] | int64 | 0 … length−1 within the episode. |
| `episode_index` | int64 | [1] | int64 | This episode's index (same on every row). |
| `index` | int64 | [1] | int64 | Global frame index, contiguous across episodes in episode order. |
| `task_index` | int64 | [1] | int64 | Row of `meta/tasks.jsonl` (same on every row). |
| `step.index` | int64 | [1] | int64 | 0-based step the learner was on. **-1** means the coach was still waiting for the first step. |
| `step.label` | string | [1] | UTF-8 | That step's name; `""` when `step.index` is -1. |
| `step.score` | float32 | [1] | float | Final 0–100 score of that step in this rep; **NaN** if the rep ended before the step was scored (or `step.index` is -1). |
| `step.success` | bool | [1] | boolean | Whether that step **passed** (§6). False when `step.index` is -1 or the step was never scored. |
| `next.done` | bool | [1] | boolean | True on the last frame only. |
| `next.success` | bool | [1] | boolean | True on the last frame of a **successful** episode, false everywhere else (gym / LeRobot convention). |

`meta/info.json` → `features` declares the same 14 entries (dtype, shape, names). Only
`observation.state`, `action` and `observation.bend_angle` have `names`. The others have
`names: null`.

## 4. `observation.state`: two hands × 21 landmarks

```
index        0 … 62          63 … 125          126            127
           left hand        right hand     left.present   right.present
           21 × (x,y,z)     21 × (x,y,z)
```

Value `k` of landmark `i` (k = 0, 1, 2 for x, y, z) on hand `h` (0 = left, 1 = right) is at
`h·63 + i·3 + k`. `names` in `info.json` spells this out, for example `left.wrist.x`,
`right.index_tip.y`, `right.present`.

Landmark order (MediaPipe Hands), also in `info.json` → `mimic.landmarks`:

| i | landmark | i | landmark | i | landmark |
|---|---|---|---|---|---|
| 0 | wrist | 7 | index_dip | 14 | ring_pip |
| 1 | thumb_cmc | 8 | index_tip | 15 | ring_dip |
| 2 | thumb_mcp | 9 | middle_mcp | 16 | ring_tip |
| 3 | thumb_ip | 10 | middle_pip | 17 | pinky_mcp |
| 4 | thumb_tip | 11 | middle_dip | 18 | pinky_pip |
| 5 | index_mcp | 12 | middle_tip | 19 | pinky_dip |
| 6 | index_pip | 13 | ring_mcp | 20 | pinky_tip |

**Coordinates.**

- x and y are normalised image coordinates, 0–1 with the origin at the top left. They are in
  the camera's own frame, not the mirrored preview.
- z is depth relative to the wrist, on roughly the same scale as x.
- The units are not isotropic. Multiply x by the episode's `camera_aspect` (width / height) to
  get them.

**Left and right** are the tracker's labels after Mimic's side stabiliser. A learner who chose
the mirror-image ("left-handed") form of the skill has `handed: "left"` in `episodes.jsonl`.

**Presence.**

- `*.present` is exactly 0 or 1.
- An absent hand's 63 values are all exactly 0.
- A present hand is never all zeros.

Short tracking dropouts are recorded as absent. Mimic's live coach holds the last pose over
them, but the dataset does not.

## 5. Sampling and timestamps

Reps are recorded at about 15 fps with uneven gaps, then resampled to exactly `fps` (15 by
default). Tick k at time k / fps takes the **nearest recorded frame**. There is no
interpolation, so no pose is invented.

Two consequences:

- `timestamp` equals `frame_index / fps` exactly (float32). LeRobot's 1e-4 s tolerance holds.
- Episode length is ⌊(last t − first t) · fps⌋ + 1, so a rep with one recorded frame is a
  1-frame episode.

## 6. Steps, success and fail

**Step labels.**

- `step.index` refers to the skill's steps.
- `meta/steps.json` maps `task_index` to `{ "skill_id", "steps": [labels…], "kinds": ["pose" | "angle" | "unknown"…] }`.
- A frame's `step.label` is the label the learner was coached with: the rep's own step result,
  or the `steps.json` label if that step was never scored.
- A pack may have been renamed or extended since an old rep was recorded, so `steps.json` covers
  every index any episode uses.

**A step passes** when it was completed and its score is at least the pass mark
(`info.json` → `mimic.step_pass_score`, currently **60**). Completed means the learner reached
the step's end; it was not skipped or timed out. This is the same rule the instructor view uses
for its fail rate and "most-failed step". The exporter imports that rule; it does not define its
own.

**An episode succeeds** when both of these hold:

- the rep reached the end of the skill (`rep_completed`);
- every step passed (`failed_steps` is empty).

Anything else is a fail:

- the rep was stopped early;
- a step was skipped or timed out;
- a step scored below the pass mark.

Where success and fail appear:

| Where | Field | Granularity |
|---|---|---|
| `meta/episodes.jsonl` | `success`, `failed_steps`, `step_scores[].passed` | episode / step |
| Parquet | `step.success` | the step each frame belongs to |
| Parquet | `next.success` | last frame of a successful episode |

## 7. `meta/episodes.jsonl`

One JSON object per line, in `episode_index` order.

| Field | Type | Meaning |
|---|---|---|
| `episode_index` | int | 0 … total_episodes−1, contiguous. |
| `tasks` | [string] | One task text, matching a line of `tasks.jsonl`. |
| `length` | int | Number of frames (≥ 1). |
| `skill_id` | string | Mimic skill pack id. |
| `success` | bool | Episode success (§6). |
| `failed_steps` | [int] | Steps that did not pass. For a rep that stopped early, this includes the steps it never reached. |
| `steps_reached` | [int] | Distinct `step.index` values ≥ 0 that occur in the frames. |
| `learner` | string | `learner_01`, … (pseudonym), or the learner's name if the exporter turned pseudonyms off. |
| `recorded_at` | string | Recording date (YYYY-MM-DD, day precision only). |
| `source` | string | `camera`, `phone`, `demo` or `sample`. |
| `source_rep_id` | int \| null | The rep's id in the exporting device's local rep log (for tracing; null for generated reps). |
| `synthetic` | bool | Generated motion (sample class or demo), not a person. Filter these out for anything about real people. |
| `handed` | string | `right` (as the expert) or `left` (mirror image). |
| `camera_aspect` | number \| null | Camera width / height. |
| `duration_s` | number | Rep duration as recorded, in seconds. |
| `rep_total` | number | Mimic's duration-weighted total score, 0–100. |
| `rep_completed` | bool | The rep reached the end of the skill (steps may still have failed). |
| `step_scores` | [object] | One per scored step: `index`, `label`, `score` (0–100), `completed`, `passed`, `duration_s`. |

## 8. Other meta files

**`meta/info.json`** holds the LeRobot v2.1 fields:

- `codebase_version: "v2.1"`, `robot_type: "human_hands_mediapipe21"`, `fps`
- `total_episodes`, `total_frames`, `total_tasks`, `total_videos`, `total_chunks`, `chunks_size`
- `splits: {"train": "0:N"}`, `data_path`, `video_path`, `features`

It also has a `mimic` block: `{ "profile": "mimic.hands/1", "step_pass_score": 60, "landmarks": […21 names] }`.

**`meta/tasks.jsonl`** has one `{ "task_index", "task" }` line per skill. The task text is the
pack name, plus its description when it has one.

**`meta/episodes_stats.jsonl`** has one `{ "episode_index", "stats": { feature: { min, max, mean, std, count } } }`
line per episode, covering every numeric feature. String features (`step.label`) have no stats,
as in LeRobot. NaN values are ignored, and a dimension with no values gets `null`. `count` is
`[n]`, the number of non-NaN samples.

**`meta/stats.json`** holds the same statistics pooled over all episodes (count-weighted). Older
LeRobot readers use it. It is `{}` for an empty dataset.

## 9. Validation

```bash
npm run validate:dataset -- ~/Downloads/mimic-lerobot-all.zip      # a zip …
npm run validate:dataset -- path/to/mimic-dataset                  # … or an unzipped folder
node scripts/validate-dataset.ts DATASET [--json] [--strict] [--no-stats] [--max N]
```

| Option | Effect |
|---|---|
| `--json` | Print the full report (`ok`, `errors`, `warnings`, counts). |
| `--strict` | Treat warnings as failures. |
| `--no-stats` | Skip recomputing per-episode stats from the data. This is faster on big datasets. |
| `--max N` | Show at most N issues with the same code per file (default 5), then a count of the rest. |

Exit status is 0 for valid, 1 for invalid, and 2 for bad usage or an unreadable input. The CLI
needs Node 22.18 or newer: it runs the TypeScript directly.

The instructor view runs the same validator on every export before it downloads, and refuses
to save a dataset that fails.

The validator detects the Mimic profile from `info.json` → `mimic.profile` (or
`robot_type: human_hands_mediapipe21`). Any other LeRobot v2.0 / v2.1 dataset gets the generic
checks only.

### Issue codes

Errors make a dataset invalid. Warnings don't, unless you pass `--strict`. The **Profile**
column marks checks that run only for `mimic.hands/1`.

| Code | Level | Profile | Checks |
|---|---|---|---|
| `file.missing` | error (warning for `stats.json` in v2.1 and for `README.md`) | | `info.json`, `tasks.jsonl`, `episodes.jsonl`, `episodes_stats.jsonl` (v2.1), `stats.json` (v2.0), every episode's Parquet file. |
| `file.extra` | warning | | A Parquet file under `data/` that no episode points to. |
| `json.parse` | error | | A meta JSON file does not parse. |
| `jsonl.parse` | error | | A JSONL line does not parse. |
| `info.type` | error | | `info.json` is not an object. |
| `info.version` | error | | `codebase_version` is not `v2.0` / `v2.1`. |
| `info.fps` | error | | `fps` is not a positive number. |
| `info.totals` | error | | The `total_*` and `chunks_size` fields are not integers or disagree with the files (episodes, frames, tasks, chunks). |
| `info.data_path` | error | | `data_path` is not a template containing `{episode_index…}`. |
| `info.splits` | error | | A split is not `"start:end"` within the episode count. |
| `info.features` | error | | `features` is not an object. |
| `feature.type` | error | | A feature entry is not an object. |
| `feature.dtype` | error | | Unknown dtype. |
| `feature.shape` | error / warning | | The shape is not a list of positive integers (error), or is multi-dimensional, in which case only its first dimension is checked (warning). |
| `feature.names` | error | | `names` length ≠ shape, or `names` is the wrong type. |
| `feature.required` | error | | A LeRobot base feature (`timestamp`, `frame_index`, `episode_index`, `index`, `task_index`) is missing or has the wrong type. |
| `feature.video` | warning | | The dataset has video features, which this validator does not check. |
| `tasks.index` | error | | `task_index` is not 0, 1, 2, … in order. |
| `tasks.text` | error | | A task text is empty or not a string. |
| `tasks.unique` | error | | Two tasks have the same text. |
| `episodes.type` | error | | An episode line is not an object. |
| `episodes.index` | error | | `episode_index` is not 0, 1, 2, … in order. |
| `episodes.length` | error | | `length` is not a positive integer. |
| `episodes.tasks` | error | | `tasks` is empty, or names a task that is not in `tasks.jsonl`. |
| `parquet.read` | error | | The file is not readable Parquet. |
| `parquet.column` | error | | A declared feature has no column, or a column is not declared. |
| `parquet.type` | error | | The physical type or list-ness does not match the feature's dtype and shape. |
| `parquet.rows` | error | | The row count ≠ the episode's `length`. |
| `parquet.frame_index` | error | | `frame_index` ≠ the row number. |
| `parquet.episode_index` | error | | `episode_index` ≠ the episode. |
| `parquet.index` | error | | `index` is not globally contiguous. |
| `parquet.task_index` | error | | `task_index` ≠ the episode's task. |
| `parquet.timestamp` | error / warning | | Consecutive timestamps are not 1/fps apart within 1e-4 s (error), or the first timestamp is not 0 (warning). |
| `parquet.done` | error | | `next.done` is true anywhere but the last frame, or false there. |
| `parquet.shape` | error | | A vector has the wrong length. |
| `parquet.finite` | error | | NaN or infinity inside a vector feature. |
| `parquet.value` | error | | A scalar has the wrong JS type (string, bool or integer). |
| `stats.missing` | error | | A numeric feature has no stats. |
| `stats.shape` | error | | `min` / `max` / `mean` / `std` / `count` are malformed or have the wrong length, or a stats line is malformed. |
| `stats.count` | error | | The number of stats lines ≠ the number of episodes, or `count` exceeds the frame count. |
| `stats.order` | error | | Not `min ≤ mean ≤ max`. |
| `stats.value` | error | | A stored min, max or mean differs from the value recomputed from the Parquet data. |
| `profile.unknown` | warning | | An unknown `mimic.profile`; only the LeRobot checks were run. |
| `profile.info` | error | ✓ | The `mimic` block is missing, `step_pass_score` is not in 0–100, or `landmarks` is not the 21 names in order. |
| `profile.feature` | error | ✓ | A profile feature (§3) is missing or has the wrong dtype or shape, or the state/action `names` are wrong. |
| `profile.episode` | error | ✓ | `success`, `rep_completed`, `failed_steps`, `step_scores`, `learner` or `synthetic` is missing or malformed. |
| `profile.score` | error | ✓ | A step score is outside 0–100. |
| `profile.success` | error | ✓ | `passed` disagrees with `completed` and the score; `failed_steps` disagrees with `passed`; or `success` ≠ `rep_completed` ∧ no failed steps. |
| `profile.steps` | error | ✓ | `steps.json` is malformed or misses a task. |
| `hands.presence` | error | ✓ | A presence flag is not 0 or 1. |
| `hands.padding` | error | ✓ | An absent hand has non-zero landmarks. |
| `hands.empty` | error | ✓ | A present hand has all-zero landmarks. |
| `hands.range` | warning | ✓ | A present hand's x or y is outside −0.5 … 1.5. |
| `hands.action` | error | ✓ | `action` ≠ the next frame's state (or, on the last frame, its own state). |
| `hands.bend` | error | ✓ | `observation.bend_angle` is neither NaN nor within ±360°. |
| `steps.index` | error | ✓ | `step.index` < -1, or past the task's steps in `steps.json`. |
| `steps.label` | error | ✓ | `step.label` is empty for a real step, non-empty for -1, or differs from the episode's (or `steps.json`'s) label. |
| `steps.order` | warning | ✓ | `step.index` goes backwards within an episode. |
| `steps.score` | error | ✓ | `step.score` differs from the episode's score for that step, or is not NaN for an unscored step. |
| `steps.success` | error | ✓ | `step.success` ≠ that step's `passed`. |
| `steps.next_success` | error | ✓ | `next.success` is not "last frame ∧ episode success". |
| `steps.reached` | error | ✓ | `steps_reached` ≠ the steps that occur in the frames. |

## 10. Loading

```python
import json, pandas as pd                       # pip install pandas pyarrow
root = "mimic-dataset"
info = json.load(open(f"{root}/meta/info.json"))
eps  = pd.read_json(f"{root}/meta/episodes.jsonl", lines=True)
ep0  = pd.read_parquet(f"{root}/data/chunk-000/episode_000000.parquet")

import numpy as np
state = np.stack(ep0["observation.state"])      # (T, 128)
hands = state[:, :126].reshape(-1, 2, 21, 3)    # (T, hand, landmark, xyz)
present = state[:, 126:]                        # (T, 2)

good = eps[eps.success & ~eps.synthetic]        # real, successful demonstrations
```

With LeRobot (v2.1 layout): `LeRobotDataset("local/mimic-hands", root="mimic-dataset")`.

Tested so far:

- The files read back in JavaScript (hyparquet) and in Python (pyarrow 21). Column types match
  §3, including the UTF-8 `step.label` column.
- Loading through the `lerobot` package itself has **not** been tested in this repository. If
  a LeRobot version rejects string features, drop `step.label` and use `step.index` with
  `meta/steps.json`.

## 11. Changes

| Profile | Change |
|---|---|
| `mimic.hands/1` | Added `step.label`, `step.success` and `next.success`. Added `success`, `failed_steps`, `steps_reached`, `source_rep_id`, `duration_s` and `step_scores[].passed` to `episodes.jsonl`, plus the `info.json` → `mimic` block and `kinds` in `steps.json`. One-frame reps are now exported. Earlier exports (no `mimic` block) are recognised by `robot_type`. They still meet every LeRobot check but fail the profile checks: the `mimic` block and the new columns are missing. Re-export to upgrade. |
