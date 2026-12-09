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
 * `timestamp == frame_index / fps` exactly, which LeRobot checks.
 */
import { parquetWriteBuffer } from 'hyparquet-writer';
import { zipSync, strToU8 } from 'fflate';
import type { Rep, SkillPack } from './types';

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

const r6 = (x: number) => Math.round(x * 1e6) / 1e6;
const jsonNum = (_k: string, v: unknown) => (typeof v === 'number' && !Number.isFinite(v) ? null : typeof v === 'number' ? r6(v) : v);

export interface BuiltDataset {
  files: DatasetFile[];
  episodes: number;
  frames: number;
  tasks: string[];
  skipped: number;
}

export function buildDataset(reps: readonly Rep[], o: DatasetOptions): BuiltDataset {
  const fps = o.fps ?? 15;
  const usable = [...reps].filter((r) => r.frames.length >= 2).sort((a, b) => a.createdAt.localeCompare(b.createdAt));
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
  usable.forEach((r, ep) => {
    const fr = resample(r.frames, fps);
    const n = fr.length;
    const states = fr.map(stateOf);
    const actions = states.map((_, i) => states[Math.min(n - 1, i + 1)]);
    const stepScore = (s: number | undefined) => r.steps.find((x) => x.index === s)?.score ?? NaN;
    const cols = {
      'observation.state': states.map((s) => Array.from(s)),
      action: actions.map((s) => Array.from(s)),
      'observation.bend_angle': Float32Array.from(fr, (f) => f.a ?? NaN),
      timestamp: Float32Array.from({ length: n }, (_, i) => i / fps),
      frame_index: Array.from({ length: n }, (_, i) => BigInt(i)),
      episode_index: Array.from({ length: n }, () => BigInt(ep)),
      index: Array.from({ length: n }, (_, i) => BigInt(index + i)),
      task_index: Array.from({ length: n }, () => BigInt(taskIds.indexOf(r.skillId))),
      'step.index': Array.from(fr, (f) => BigInt(f.s ?? -1)),
      'step.score': Float32Array.from(fr, (f) => stepScore(f.s)),
      'next.done': Array.from({ length: n }, (_, i) => i === n - 1),
    };
    const list = (name: string) => [
      { name, repetition_type: 'REQUIRED' as const, num_children: 1, converted_type: 'LIST' as const },
      { name: 'list', repetition_type: 'REPEATED' as const, num_children: 1 },
      { name: 'element', type: 'FLOAT' as const, repetition_type: 'REQUIRED' as const },
    ];
    const req = (name: string, type: 'FLOAT' | 'INT64' | 'BOOLEAN') => ({ name, type, repetition_type: 'REQUIRED' as const });
    const buf = parquetWriteBuffer({
      columnData: Object.entries(cols).map(([name, data]) => ({ name, data: data as never })),
      schema: [
        { name: 'schema', num_children: 11 },
        ...list('observation.state'),
        ...list('action'),
        req('observation.bend_angle', 'FLOAT'),
        req('timestamp', 'FLOAT'),
        req('frame_index', 'INT64'),
        req('episode_index', 'INT64'),
        req('index', 'INT64'),
        req('task_index', 'INT64'),
        req('step.index', 'INT64'),
        req('step.score', 'FLOAT'),
        req('next.done', 'BOOLEAN'),
      ],
      createdBy: `mimic ${o.appVersion ?? ''}`.trim(),
    });
    files.push({ path: `data/chunk-${String(Math.floor(ep / 1000)).padStart(3, '0')}/episode_${String(ep).padStart(6, '0')}.parquet`, data: new Uint8Array(buf) });

    const st: Record<string, Stat> = {
      'observation.state': featureStats(states),
      action: featureStats(actions),
      'observation.bend_angle': featureStats(Array.from(cols['observation.bend_angle'])),
      timestamp: featureStats(Array.from(cols.timestamp)),
      frame_index: featureStats(cols.frame_index.map(Number)),
      episode_index: featureStats(cols.episode_index.map(Number)),
      index: featureStats(cols.index.map(Number)),
      task_index: featureStats(cols.task_index.map(Number)),
      'step.index': featureStats(cols['step.index'].map(Number)),
      'step.score': featureStats(Array.from(cols['step.score'])),
      'next.done': featureStats(cols['next.done'].map((b) => (b ? 1 : 0))),
    };
    for (const [k, v] of Object.entries(st)) (allStats[k] ??= []).push(v);
    statsJsonl.push(JSON.stringify({ episode_index: ep, stats: st }, jsonNum));
    episodesJsonl.push(
      JSON.stringify(
        {
          episode_index: ep,
          tasks: [tasks[taskIds.indexOf(r.skillId)]],
          length: n,
          skill_id: r.skillId,
          learner: pseudo.get(r.learnerId ?? 'learner-me'),
          recorded_at: r.createdAt.slice(0, 10),
          source: r.source,
          synthetic: r.source === 'sample' || r.source === 'demo' || !!r.sample,
          handed: r.handed ?? 'right',
          camera_aspect: r.aspect ?? null,
          rep_total: r.total,
          rep_completed: r.completed,
          step_scores: r.steps.map((s) => ({ index: s.index, label: s.label, score: s.score, completed: s.completed, duration_s: s.durationSec })),
        },
        jsonNum,
      ),
    );
    index += n;
  });

  const features = {
    'observation.state': { dtype: 'float32', shape: [STATE_DIM], names: STATE_NAMES },
    action: { dtype: 'float32', shape: [STATE_DIM], names: STATE_NAMES },
    'observation.bend_angle': { dtype: 'float32', shape: [1], names: ['degrees'] },
    timestamp: { dtype: 'float32', shape: [1], names: null },
    frame_index: { dtype: 'int64', shape: [1], names: null },
    episode_index: { dtype: 'int64', shape: [1], names: null },
    index: { dtype: 'int64', shape: [1], names: null },
    task_index: { dtype: 'int64', shape: [1], names: null },
    'step.index': { dtype: 'int64', shape: [1], names: null },
    'step.score': { dtype: 'float32', shape: [1], names: null },
    'next.done': { dtype: 'bool', shape: [1], names: null },
  };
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
    features,
  };
  const agg = Object.fromEntries(Object.entries(allStats).map(([k, v]) => [k, mergeStats(v)]));
  const steps = Object.fromEntries(
    taskIds.map((id, ti) => {
      const p = o.packs?.get(id);
      const labels = p ? p.steps.map((s) => s.label) : [...new Map(usable.filter((r) => r.skillId === id).flatMap((r) => r.steps.map((s) => [s.index, s.label] as const))).entries()].sort((a, b) => a[0] - b[0]).map((x) => x[1]);
      return [String(ti), { skill_id: id, steps: labels }];
    }),
  );

  files.unshift(
    { path: 'README.md', data: enc(datasetCard(o, info, tasks, usable, pseudo.size)) },
    { path: 'meta/info.json', data: enc(JSON.stringify(info, null, 2)) },
    { path: 'meta/tasks.jsonl', data: enc(tasks.map((t, i) => JSON.stringify({ task_index: i, task: t })).join('\n') + '\n') },
    { path: 'meta/episodes.jsonl', data: enc(episodesJsonl.join('\n') + (episodesJsonl.length ? '\n' : '')) },
    { path: 'meta/episodes_stats.jsonl', data: enc(statsJsonl.join('\n') + (statsJsonl.length ? '\n' : '')) },
    { path: 'meta/stats.json', data: enc(JSON.stringify(agg, jsonNum, 2)) },
    { path: 'meta/steps.json', data: enc(JSON.stringify(steps, null, 2)) },
  );
  return { files, episodes: usable.length, frames: index, tasks, skipped };
}

