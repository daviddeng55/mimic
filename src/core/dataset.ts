/**
 * Robot-learning export: reps as a LeRobot v2.1-layout dataset.
 *
 *   README.md                                   dataset card (Hugging Face front matter)
 *   meta/info.json                              schema, fps, paths, splits
 *   meta/tasks.jsonl                            one task per skill
 *   meta/episodes.jsonl                         one episode per rep (+ scores, learner pseudonym)
 *   meta/episodes_stats.jsonl                   per-episode feature stats (v2.1)
 *   meta/stats.json                             aggregate stats (v2.0 readers)
 *   meta/steps.json                             step labels per task
 *   data/chunk-000/episode_000000.parquet       frames
 *
 * Each frame: `observation.state` float32[128] = left hand 21×xyz, right hand 21×xyz, presence
 * flags (1 if that hand was tracked). `action` = the next frame's state (nobody actuated a robot;
 * this gives behaviour-cloning code a target). Frames are resampled to a fixed rate so
 * `timestamp == frame_index / fps` exactly, which LeRobot checks. Step labels and success / fail
 * ride along per frame (`step.*`, `next.success`) and per episode (`success` in episodes.jsonl).
 *
 * The full schema is docs/dataset-schema.md; src/core/datasetValidate.ts checks a built dataset
 * against it (and is deliberately written without importing this file).
 */
import { parquetWriteBuffer } from 'hyparquet-writer';
import { zipSync, strToU8 } from 'fflate';
import { FAIL_BELOW, stepFailed } from './instructor';
import type { Rep, SkillPack } from './types';

/** Identifies the Mimic-specific columns and rules on top of plain LeRobot v2.1. */
export const DATASET_PROFILE = 'mimic.hands/1';
/** A step passes when it completed and scored at least this (the instructor view's fail line). */
export const STEP_PASS_SCORE = FAIL_BELOW;

export const LANDMARK_NAMES = [
  'wrist',
  'thumb_cmc',
  'thumb_mcp',
  'thumb_ip',
  'thumb_tip',
  'index_mcp',
  'index_pip',
  'index_dip',
  'index_tip',
  'middle_mcp',
  'middle_pip',
  'middle_dip',
  'middle_tip',
  'ring_mcp',
  'ring_pip',
  'ring_dip',
  'ring_tip',
  'pinky_mcp',
  'pinky_pip',
  'pinky_dip',
  'pinky_tip',
] as const;

export const STATE_DIM = 128;

export const STATE_NAMES: string[] = [
  ...(['left', 'right'] as const).flatMap((side) => LANDMARK_NAMES.flatMap((lm) => ['x', 'y', 'z'].map((a) => `${side}.${lm}.${a}`))),
  'left.present',
  'right.present',
];

export interface DatasetOptions {
  /** dataset name (used in the card) */
  name: string;
  /** output frame rate (reps are recorded at ~15 fps) */
  fps?: number;
  /** replace learner names with learner_01… (default true) */
  pseudonymize?: boolean;
  /** packs by id, for step labels and task descriptions */
  packs?: ReadonlyMap<string, SkillPack>;
  /** creation time for the card (ISO) */
  now?: string;
  appVersion?: string;
}

export interface DatasetFile {
  path: string;
  data: Uint8Array;
}

interface Stat {
  min: number[];
  max: number[];
  mean: number[];
  std: number[];
  count: number[];
}

