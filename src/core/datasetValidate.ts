/**
 * Validator for exported robot-learning datasets (docs/dataset-schema.md).
 *
 * Two layers of checks:
 *   1. LeRobot v2.x: meta files, info.json, tasks / episodes, one Parquet file per episode whose
 *      columns and types match `features`, contiguous indices, timestamps on the fps grid,
 *      `next.done`, and per-episode stats recomputed from the data.
 *   2. The Mimic hands profile (`info.mimic.profile == "mimic.hands/1"`): the 128-d two-hand
 *      landmark state, presence flags and zero padding, `action` = next state, step labels against
 *      meta/steps.json, and success / fail labels against the episode records.
 *
 * This file deliberately shares no code with the exporter (src/core/dataset.ts): a bug in the
 * writer must not be able to hide behind the same bug in the checker. It runs in Node (see
 * scripts/validate-dataset.ts) and in the browser (the instructor view checks every export).
 * Erasable TypeScript only, so Node can run it without a build step.
 */
import { parquetMetadata, parquetReadObjects, parquetSchema } from 'hyparquet';
import { strFromU8, unzipSync } from 'fflate';

export type Severity = 'error' | 'warning';

export interface Issue {
  severity: Severity;
  /** stable machine-readable code, e.g. `parquet.timestamp` */
  code: string;
  /** dataset-relative file the issue is in ('' for the dataset as a whole) */
  path: string;
  message: string;
}

export interface ValidationReport {
  ok: boolean;
  errors: Issue[];
  warnings: Issue[];
  /** profile checked on top of LeRobot (null = plain LeRobot) */
  profile: string | null;
  codebaseVersion: string | null;
  episodes: number;
  frames: number;
  tasks: number;
  /** episodes with success = true (Mimic profile only) */
  successes: number | null;
}

export interface ValidateOptions {
  /** report at most this many issues with the same code in the same file (default 5) */
  maxPerCode?: number;
  /** recompute per-episode stats and compare with episodes_stats.jsonl (default true) */
  checkStats?: boolean;
}

export type DatasetFiles = ReadonlyMap<string, Uint8Array>;

export const MIMIC_PROFILE = 'mimic.hands/1';

/** MediaPipe Hands landmark order (independent copy; a test checks it against the exporter's). */
export const HAND_LANDMARKS = [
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
];
const HAND_STATE_NAMES = [
  ...['left', 'right'].flatMap((side) => HAND_LANDMARKS.flatMap((lm) => ['x', 'y', 'z'].map((a) => `${side}.${lm}.${a}`))),
  'left.present',
  'right.present',
];
const STATE_DIM = HAND_STATE_NAMES.length; // 128

/** dtype → Parquet physical type of a scalar column. */
const PHYSICAL: Record<string, string> = { float32: 'FLOAT', float64: 'DOUBLE', int64: 'INT64', int32: 'INT32', bool: 'BOOLEAN', string: 'BYTE_ARRAY' };
const NOT_IN_PARQUET = new Set(['video']);
const KNOWN_DTYPES = new Set([...Object.keys(PHYSICAL), 'video', 'image']);
const BASE_FEATURES: Record<string, string> = { timestamp: 'float32', frame_index: 'int64', episode_index: 'int64', index: 'int64', task_index: 'int64' };
/** the Mimic profile's features: dtype and shape */
const PROFILE_FEATURES: Record<string, [string, number]> = {
  'observation.state': ['float32', STATE_DIM],
  action: ['float32', STATE_DIM],
  'observation.bend_angle': ['float32', 1],
  'step.index': ['int64', 1],
  'step.label': ['string', 1],
  'step.score': ['float32', 1],
  'step.success': ['bool', 1],
  'next.done': ['bool', 1],
  'next.success': ['bool', 1],
};
/** timestamps must sit on the fps grid within this (LeRobot's default tolerance) */
const TS_TOL = 1e-4;

interface Feature {
  dtype: string;
  shape: number[];
  names: unknown;
}

interface Episode {
  episode_index: number;
  length: number;
  tasks: string[];
  [k: string]: unknown;
}

interface StepScore {
  index: number;
  label: string;
  score: number;
  completed: boolean;
  passed: boolean;
}

type Row = Record<string, unknown>;

class Reporter {
  readonly errors: Issue[] = [];
  readonly warnings: Issue[] = [];
  private counts = new Map<string, number>();
  private max: number;
  constructor(max: number) {
    this.max = max;
  }
  add(severity: Severity, code: string, path: string, message: string): void {
    const key = `${severity}|${code}|${path}`;
    const n = (this.counts.get(key) ?? 0) + 1;
    this.counts.set(key, n);
    if (n <= this.max) (severity === 'error' ? this.errors : this.warnings).push({ severity, code, path, message });
  }
  error(code: string, path: string, message: string): void {
    this.add('error', code, path, message);
  }
  warn(code: string, path: string, message: string): void {
    this.add('warning', code, path, message);
  }
  /** appends "… and N more" for capped codes */
  finish(): void {
    for (const [key, n] of this.counts) {
      if (n <= this.max) continue;
      const [severity, code, path] = key.split('|') as [Severity, string, string];
      (severity === 'error' ? this.errors : this.warnings).push({ severity, code, path, message: `… and ${n - this.max} more like this` });
    }
  }
}