export function zipDataset(files: readonly DatasetFile[], root: string): Uint8Array {
  const tree: Record<string, Uint8Array> = {};
  for (const f of files) tree[`${root}/${f.path}`] = f.data;
  return zipSync(tree, { level: 6 });
}

function datasetCard(o: DatasetOptions, info: { total_episodes: number; total_frames: number; fps: number }, tasks: string[], reps: readonly Rep[], learners: number): string {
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
${tasks.length} task${tasks.length === 1 ? '' : 's'} · ${learners} learner${learners === 1 ? '' : 's'} · sources: ${sources}${synthetic ? ` · **${synthetic} synthetic episode${synthetic === 1 ? '' : 's'}**` : ''}.

## Tasks

${tasks.map((t, i) => `${i}. ${t}`).join('\n')}

Step names per task are in \`meta/steps.json\`.

## Layout

LeRobot v2.1 (\`codebase_version: v2.1\`), no videos:

\`\`\`
meta/info.json             features, fps, paths
meta/tasks.jsonl           task_index → task text
meta/episodes.jsonl        one line per episode: length, task, learner pseudonym, scores
meta/episodes_stats.jsonl  per-episode min/max/mean/std of every feature
meta/stats.json            the same, pooled over the dataset
meta/steps.json            step labels per task
data/chunk-000/episode_000000.parquet …
\`\`\`

## Features

| Feature | Type | Meaning |
|---|---|---|
| \`observation.state\` | float32[128] | Left hand 21 landmarks × (x, y, z), then right hand 21 × (x, y, z), then \`left.present\`, \`right.present\` (1 if tracked). Names are in \`meta/info.json\`. |
| \`action\` | float32[128] | The **next** frame's \`observation.state\` (the last frame repeats itself). No robot was driven; this gives behaviour-cloning code a target. |
| \`observation.bend_angle\` | float32 | Measured rod bend in degrees for object-angle steps, NaN otherwise. |
| \`step.index\` | int64 | Step of the skill the learner was on (0-based; see \`meta/steps.json\`). |
| \`step.score\` | float32 | Final score (0–100) the coach gave that step in this rep. |
| \`timestamp\` | float32 | Seconds since the episode start, exactly \`frame_index / fps\`. |
| \`frame_index\`, \`episode_index\`, \`index\`, \`task_index\` | int64 | Standard LeRobot indices. |
| \`next.done\` | bool | True on the last frame of the episode. |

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