/** Per-dimension stats; NaN values are ignored (a dimension with no values gets NaN → null in JSON). */
export function featureStats(rows: readonly (ArrayLike<number> | number)[]): Stat {
  const dim = rows.length ? (typeof rows[0] === 'number' ? 1 : (rows[0] as ArrayLike<number>).length) : 1;
  const min = new Array<number>(dim).fill(Infinity);
  const max = new Array<number>(dim).fill(-Infinity);
  const sum = new Array<number>(dim).fill(0);
  const sq = new Array<number>(dim).fill(0);
  const n = new Array<number>(dim).fill(0);
  for (const r of rows) {
    for (let d = 0; d < dim; d++) {
      const v = typeof r === 'number' ? r : r[d];
      if (!Number.isFinite(v)) continue;
      if (v < min[d]) min[d] = v;
      if (v > max[d]) max[d] = v;
      sum[d] += v;
      sq[d] += v * v;
      n[d]++;
    }
  }
  const mean = sum.map((s, d) => (n[d] ? s / n[d] : NaN));
  const std = sq.map((s, d) => (n[d] ? Math.sqrt(Math.max(0, s / n[d] - mean[d] * mean[d])) : NaN));
  // count = samples that had a value (all of them, except for NaN-padded features like bend_angle)
  return { min: min.map((v) => (Number.isFinite(v) ? v : NaN)), max: max.map((v) => (Number.isFinite(v) ? v : NaN)), mean, std, count: [Math.max(0, ...n)] };
}

/** Pools per-episode stats (count-weighted mean / variance). */
export function mergeStats(list: readonly Stat[]): Stat {
  const dim = list[0]?.mean.length ?? 1;
  const out: Stat = { min: [], max: [], mean: [], std: [], count: [list.reduce((a, s) => a + s.count[0], 0)] };
  for (let d = 0; d < dim; d++) {
    let n = 0;
    let m = 0;
    let m2 = 0;
    let mn = Infinity;
    let mx = -Infinity;
    for (const s of list) {
      const c = s.count[0];
      if (!Number.isFinite(s.mean[d]) || !c) continue;
      mn = Math.min(mn, s.min[d]);
      mx = Math.max(mx, s.max[d]);
      // parallel variance combination
      const delta = s.mean[d] - m;
      const tot = n + c;
      m += (delta * c) / tot;
      m2 += s.std[d] * s.std[d] * c + (delta * delta * n * c) / tot;
      n = tot;
    }
    out.min.push(n ? mn : NaN);
    out.max.push(n ? mx : NaN);
    out.mean.push(n ? m : NaN);
    out.std.push(n ? Math.sqrt(m2 / n) : NaN);
  }
  return out;
}

/** Hand landmarks of one rep frame packed into the 128-d state. */
export function stateOf(f: Rep['frames'][number]): Float32Array {
  const s = new Float32Array(STATE_DIM);
  for (const h of f.hands) {
    const off = h.side === 'Left' ? 0 : 63;
    for (let i = 0; i < 63; i++) s[off + i] = h.lm[i] ?? 0;
    s[126 + (h.side === 'Left' ? 0 : 1)] = 1;
  }
  return s;
}

/** Nearest recorded frame at each tick k / fps (zero-order hold between recorded samples). */
export function resample(frames: Rep['frames'], fps: number): Rep['frames'] {
  if (!frames.length) return [];
  const dur = frames[frames.length - 1].t - frames[0].t;
  const n = Math.max(1, Math.floor(dur * fps + 1e-6) + 1);
  const out: Rep['frames'] = [];
  let j = 0;
  for (let k = 0; k < n; k++) {
    const t = frames[0].t + k / fps;
    while (j < frames.length - 1 && Math.abs(frames[j + 1].t - t) <= Math.abs(frames[j].t - t)) j++;
    out.push(frames[j]);
  }
  return out;
}

/** One LeRobot feature entry of meta/info.json. */
export interface Feature {
  dtype: 'float32' | 'int64' | 'bool' | 'string';
  shape: number[];
  names: string[] | null;
}

/** Column data for {@link writeEpisodeParquet}: one entry per row (lists for vector features). */
export type ColumnData = Record<string, ArrayLike<unknown>>;

/**
 * Encodes one episode as Parquet. The schema comes from `features` (in its key order), so the
 * file always has exactly the columns info.json declares: vectors → list<float>, float32 →
 * FLOAT, int64 → INT64 (bigint values), bool → BOOLEAN, string → UTF-8 BYTE_ARRAY.
 */