const isInt = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v);
const isNonNegInt = (v: unknown): v is number => isInt(v) && v >= 0;
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const num = (v: unknown): number => (typeof v === 'bigint' ? Number(v) : typeof v === 'number' ? v : NaN);
const fmt = (x: number) => (Number.isFinite(x) ? String(Math.round(x * 1e6) / 1e6) : String(x));

function readJson(files: DatasetFiles, path: string, rep: Reporter): unknown {
  const f = files.get(path);
  if (!f) return undefined;
  try {
    return JSON.parse(strFromU8(f));
  } catch (e) {
    rep.error('json.parse', path, `not valid JSON: ${(e as Error).message}`);
    return null;
  }
}

function readJsonl(files: DatasetFiles, path: string, rep: Reporter): unknown[] | undefined {
  const f = files.get(path);
  if (!f) return undefined;
  const out: unknown[] = [];
  strFromU8(f)
    .split('\n')
    .forEach((line, i) => {
      if (!line.trim()) return;
      try {
        out.push(JSON.parse(line));
      } catch (e) {
        rep.error('jsonl.parse', path, `line ${i + 1} is not valid JSON: ${(e as Error).message}`);
      }
    });
  return out;
}

/** `data/chunk-{episode_chunk:03d}/episode_{episode_index:06d}.parquet` → concrete path */
export function formatDataPath(template: string, episodeIndex: number, chunksSize: number): string {
  const vals: Record<string, number> = { episode_index: episodeIndex, episode_chunk: Math.floor(episodeIndex / Math.max(1, chunksSize)) };
  return template.replace(/\{(\w+)(?::0?(\d+)d)?\}/g, (m, key: string, width?: string) => (key in vals ? String(vals[key]).padStart(width ? Number(width) : 0, '0') : m));
}

/** Files of a zipped dataset, with a single top-level folder (mimic-dataset/) stripped. */
export function filesFromZip(zip: Uint8Array): Map<string, Uint8Array> {
  const raw = unzipSync(zip);
  const entries = Object.entries(raw).filter(([p]) => !p.endsWith('/') && !p.startsWith('__MACOSX/'));
  return stripRoot(new Map(entries));
}

/** If meta/info.json is not at the root but inside exactly one top-level folder, re-root there. */
export function stripRoot(files: Map<string, Uint8Array>): Map<string, Uint8Array> {
  if (files.has('meta/info.json')) return files;
  const roots = [...files.keys()].filter((p) => /^[^/]+\/meta\/info\.json$/.test(p)).map((p) => p.slice(0, p.indexOf('/') + 1));
  if (roots.length !== 1) return files;
  const root = roots[0];
  return new Map([...files].filter(([p]) => p.startsWith(root)).map(([p, d]) => [p.slice(root.length), d]));
}

// ---------------------------------------------------------------------------------------------

export async function validateDataset(files: DatasetFiles, opts: ValidateOptions = {}): Promise<ValidationReport> {
  const rep = new Reporter(opts.maxPerCode ?? 5);
  const report = (extra: Partial<ValidationReport>): ValidationReport => {
    rep.finish();
    return {
      ok: rep.errors.length === 0,
      errors: rep.errors,
      warnings: rep.warnings,
      profile: null,
      codebaseVersion: null,
      episodes: 0,
      frames: 0,
      tasks: 0,
      successes: null,
      ...extra,
    };
  };

  // ------------------------------------------------------------------ info.json
  const info = readJson(files, 'meta/info.json', rep);
  if (info === undefined) {
    rep.error('file.missing', 'meta/info.json', 'missing: not a LeRobot dataset (or the wrong folder)');
    return report({});
  }
  if (!isObj(info)) {
    if (info !== null) rep.error('info.type', 'meta/info.json', 'must be a JSON object');
    return report({});
  }
  const IP = 'meta/info.json';
  const version = typeof info.codebase_version === 'string' ? info.codebase_version : null;
  if (!version || !/^v2\.[01]$/.test(version)) rep.error('info.version', IP, `codebase_version must be "v2.0" or "v2.1", got ${JSON.stringify(info.codebase_version)}`);
  const v21 = version === 'v2.1';
  const fps = info.fps;
  if (typeof fps !== 'number' || !(fps > 0) || !Number.isFinite(fps)) rep.error('info.fps', IP, `fps must be a positive number, got ${JSON.stringify(fps)}`);
  for (const k of ['total_episodes', 'total_frames', 'total_tasks', 'total_chunks', 'chunks_size']) {
    if (!isNonNegInt(info[k])) rep.error('info.totals', IP, `${k} must be a non-negative integer, got ${JSON.stringify(info[k])}`);
  }
  if (isInt(info.chunks_size) && info.chunks_size < 1) rep.error('info.totals', IP, 'chunks_size must be at least 1');
  const dataPath = typeof info.data_path === 'string' ? info.data_path : '';
  if (!dataPath.includes('{episode_index')) rep.error('info.data_path', IP, `data_path must be a template containing {episode_index…}, got ${JSON.stringify(info.data_path)}`);

  const features: Record<string, Feature> = {};
  if (!isObj(info.features)) rep.error('info.features', IP, 'features must be an object');
  else
    for (const [name, f] of Object.entries(info.features)) {
      if (!isObj(f)) {
        rep.error('feature.type', IP, `features.${name} must be an object`);
        continue;
      }
      const shape = f.shape;
      if (typeof f.dtype !== 'string' || !KNOWN_DTYPES.has(f.dtype)) rep.error('feature.dtype', IP, `features.${name}.dtype ${JSON.stringify(f.dtype)} is not one of ${[...KNOWN_DTYPES].join(', ')}`);
      if (!Array.isArray(shape) || !shape.length || !shape.every((d) => isInt(d) && d > 0)) {
        rep.error('feature.shape', IP, `features.${name}.shape must be a non-empty list of positive integers`);
        continue;
      }
      const names = f.names;
      if (Array.isArray(names) && shape.length === 1 && names.length !== shape[0]) rep.error('feature.names', IP, `features.${name}.names has ${names.length} entries for shape [${shape[0]}]`);
      else if (names !== null && names !== undefined && !Array.isArray(names) && !isObj(names)) rep.error('feature.names', IP, `features.${name}.names must be null, a list or an object`);
      if (shape.length > 1 && f.dtype !== 'image' && f.dtype !== 'video') rep.warn('feature.shape', IP, `features.${name} is multi-dimensional; only its first ${shape[0]} values are checked`);
      features[name] = { dtype: String(f.dtype), shape: shape as number[], names };
    }
  for (const [name, dtype] of Object.entries(BASE_FEATURES)) {
    if (!features[name]) rep.error('feature.required', IP, `LeRobot requires feature ${name}`);
    else if (features[name].dtype !== dtype || features[name].shape[0] !== 1) rep.error('feature.required', IP, `${name} must be ${dtype} with shape [1]`);
  }
  if (Object.values(features).some((f) => f.dtype === 'video')) rep.warn('feature.video', IP, 'video features are not checked by this validator');

  // profile
  const mimic = isObj(info.mimic) ? info.mimic : null;
  const profile = mimic && typeof mimic.profile === 'string' ? mimic.profile : info.robot_type === 'human_hands_mediapipe21' ? MIMIC_PROFILE : null;
  if (profile && profile !== MIMIC_PROFILE) rep.warn('profile.unknown', IP, `unknown profile ${profile}; only LeRobot checks were run`);
  const hands = profile === MIMIC_PROFILE;
  let passScore = NaN;
  if (hands) {
    if (!mimic) rep.error('profile.info', IP, 'robot_type is human_hands_mediapipe21 but there is no "mimic" block');
    else {
      passScore = typeof mimic.step_pass_score === 'number' ? mimic.step_pass_score : NaN;
      if (!(passScore >= 0 && passScore <= 100)) rep.error('profile.info', IP, `mimic.step_pass_score must be a number in 0–100, got ${JSON.stringify(mimic.step_pass_score)}`);
      if (JSON.stringify(mimic.landmarks) !== JSON.stringify(HAND_LANDMARKS)) rep.error('profile.info', IP, 'mimic.landmarks must list the 21 MediaPipe hand landmarks in order');
    }
    for (const [name, [dtype, dim]] of Object.entries(PROFILE_FEATURES)) {
      const f = features[name];
      if (!f) rep.error('profile.feature', IP, `profile ${MIMIC_PROFILE} requires feature ${name}`);
      else if (f.dtype !== dtype || f.shape.length !== 1 || f.shape[0] !== dim) rep.error('profile.feature', IP, `${name} must be ${dtype}[${dim}], got ${f.dtype}[${f.shape.join(', ')}]`);
    }
    for (const k of ['observation.state', 'action'])
      if (features[k] && JSON.stringify(features[k].names) !== JSON.stringify(HAND_STATE_NAMES)) rep.error('profile.feature', IP, `${k}.names must be left/right × 21 landmarks × x,y,z then left.present, right.present`);
  }

  // ------------------------------------------------------------------ tasks.jsonl
  const tasks = readJsonl(files, 'meta/tasks.jsonl', rep);
  const taskIndexByText = new Map<string, number>();
  if (!tasks) rep.error('file.missing', 'meta/tasks.jsonl', 'missing');
  else {
    tasks.forEach((t, i) => {
      if (!isObj(t) || t.task_index !== i) rep.error('tasks.index', 'meta/tasks.jsonl', `line ${i + 1}: task_index must be ${i}`);
      const text = isObj(t) ? t.task : undefined;
      if (typeof text !== 'string' || !text) rep.error('tasks.text', 'meta/tasks.jsonl', `line ${i + 1}: task must be a non-empty string`);
      else if (taskIndexByText.has(text)) rep.error('tasks.unique', 'meta/tasks.jsonl', `line ${i + 1}: duplicate task ${JSON.stringify(text)}`);
      else taskIndexByText.set(text, i);
    });
    if (isInt(info.total_tasks) && tasks.length !== info.total_tasks) rep.error('info.totals', IP, `total_tasks is ${info.total_tasks} but tasks.jsonl has ${tasks.length}`);
  }

  // ------------------------------------------------------------------ episodes.jsonl
  const rawEps = readJsonl(files, 'meta/episodes.jsonl', rep);
  const EP = 'meta/episodes.jsonl';
  const episodes: Episode[] = [];
  if (!rawEps) rep.error('file.missing', EP, 'missing');
  else
    rawEps.forEach((e, i) => {
      if (!isObj(e)) return rep.error('episodes.type', EP, `line ${i + 1}: must be an object`);
      if (e.episode_index !== i) rep.error('episodes.index', EP, `line ${i + 1}: episode_index must be ${i}, got ${JSON.stringify(e.episode_index)}`);
      if (!isInt(e.length) || e.length < 1) rep.error('episodes.length', EP, `episode ${i}: length must be a positive integer`);
      const ts = e.tasks;
      if (!Array.isArray(ts) || !ts.length || !ts.every((t) => typeof t === 'string')) rep.error('episodes.tasks', EP, `episode ${i}: tasks must be a non-empty list of strings`);
      else for (const t of ts) if (tasks && !taskIndexByText.has(t)) rep.error('episodes.tasks', EP, `episode ${i}: task ${JSON.stringify(t)} is not in tasks.jsonl`);
      episodes.push({ ...e, episode_index: i, length: isInt(e.length) ? e.length : 0, tasks: Array.isArray(ts) ? (ts as string[]) : [] });
    });
  const totalFrames = episodes.reduce((a, e) => a + e.length, 0);
  if (rawEps) {
    if (isInt(info.total_episodes) && episodes.length !== info.total_episodes) rep.error('info.totals', IP, `total_episodes is ${info.total_episodes} but episodes.jsonl has ${episodes.length}`);
    if (isInt(info.total_frames) && totalFrames !== info.total_frames) rep.error('info.totals', IP, `total_frames is ${info.total_frames} but episode lengths sum to ${totalFrames}`);
  }
  if (isInt(info.chunks_size) && info.chunks_size > 0 && isInt(info.total_chunks)) {
    const need = Math.ceil(episodes.length / info.chunks_size);
    if (info.total_chunks !== need && info.total_chunks !== Math.max(1, need)) rep.error('info.totals', IP, `total_chunks is ${info.total_chunks}, expected ${need}`);
  }
  if (!isObj(info.splits)) rep.error('info.splits', IP, 'splits must be an object such as {"train": "0:N"}');
  else
    for (const [split, range] of Object.entries(info.splits)) {
      const m = typeof range === 'string' ? /^(\d+):(\d+)$/.exec(range) : null;
      if (!m || Number(m[1]) > Number(m[2]) || Number(m[2]) > episodes.length) rep.error('info.splits', IP, `splits.${split} must be "start:end" within 0:${episodes.length}, got ${JSON.stringify(range)}`);
    }

  // profile: episode records
  let successes: number | null = null;
  const stepScores: StepScore[][] = [];
  if (hands) {
    successes = 0;
    for (const e of episodes) {
      const at = `episode ${e.episode_index}`;
      const scores = Array.isArray(e.step_scores) ? (e.step_scores as unknown[]) : null;
      const ok: StepScore[] = [];
      if (!scores) rep.error('profile.episode', EP, `${at}: step_scores must be a list`);
      else
        for (const s of scores) {
          if (!isObj(s) || !isNonNegInt(s.index) || typeof s.label !== 'string' || typeof s.score !== 'number' || typeof s.completed !== 'boolean' || typeof s.passed !== 'boolean') {
            rep.error('profile.episode', EP, `${at}: each step_scores entry needs index, label, score, completed, passed`);
            continue;
          }
          if (!(s.score >= 0 && s.score <= 100)) rep.error('profile.score', EP, `${at}: step ${s.index} score ${s.score} is outside 0–100`);
          const shouldPass = s.completed && s.score >= passScore;
          if (Number.isFinite(passScore) && s.passed !== shouldPass) rep.error('profile.success', EP, `${at}: step ${s.index} passed=${s.passed} but completed=${s.completed}, score=${s.score}, pass mark ${passScore}`);
          ok.push(s as unknown as StepScore);
        }
      stepScores[e.episode_index] = ok;
      if (new Set(ok.map((s) => s.index)).size !== ok.length) rep.error('profile.episode', EP, `${at}: step_scores lists a step twice`);
      if (typeof e.success !== 'boolean') rep.error('profile.episode', EP, `${at}: success must be true or false`);
      if (typeof e.rep_completed !== 'boolean') rep.error('profile.episode', EP, `${at}: rep_completed must be true or false`);
      const failed = e.failed_steps;
      if (!Array.isArray(failed) || !failed.every(isNonNegInt)) rep.error('profile.episode', EP, `${at}: failed_steps must be a list of step indices`);
      else {
        for (const s of ok) {
          if (!s.passed && !failed.includes(s.index)) rep.error('profile.success', EP, `${at}: step ${s.index} did not pass but is not in failed_steps`);
          if (s.passed && failed.includes(s.index)) rep.error('profile.success', EP, `${at}: step ${s.index} passed but is in failed_steps`);
        }
        if (typeof e.success === 'boolean' && typeof e.rep_completed === 'boolean') {
          const should = e.rep_completed && failed.length === 0 && ok.length > 0;
          if (e.success !== should) rep.error('profile.success', EP, `${at}: success=${e.success} but rep_completed=${e.rep_completed} and failed_steps=[${failed.join(', ')}]`);
        }
      }
      if (e.success === true) successes++;
      if (typeof e.learner !== 'string' || !e.learner) rep.error('profile.episode', EP, `${at}: learner must be a non-empty string`);
      if (typeof e.synthetic !== 'boolean') rep.error('profile.episode', EP, `${at}: synthetic must be true or false`);
    }
  }

  // profile: steps.json
  let stepLabels: string[][] = [];
  if (hands) {
    const steps = readJson(files, 'meta/steps.json', rep);
    if (steps === undefined) rep.error('file.missing', 'meta/steps.json', `missing (required by ${MIMIC_PROFILE})`);
    else if (isObj(steps)) {
      stepLabels = (tasks ?? []).map((_, ti) => {
        const t = steps[String(ti)];
        if (!isObj(t) || !Array.isArray(t.steps) || !t.steps.every((x) => typeof x === 'string')) {
          rep.error('profile.steps', 'meta/steps.json', `task ${ti} needs {"skill_id", "steps": [labels…]}`);
          return [];
        }
        if (t.kinds !== undefined && (!Array.isArray(t.kinds) || t.kinds.length !== t.steps.length)) rep.error('profile.steps', 'meta/steps.json', `task ${ti}: kinds must have one entry per step`);
        return t.steps as string[];
      });
    } else if (steps !== null) rep.error('profile.steps', 'meta/steps.json', 'must be an object keyed by task_index');
  }

  // ------------------------------------------------------------------ episode Parquet files
  const chunksSize = isInt(info.chunks_size) && info.chunks_size > 0 ? info.chunks_size : 1000;
  const expected = new Set<string>();
  const statsByEpisode: ReturnType<typeof computeStats>[] = [];
  const parquetFeatures = Object.entries(features).filter(([, f]) => !NOT_IN_PARQUET.has(f.dtype));
  let globalIndex = 0;
  for (const e of episodes) {
    const path = dataPath ? formatDataPath(dataPath, e.episode_index, chunksSize) : '';
    expected.add(path);
    const startIndex = globalIndex;
    globalIndex += e.length;
    const buf = files.get(path);
    if (!buf) {
      if (dataPath) rep.error('file.missing', path, `episode ${e.episode_index}'s data file is missing`);
      continue;
    }
    const ab = buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength) as ArrayBuffer;
    let rows: Row[];
    try {
      const meta = parquetMetadata(ab);
      const cols = parquetSchema(meta).children;
      const byName = new Map(cols.map((c) => [c.element.name, c]));
      for (const [name, f] of parquetFeatures) {
        const c = byName.get(name);
        if (!c) {
          rep.error('parquet.column', path, `column ${name} (declared in info.json) is missing`);
          continue;
        }
        const leaf = (n: typeof c): typeof c => (n.children.length ? leaf(n.children[0]) : n);
        const isList = c.children.length > 0;
        const phys = leaf(c).element.type;
        if (f.dtype === 'image') continue;
        if (f.shape[0] > 1 && !isList) rep.error('parquet.type', path, `${name} has shape [${f.shape[0]}] but is not a list column`);
        if (f.shape[0] === 1 && isList) rep.error('parquet.type', path, `${name} has shape [1] but is a list column`);
        if (phys !== PHYSICAL[f.dtype]) rep.error('parquet.type', path, `${name} is ${phys} in Parquet; ${f.dtype} needs ${PHYSICAL[f.dtype]}`);
      }
      for (const name of byName.keys()) if (!features[name]) rep.error('parquet.column', path, `column ${name} is not declared in info.json features`);
      if (Number(meta.num_rows) !== e.length) rep.error('parquet.rows', path, `has ${meta.num_rows} rows; episodes.jsonl says length ${e.length}`);
      rows = (await parquetReadObjects({ file: ab })) as Row[];
    } catch (err) {
      rep.error('parquet.read', path, `cannot read: ${(err as Error).message}`);
      continue;
    }
    const taskIndex = taskIndexByText.get(e.tasks[0]);
    checkRows(rows, e, { path, fps: typeof fps === 'number' ? fps : NaN, startIndex, taskIndex, features, rep });
    if (hands) checkHandRows(rows, e, { path, rep, labels: stepLabels[taskIndex ?? -1], scores: stepScores[e.episode_index] ?? [] });
    if (opts.checkStats !== false) statsByEpisode[e.episode_index] = computeStats(rows, parquetFeatures);
  }
  for (const p of files.keys()) if (p.startsWith('data/') && p.endsWith('.parquet') && !expected.has(p)) rep.warn('file.extra', p, 'Parquet file that no episode points to');

  // ------------------------------------------------------------------ stats
  const statFeatures = Object.entries(features).filter(([, f]) => f.dtype !== 'string' && !NOT_IN_PARQUET.has(f.dtype) && f.dtype !== 'image');
  const ES = 'meta/episodes_stats.jsonl';
  const epStats = readJsonl(files, ES, rep);
  if (!epStats) {
    if (v21) rep.error('file.missing', ES, 'missing (required by v2.1)');
  } else {
    if (epStats.length !== episodes.length) rep.error('stats.count', ES, `${epStats.length} lines for ${episodes.length} episodes`);
    epStats.forEach((line, i) => {
      if (!isObj(line) || line.episode_index !== i || !isObj(line.stats)) return rep.error('stats.shape', ES, `line ${i + 1}: needs {"episode_index": ${i}, "stats": {…}}`);
      checkStatBlock(line.stats, statFeatures, ES, `episode ${i}`, rep, episodes[i]?.length);
      const computed = statsByEpisode[i];
      if (computed) compareStats(line.stats, computed, ES, `episode ${i}`, rep);
    });
  }
  const agg = readJson(files, 'meta/stats.json', rep);
  if (agg === undefined) {
    if (!v21) rep.error('file.missing', 'meta/stats.json', 'missing (required by v2.0)');
    else rep.warn('file.missing', 'meta/stats.json', 'missing (older LeRobot readers need it)');
  } else if (isObj(agg)) {
    // an empty dataset has nothing to describe
    if (totalFrames > 0) checkStatBlock(agg, statFeatures, 'meta/stats.json', 'dataset', rep, totalFrames);
  }
  else if (agg !== null) rep.error('stats.shape', 'meta/stats.json', 'must be an object');

  if (!files.has('README.md')) rep.warn('file.missing', 'README.md', 'no dataset card');

  return report({ profile: hands ? MIMIC_PROFILE : null, codebaseVersion: version, episodes: episodes.length, frames: totalFrames, tasks: tasks?.length ?? 0, successes });
}