export function writeEpisodeParquet(columns: ColumnData, features: Readonly<Record<string, Feature>>, createdBy = 'mimic'): Uint8Array {
  const schema: Parameters<typeof parquetWriteBuffer>[0]['schema'] = [{ name: 'schema', num_children: Object.keys(features).length }];
  for (const [name, f] of Object.entries(features)) {
    if (!(name in columns)) throw new Error(`no data for feature ${name}`);
    if (f.shape[0] > 1) {
      if (f.dtype !== 'float32') throw new Error(`vector feature ${name} must be float32`);
      schema.push(
        { name, repetition_type: 'REQUIRED', num_children: 1, converted_type: 'LIST' },
        { name: 'list', repetition_type: 'REPEATED', num_children: 1 },
        { name: 'element', type: 'FLOAT', repetition_type: 'REQUIRED' },
      );
    } else if (f.dtype === 'string') schema.push({ name, type: 'BYTE_ARRAY', converted_type: 'UTF8', repetition_type: 'REQUIRED' });
    else schema.push({ name, type: f.dtype === 'float32' ? 'FLOAT' : f.dtype === 'int64' ? 'INT64' : 'BOOLEAN', repetition_type: 'REQUIRED' });
  }
  const buf = parquetWriteBuffer({
    columnData: Object.keys(features).map((name) => ({ name, data: columns[name] as never })),
    schema,
    createdBy,
  });
  return new Uint8Array(buf);
}

/** The feature table of every Mimic dataset (meta/info.json `features`, in column order). */
export const FEATURES: Readonly<Record<string, Feature>> = {
  'observation.state': { dtype: 'float32', shape: [STATE_DIM], names: STATE_NAMES },
  action: { dtype: 'float32', shape: [STATE_DIM], names: STATE_NAMES },
  'observation.bend_angle': { dtype: 'float32', shape: [1], names: ['degrees'] },
  timestamp: { dtype: 'float32', shape: [1], names: null },
  frame_index: { dtype: 'int64', shape: [1], names: null },
  episode_index: { dtype: 'int64', shape: [1], names: null },
  index: { dtype: 'int64', shape: [1], names: null },
  task_index: { dtype: 'int64', shape: [1], names: null },
  'step.index': { dtype: 'int64', shape: [1], names: null },
  'step.label': { dtype: 'string', shape: [1], names: null },
  'step.score': { dtype: 'float32', shape: [1], names: null },
  'step.success': { dtype: 'bool', shape: [1], names: null },
  'next.done': { dtype: 'bool', shape: [1], names: null },
  'next.success': { dtype: 'bool', shape: [1], names: null },
};

/** Whether a step result counts as a pass (completed, and scored at least {@link STEP_PASS_SCORE}). */
export const stepPassed = (s: Rep['steps'][number] | undefined): boolean => !!s && !stepFailed(s);

/**
 * Episode success: the rep reached the end and every step of the skill passed. A rep that was
 * stopped early, skipped a step, timed out or scored a step below the pass mark is a fail.
 */
export function repSucceeded(r: Rep, stepCount?: number): boolean {
  const n = stepCount ?? r.steps.length;
  if (!r.completed || !n || r.steps.length < n) return false;
  for (let i = 0; i < n; i++) if (!stepPassed(r.steps.find((s) => s.index === i))) return false;
  return true;
}

const r6 = (x: number) => Math.round(x * 1e6) / 1e6;
const jsonNum = (_k: string, v: unknown) => (typeof v === 'number' && !Number.isFinite(v) ? null : typeof v === 'number' ? r6(v) : v);

export interface BuiltDataset {
  files: DatasetFile[];
  episodes: number;
  frames: number;
  tasks: string[];
  /** reps left out because they hold no landmark frames */
  skipped: number;
  /** episodes whose `success` is true */
  successes: number;
}

/** Numeric features get stats; string features (step.label) do not, as in LeRobot. */
const statKeys = Object.keys(FEATURES).filter((k) => FEATURES[k].dtype !== 'string');