// ---------------------------------------------------------------------------------------------

interface RowCtx {
  path: string;
  fps: number;
  startIndex: number;
  taskIndex: number | undefined;
  features: Record<string, Feature>;
  rep: Reporter;
}

/** LeRobot invariants on one episode's rows. */
function checkRows(rows: Row[], e: Episode, c: RowCtx): void {
  const { path, rep } = c;
  const n = rows.length;
  rows.forEach((r, i) => {
    const at = `row ${i}`;
    if (num(r.frame_index) !== i) rep.error('parquet.frame_index', path, `${at}: frame_index ${fmt(num(r.frame_index))}, expected ${i}`);
    if (num(r.episode_index) !== e.episode_index) rep.error('parquet.episode_index', path, `${at}: episode_index ${fmt(num(r.episode_index))}, expected ${e.episode_index}`);
    if (num(r.index) !== c.startIndex + i) rep.error('parquet.index', path, `${at}: index ${fmt(num(r.index))}, expected ${c.startIndex + i} (global, contiguous across episodes)`);
    if (c.taskIndex !== undefined && num(r.task_index) !== c.taskIndex) rep.error('parquet.task_index', path, `${at}: task_index ${fmt(num(r.task_index))}, but the episode's task is ${c.taskIndex}`);
    const ts = num(r.timestamp);
    if (!Number.isFinite(ts)) rep.error('parquet.timestamp', path, `${at}: timestamp is not a number`);
    else if (i > 0 && Number.isFinite(c.fps)) {
      const dt = ts - num(rows[i - 1].timestamp);
      if (Math.abs(dt - 1 / c.fps) > TS_TOL) rep.error('parquet.timestamp', path, `${at}: timestamp step ${fmt(dt)} s, expected 1/fps = ${fmt(1 / c.fps)} s`);
    }
    if ('next.done' in r && r['next.done'] !== (i === n - 1)) rep.error('parquet.done', path, `${at}: next.done must be true only on the last frame`);
    for (const [name, f] of Object.entries(c.features)) {
      if (!(name in r) || NOT_IN_PARQUET.has(f.dtype) || f.dtype === 'image') continue;
      const v = r[name];
      if (f.shape[0] > 1) {
        if (!Array.isArray(v) || v.length !== f.shape[0]) rep.error('parquet.shape', path, `${at}: ${name} must have ${f.shape[0]} values, got ${Array.isArray(v) ? v.length : typeof v}`);
        else if (!v.every((x) => typeof x === 'number' && Number.isFinite(x))) rep.error('parquet.finite', path, `${at}: ${name} has a NaN or infinite value`);
      } else if (f.dtype === 'string' && typeof v !== 'string') rep.error('parquet.value', path, `${at}: ${name} must be a string`);
      else if (f.dtype === 'bool' && typeof v !== 'boolean') rep.error('parquet.value', path, `${at}: ${name} must be a boolean`);
      else if ((f.dtype === 'int64' || f.dtype === 'int32') && !Number.isInteger(num(v))) rep.error('parquet.value', path, `${at}: ${name} must be an integer`);
    }
  });
  if (n && Number.isFinite(num(rows[0].timestamp)) && Math.abs(num(rows[0].timestamp)) > TS_TOL) rep.warn('parquet.timestamp', path, `first timestamp is ${fmt(num(rows[0].timestamp))}, not 0`);
}

/** Mimic hands profile invariants on one episode's rows. */
function checkHandRows(rows: Row[], e: Episode, c: { path: string; rep: Reporter; labels: string[] | undefined; scores: StepScore[] }): void {
  const { path, rep } = c;
  const n = rows.length;
  const byIndex = new Map(c.scores.map((s) => [s.index, s]));
  const reached = new Set<number>();
  let prevStep = -Infinity;
  rows.forEach((r, i) => {
    const at = `row ${i}`;
    const state = r['observation.state'];
    if (Array.isArray(state) && state.length === STATE_DIM) {
      for (const [h, side] of [
        [0, 'left'],
        [1, 'right'],
      ] as const) {
        const present = state[126 + h];
        const xyz = state.slice(h * 63, h * 63 + 63) as number[];
        if (present !== 0 && present !== 1) rep.error('hands.presence', path, `${at}: ${side}.present must be 0 or 1, got ${present}`);
        else if (present === 0 && xyz.some((v) => v !== 0)) rep.error('hands.padding', path, `${at}: ${side} hand is absent but its landmarks are not zero`);
        else if (present === 1) {
          if (xyz.every((v) => v === 0)) rep.error('hands.empty', path, `${at}: ${side} hand is present but all its landmarks are zero`);
          const xy = xyz.filter((_, k) => k % 3 !== 2);
          if (xy.some((v) => v < -0.5 || v > 1.5)) rep.warn('hands.range', path, `${at}: ${side} hand x/y outside −0.5…1.5 (normalised image coordinates)`);
        }
      }
      const next = i < n - 1 ? rows[i + 1]['observation.state'] : state;
      const action = r.action;
      if (Array.isArray(action) && Array.isArray(next) && (action.length !== next.length || action.some((v, k) => v !== next[k])))
        rep.error('hands.action', path, `${at}: action must equal the ${i < n - 1 ? 'next' : 'same (last)'} frame's observation.state`);
    }

    const si = num(r['step.index']);
    const label = r['step.label'];
    const res = byIndex.get(si);
    if (!Number.isInteger(si) || si < -1) rep.error('steps.index', path, `${at}: step.index ${si} must be -1 or a step index`);
    else if (si === -1) {
      if (label !== '') rep.error('steps.label', path, `${at}: step.label must be "" when step.index is -1`);
    } else {
      reached.add(si);
      if (c.labels && si >= c.labels.length) rep.error('steps.index', path, `${at}: step.index ${si} but meta/steps.json lists ${c.labels.length} steps for this task`);
      const want = res?.label ?? c.labels?.[si];
      if (typeof label !== 'string' || !label) rep.error('steps.label', path, `${at}: step.label is empty for step ${si}`);
      else if (want !== undefined && label !== want) rep.error('steps.label', path, `${at}: step.label ${JSON.stringify(label)}, expected ${JSON.stringify(want)}`);
    }
    if (Number.isInteger(si) && si < prevStep) rep.warn('steps.order', path, `${at}: step.index goes back from ${prevStep} to ${si}`);
    if (Number.isInteger(si)) prevStep = si;

    const score = num(r['step.score']);
    if (res) {
      if (!(Math.abs(score - res.score) <= 0.01 + Math.abs(res.score) * 1e-6)) rep.error('steps.score', path, `${at}: step.score ${fmt(score)}, but episodes.jsonl scores step ${si} ${res.score}`);
    } else if (!Number.isNaN(score)) rep.error('steps.score', path, `${at}: step.score must be NaN for a step with no score (got ${fmt(score)})`);
    if (r['step.success'] !== (res?.passed ?? false)) rep.error('steps.success', path, `${at}: step.success=${r['step.success']}, but step ${si} ${res ? (res.passed ? 'passed' : 'failed') : 'has no score'}`);
    const wantNext = i === n - 1 && e.success === true;
    if (r['next.success'] !== wantNext) rep.error('steps.next_success', path, `${at}: next.success must be ${wantNext} (true only on the last frame of a successful episode)`);

    const bend = num(r['observation.bend_angle']);
    if (!Number.isNaN(bend) && !(bend >= -360 && bend <= 360)) rep.error('hands.bend', path, `${at}: observation.bend_angle ${fmt(bend)} is not NaN or a plausible angle`);
  });
  if (Array.isArray(e.steps_reached)) {
    const want = [...reached].sort((a, b) => a - b);
    if (JSON.stringify(e.steps_reached) !== JSON.stringify(want)) rep.error('steps.reached', 'meta/episodes.jsonl', `episode ${e.episode_index}: steps_reached [${(e.steps_reached as number[]).join(', ')}] but the frames reach [${want.join(', ')}]`);
  }
}