export function buildDataset(reps: readonly Rep[], o: DatasetOptions): BuiltDataset {
  const fps = o.fps ?? 15;
  // every rep with at least one landmark frame becomes an episode (a single frame is a 1-frame episode)
  const usable = [...reps].filter((r) => r.frames.length >= 1).sort((a, b) => a.createdAt.localeCompare(b.createdAt) || (a.id ?? 0) - (b.id ?? 0));
  const skipped = reps.length - usable.length;
  const enc = (s: string) => strToU8(s);
  const files: DatasetFile[] = [];

  // tasks: one per skill
  const taskIds: string[] = [];
  for (const r of usable) if (!taskIds.includes(r.skillId)) taskIds.push(r.skillId);
  const taskText = (id: string) => {
    const p = o.packs?.get(id);
    const name = p?.name ?? usable.find((r) => r.skillId === id)?.skillName ?? id;
    return p?.description ? `${name}: ${p.description}` : name;
  };
  const tasks = taskIds.map(taskText);

  // step labels per task: the pack's current steps, extended by labels seen in reps (a pack may
  // have been edited since an old rep was recorded)
  const stepTable = taskIds.map((id) => {
    const p = o.packs?.get(id);
    const seen = new Map<number, string>();
    for (const r of usable) if (r.skillId === id) for (const s of r.steps) if (!seen.has(s.index)) seen.set(s.index, s.label);
    for (const r of usable) if (r.skillId === id) for (const f of r.frames) if (f.s !== undefined && f.s >= 0 && !seen.has(f.s)) seen.set(f.s, `Step ${f.s + 1}`);
    const n = Math.max(p?.steps.length ?? 0, ...[...seen.keys()].map((i) => i + 1));
    const labels = Array.from({ length: n }, (_, i) => p?.steps[i]?.label ?? seen.get(i) ?? `Step ${i + 1}`);
    const kinds = Array.from({ length: n }, (_, i) => (p?.steps[i] ? (p.steps[i].angle ? 'angle' : 'pose') : 'unknown'));
    return { skill_id: id, steps: labels, kinds, pack_steps: p?.steps.length ?? null };
  });

  // learners → pseudonyms
  const pseudo = new Map<string, string>();
  for (const r of usable) {
    const k = r.learnerId ?? 'learner-me';
    if (!pseudo.has(k)) pseudo.set(k, o.pseudonymize === false ? (r.learnerName ?? k) : `learner_${String(pseudo.size + 1).padStart(2, '0')}`);
  }

  const episodesJsonl: string[] = [];
  const statsJsonl: string[] = [];
  const allStats: Record<string, Stat[]> = {};
  let index = 0;
  let successes = 0;
  usable.forEach((r, ep) => {
    const ti = taskIds.indexOf(r.skillId);
    const table = stepTable[ti];
    const fr = resample(r.frames, fps);
    const n = fr.length;
    const states = fr.map(stateOf);
    const actions = states.map((_, i) => states[Math.min(n - 1, i + 1)]);
    const result = (s: number | undefined) => (s === undefined || s < 0 ? undefined : r.steps.find((x) => x.index === s));
    const label = (s: number | undefined) => (s === undefined || s < 0 ? '' : (result(s)?.label ?? table.steps[s]));
    // a finished rep went through every step of the pack it was recorded with, so its own step
    // results are the ones that had to pass (the pack may have been edited since)
    const success = repSucceeded(r);
    const gradedSteps = r.completed ? r.steps.length : Math.max(r.steps.length, table.pack_steps ?? table.steps.length);
    if (success) successes++;
    const cols = {
      'observation.state': states.map((s) => Array.from(s)),
      action: actions.map((s) => Array.from(s)),
      'observation.bend_angle': Float32Array.from(fr, (f) => f.a ?? NaN),
      timestamp: Float32Array.from({ length: n }, (_, i) => i / fps),
      frame_index: Array.from({ length: n }, (_, i) => BigInt(i)),
      episode_index: Array.from({ length: n }, () => BigInt(ep)),
      index: Array.from({ length: n }, (_, i) => BigInt(index + i)),
      task_index: Array.from({ length: n }, () => BigInt(ti)),
      'step.index': Array.from(fr, (f) => BigInt(f.s ?? -1)),
      'step.label': fr.map((f) => label(f.s)),
      'step.score': Float32Array.from(fr, (f) => result(f.s)?.score ?? NaN),
      'step.success': fr.map((f) => stepPassed(result(f.s))),
      'next.done': Array.from({ length: n }, (_, i) => i === n - 1),
      'next.success': Array.from({ length: n }, (_, i) => success && i === n - 1),
    };
    files.push({
      path: `data/chunk-${String(Math.floor(ep / 1000)).padStart(3, '0')}/episode_${String(ep).padStart(6, '0')}.parquet`,
      data: writeEpisodeParquet(cols, FEATURES, `mimic ${o.appVersion ?? ''}`.trim()),
    });

    const asNumbers = (v: ArrayLike<unknown>): (number | number[])[] =>
      Array.from(v as ArrayLike<number | bigint | boolean | number[]>, (x) => (Array.isArray(x) ? x : Number(x)));
    const st: Record<string, Stat> = {};
    for (const k of statKeys) st[k] = featureStats(k === 'observation.state' ? states : k === 'action' ? actions : asNumbers(cols[k as keyof typeof cols]));
    for (const [k, v] of Object.entries(st)) (allStats[k] ??= []).push(v);
    statsJsonl.push(JSON.stringify({ episode_index: ep, stats: st }, jsonNum));
    const reached = new Set(fr.map((f) => f.s ?? -1).filter((s) => s >= 0));
    episodesJsonl.push(
      JSON.stringify(
        {
          episode_index: ep,
          tasks: [tasks[ti]],
          length: n,
          skill_id: r.skillId,
          success,
          failed_steps: Array.from({ length: gradedSteps }, (_, i) => i).filter((i) => !stepPassed(result(i))),
          steps_reached: [...reached].sort((a, b) => a - b),
          learner: pseudo.get(r.learnerId ?? 'learner-me'),
          recorded_at: r.createdAt.slice(0, 10),
          source: r.source,
          source_rep_id: r.id ?? null,
          synthetic: r.source === 'sample' || r.source === 'demo' || !!r.sample,
          handed: r.handed ?? 'right',
          camera_aspect: r.aspect ?? null,
          duration_s: r.durationSec,
          rep_total: r.total,
          rep_completed: r.completed,
          step_scores: r.steps.map((s) => ({ index: s.index, label: s.label, score: s.score, completed: s.completed, passed: stepPassed(s), duration_s: s.durationSec })),
        },
        jsonNum,
      ),
    );
    index += n;
  });

  const info = {
    codebase_version: 'v2.1',
    robot_type: 'human_hands_mediapipe21',
    total_episodes: usable.length,
    total_frames: index,
    total_tasks: tasks.length,
    total_videos: 0,
    total_chunks: Math.max(1, Math.ceil(usable.length / 1000)),
    chunks_size: 1000,
    fps,
    splits: { train: `0:${usable.length}` },
    data_path: 'data/chunk-{episode_chunk:03d}/episode_{episode_index:06d}.parquet',
    video_path: null,
    features: FEATURES,
    mimic: {
      profile: DATASET_PROFILE,
      step_pass_score: STEP_PASS_SCORE,
      landmarks: LANDMARK_NAMES,
    },
  };
  const agg = Object.fromEntries(Object.entries(allStats).map(([k, v]) => [k, mergeStats(v)]));
  const steps = Object.fromEntries(stepTable.map((t, ti) => [String(ti), { skill_id: t.skill_id, steps: t.steps, kinds: t.kinds }]));

  files.unshift(
    { path: 'README.md', data: enc(datasetCard(o, info, tasks, usable, pseudo.size, { skipped, successes })) },
    { path: 'meta/info.json', data: enc(JSON.stringify(info, null, 2)) },
    { path: 'meta/tasks.jsonl', data: enc(tasks.map((t, i) => JSON.stringify({ task_index: i, task: t })).join('\n') + (tasks.length ? '\n' : '')) },
    { path: 'meta/episodes.jsonl', data: enc(episodesJsonl.join('\n') + (episodesJsonl.length ? '\n' : '')) },
    { path: 'meta/episodes_stats.jsonl', data: enc(statsJsonl.join('\n') + (statsJsonl.length ? '\n' : '')) },
    { path: 'meta/stats.json', data: enc(JSON.stringify(agg, jsonNum, 2)) },
    { path: 'meta/steps.json', data: enc(JSON.stringify(steps, null, 2)) },
  );
  return { files, episodes: usable.length, frames: index, tasks, skipped, successes };
}