// ---------------------------------------------------------------------------------------------

interface Computed {
  min: number[];
  max: number[];
  mean: number[];
  count: number;
}

function computeStats(rows: Row[], feats: [string, Feature][]): Record<string, Computed> {
  const out: Record<string, Computed> = {};
  for (const [name, f] of feats) {
    if (f.dtype === 'string' || f.dtype === 'image') continue;
    const dim = f.shape[0];
    const min = new Array<number>(dim).fill(Infinity);
    const max = new Array<number>(dim).fill(-Infinity);
    const sum = new Array<number>(dim).fill(0);
    const cnt = new Array<number>(dim).fill(0);
    for (const r of rows) {
      const v = r[name];
      for (let d = 0; d < dim; d++) {
        const x = dim > 1 ? num((v as unknown[])?.[d]) : typeof v === 'boolean' ? (v ? 1 : 0) : num(v);
        if (!Number.isFinite(x)) continue;
        if (x < min[d]) min[d] = x;
        if (x > max[d]) max[d] = x;
        sum[d] += x;
        cnt[d]++;
      }
    }
    out[name] = { min, max, mean: sum.map((s, d) => (cnt[d] ? s / cnt[d] : NaN)), count: rows.length };
  }
  return out;
}

const statNum = (v: unknown) => (v === null ? NaN : typeof v === 'number' ? v : undefined);

function checkStatBlock(stats: Record<string, unknown>, feats: [string, Feature][], path: string, at: string, rep: Reporter, frames?: number): void {
  for (const [name, f] of feats) {
    const s = stats[name];
    if (!isObj(s)) {
      rep.error('stats.missing', path, `${at}: no stats for ${name}`);
      continue;
    }
    for (const k of ['min', 'max', 'mean', 'std']) {
      const v = s[k];
      if (!Array.isArray(v) || v.length !== f.shape[0] || !v.every((x) => statNum(x) !== undefined)) rep.error('stats.shape', path, `${at}: ${name}.${k} must be ${f.shape[0]} numbers (null for no data)`);
    }
    const count = Array.isArray(s.count) ? s.count[0] : undefined;
    if (!isNonNegInt(count)) rep.error('stats.shape', path, `${at}: ${name}.count must be [n]`);
    else if (frames !== undefined && count > frames) rep.error('stats.count', path, `${at}: ${name}.count ${count} exceeds ${frames} frames`);
    if (Array.isArray(s.min) && Array.isArray(s.max) && Array.isArray(s.mean))
      for (let d = 0; d < f.shape[0]; d++) {
        const [mn, mx, me] = [statNum(s.min[d]), statNum(s.max[d]), statNum(s.mean[d])];
        if (mn !== undefined && mx !== undefined && me !== undefined && Number.isFinite(mn) && !(mn <= me + 1e-6 && me <= mx + 1e-6)) {
          rep.error('stats.order', path, `${at}: ${name}[${d}] needs min ≤ mean ≤ max (${fmt(mn)}, ${fmt(me)}, ${fmt(mx)})`);
          break;
        }
      }
  }
}

function compareStats(stats: Record<string, unknown>, computed: Record<string, Computed>, path: string, at: string, rep: Reporter): void {
  for (const [name, c] of Object.entries(computed)) {
    const s = stats[name];
    if (!isObj(s)) continue;
    for (const k of ['min', 'max', 'mean'] as const) {
      const got = s[k];
      if (!Array.isArray(got)) continue;
      for (let d = 0; d < c[k].length; d++) {
        const want = c[k][d];
        const have = statNum(got[d]) ?? NaN;
        const bothEmpty = !Number.isFinite(want) && Number.isNaN(have);
        if (!bothEmpty && !(Math.abs(have - want) <= 1e-4 + 1e-4 * Math.abs(want))) {
          rep.error('stats.value', path, `${at}: ${name}.${k}[${d}] is ${fmt(have)} but the data gives ${fmt(want)}`);
          break;
        }
      }
    }
  }
}