export function zipDataset(files: readonly DatasetFile[], root: string): Uint8Array {
  const tree: Record<string, Uint8Array> = {};
  for (const f of files) tree[`${root}/${f.path}`] = f.data;
  return zipSync(tree, { level: 6 });
}

function datasetCard(
  o: DatasetOptions,
  info: { total_episodes: number; total_frames: number; fps: number },
  tasks: string[],
  reps: readonly Rep[],
  learners: number,
  x: { skipped: number; successes: number },
): string {
  const synthetic = reps.filter((r) => r.source === 'sample' || r.source === 'demo' || r.sample).length;
  const sources = [...new Set(reps.map((r) => r.source))].join(', ') || '—';
  const now = o.now ?? new Date().toISOString();
  return `---
license: other
task_categories:
  - robotics
tags:
  - LeRobot
  - hand-pose
  - mediapipe
  - imitation-learning
  - skill-transfer
size_categories:
  - n<1K
configs:
  - config_name: default
    data_files: data/*/*.parquet
---

# ${o.name}

Human hand demonstrations of manual skills, recorded with **Mimic** (a local, in-browser coach
that learns a skill from one expert video and scores learners live). Each episode is one
learner attempt ("rep") at a skill, with both hands' 3-D landmarks at ${info.fps} fps, the step
the learner was on, and how well each step matched the expert.

Exported ${now.slice(0, 10)} · ${info.total_episodes} episodes · ${info.total_frames} frames ·
${tasks.length} task${tasks.length === 1 ? '' : 's'} · ${learners} learner${learners === 1 ? '' : 's'} · ${x.successes} success${x.successes === 1 ? '' : 'es'} / ${info.total_episodes - x.successes} fail${info.total_episodes - x.successes === 1 ? '' : 's'} · sources: ${sources}${synthetic ? ` · **${synthetic} synthetic episode${synthetic === 1 ? '' : 's'}**` : ''}.
${x.skipped ? `\n${x.skipped} saved rep${x.skipped === 1 ? '' : 's'} had no landmark frames and ${x.skipped === 1 ? 'is' : 'are'} not included.\n` : ''}
## Tasks

${tasks.map((t, i) => `${i}. ${t}`).join('\n')}

Step names per task are in \`meta/steps.json\` (and on every frame as \`step.label\`).

## Success and fail

A **step passes** when the learner completed it (it was not skipped or timed out) and the coach
scored it at least ${STEP_PASS_SCORE} / 100, the same line Mimic's instructor view uses for "failed".
An **episode succeeds** when the rep reached the end and every step passed. Anything else
(stopped early, a skipped or timed-out step, a step below the pass mark) is a fail.

- \`success\`, \`failed_steps\` and \`step_scores[].passed\` in \`meta/episodes.jsonl\` give this per episode.
- \`step.success\` on each frame says whether the step that frame belongs to passed.
- \`next.success\` is true only on the last frame of a successful episode (the gym / LeRobot
  convention).

## Layout

LeRobot v2.1 (\`codebase_version: v2.1\`), no videos:

\`\`\`
meta/info.json             features, fps, paths
meta/tasks.jsonl           task_index → task text
meta/episodes.jsonl        one line per episode: length, task, success, learner pseudonym, scores
meta/episodes_stats.jsonl  per-episode min/max/mean/std of every feature
meta/stats.json            the same, pooled over the dataset
meta/steps.json            step labels (and pose / angle kind) per task
data/chunk-000/episode_000000.parquet …
\`\`\`

## Features

| Feature | Type | Meaning |
|---|---|---|
| \`observation.state\` | float32[128] | Left hand 21 landmarks × (x, y, z), then right hand 21 × (x, y, z), then \`left.present\`, \`right.present\` (1 if tracked). Names are in \`meta/info.json\`. |
| \`action\` | float32[128] | The **next** frame's \`observation.state\` (the last frame repeats itself). No robot was driven; this gives behaviour-cloning code a target. |
| \`observation.bend_angle\` | float32 | Measured rod bend in degrees for object-angle steps, NaN otherwise. |
| \`step.index\` | int64 | Step of the skill the learner was on (0-based; see \`meta/steps.json\`), or -1 before the first step started. |
| \`step.label\` | string | That step's name ("" when \`step.index\` is -1). |
| \`step.score\` | float32 | Final score (0–100) the coach gave that step in this rep; NaN if the rep ended before the step was scored. |
| \`step.success\` | bool | The step this frame belongs to passed (see *Success and fail*). |
| \`timestamp\` | float32 | Seconds since the episode start, exactly \`frame_index / fps\`. |
| \`frame_index\`, \`episode_index\`, \`index\`, \`task_index\` | int64 | Standard LeRobot indices. |
| \`next.done\` | bool | True on the last frame of the episode. |
| \`next.success\` | bool | True on the last frame of a successful episode, false everywhere else. |

### Coordinates

MediaPipe Hands conventions: **x, y are normalised image coordinates** (0–1, origin top-left,
the camera's un-mirrored view), **z is depth relative to the wrist** in roughly the same scale
as x. Landmark order: ${LANDMARK_NAMES.join(', ')}. "Left"/"right" are the tracker's labels after
Mimic's side stabiliser. The camera aspect ratio (width / height) is \`camera_aspect\` in
\`meta/episodes.jsonl\`; multiply x by it for isotropic units. Missing hands are zeros with
\`present = 0\`.

### Sampling

Reps are recorded at about 15 fps and resampled to exactly ${info.fps} fps by taking the nearest
recorded frame (no interpolation, so no invented poses).

## How it was collected

A learner performs the skill in front of a webcam or phone camera. MediaPipe Hands (on the
learner's own device) gives landmarks; Mimic matches them to the expert with streaming DTW and
scores each step 0–100. Only reps the learner chose to save (an explicit consent checkbox) are
stored, and only on that device; this file was exported from it by hand.

Episodes with \`synthetic: true\` were **generated**, not recorded: scripted hand motion run
through the same coach (Mimic's bundled sample class and demo learner). Filter them out for
anything that needs real people.

## Privacy

Learners are pseudonymised (\`learner_01\`, …) unless the exporter chose otherwise. There is no
video, audio or face data: only hand landmark coordinates, timestamps and scores. Recording
dates are kept to the day.

## Limitations

- Monocular landmarks: depth (z) is relative and noisy; occluded fingers are estimated.
- Scores reflect similarity to **one** expert recording, not an absolute standard of skill.
- Small sample, uncontrolled cameras and lighting.

## License

Set by whoever exported this dataset (\`license: other\` until they do). Mimic itself adds no
restrictions.

## Loading

\`\`\`python
# pip install lerobot  (or just pandas / pyarrow)
import pandas as pd, json
ep = pd.read_parquet("data/chunk-000/episode_000000.parquet")
info = json.load(open("meta/info.json"))
state = ep["observation.state"].tolist()   # list of 128-float lists

from lerobot.common.datasets.lerobot_dataset import LeRobotDataset
ds = LeRobotDataset("local/mimic-hands", root=".")   # point root at this folder
\`\`\`
`;
}
