/**
 * Synthetic landmark sequences for tests and the camera-free demo.
 *
 * A small forward-kinematics hand model produces MediaPipe-shaped landmarks (21 × xyz,
 * image-normalised) from a handful of pose parameters. A scripted two-hand motion that
 * resembles tying a square knot (five moves separated by pauses) is the "expert"; learners
 * are the same script with time warping, a different body position/size, pose error and
 * landmark jitter, or a different motion altogether.
 */
import type { HandFrame, HandObs, Side, SkillPack, Step } from './types';

// ---------------------------------------------------------------- random

export function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function gaussian(rand: () => number): number {
  const u = Math.max(rand(), 1e-12);
  const v = rand();
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
}

// ---------------------------------------------------------------- hand model

export interface HandPose {
  /** wrist position in isotropic image coords (units of image height). */
  x: number;
  y: number;
  /** wrist→middle-MCP length in image heights. */
  size: number;
  yaw: number;
  pitch: number;
  roll: number;
  /** thumb, index, middle, ring, pinky; 0 = straight, 1 = fully curled. */
  curl: [number, number, number, number, number];
  /** 0 = fingers together, 1 = normal, 2 = wide. */
  spread: number;
  /** anatomy: finger / thumb bone lengths relative to the model (1 = default hand) */
  fingerScale?: number;
  thumbScale?: number;
}

type V3 = [number, number, number];

const deg = Math.PI / 180;
const FINGER_BASES: V3[] = [
  [0.32, 0.92, 0],
  [0.07, 1.0, 0],
  [-0.16, 0.95, 0],
  [-0.36, 0.82, 0],
];
const FINGER_SPLAY = [8 * deg, 0, -6 * deg, -14 * deg];
const FINGER_LENGTHS = [
  [0.42, 0.25, 0.2],
  [0.46, 0.28, 0.21],
  [0.43, 0.26, 0.2],
  [0.34, 0.2, 0.18],
];
const FINGER_MAX_BEND = [80 * deg, 100 * deg, 60 * deg];
const THUMB_BASE: V3 = [0.2, 0.22, 0.04];
const THUMB_DIR: V3 = norm([0.75, 0.6, 0.25]);
const THUMB_LENGTHS = [0.36, 0.3, 0.24];
const THUMB_MAX_BEND = [25 * deg, 50 * deg, 70 * deg];
const THUMB_NORMAL: V3 = norm([-0.6, 0, 0.8]);

function norm(v: V3): V3 {
  const l = Math.hypot(v[0], v[1], v[2]) || 1;
  return [v[0] / l, v[1] / l, v[2] / l];
}
function cross(a: V3, b: V3): V3 {
  return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
}
function rotate(v: V3, axis: V3, th: number): V3 {
  const c = Math.cos(th);
  const s = Math.sin(th);
  const k = axis;
  const kxv = cross(k, v);
  const kdv = k[0] * v[0] + k[1] * v[1] + k[2] * v[2];
  return [
    v[0] * c + kxv[0] * s + k[0] * kdv * (1 - c),
    v[1] * c + kxv[1] * s + k[1] * kdv * (1 - c),
    v[2] * c + kxv[2] * s + k[2] * kdv * (1 - c),
  ];
}

function chain(base: V3, dir: V3, lengths: number[], bends: number[], normal: V3, out: V3[]): void {
  let p = base;
  let d = dir;
  out.push(p);
  for (let k = 0; k < lengths.length; k++) {
    if (bends[k]) d = rotate(d, norm(cross(d, normal)), bends[k]);
    p = [p[0] + d[0] * lengths[k], p[1] + d[1] * lengths[k], p[2] + d[2] * lengths[k]];
    out.push(p);
  }
}

/** Local-frame landmarks of a right hand, palm facing +z, fingers along +y, wrist at origin. */
function localHand(pose: HandPose): V3[] {
  const pts: V3[] = [[0, 0, 0]];
  const normal: V3 = [0, 0, 1];
  // thumb: CMC is landmark 1, bends at CMC/MCP/IP
  const tc = pose.curl[0];
  const thumb: V3[] = [];
  const ts = pose.thumbScale ?? 1;
  const fs = pose.fingerScale ?? 1;
  chain(THUMB_BASE, THUMB_DIR, THUMB_LENGTHS.map((l) => l * ts), THUMB_MAX_BEND.map((b) => b * tc), THUMB_NORMAL, thumb);
  pts.push(...thumb); // 1..4
  for (let f = 0; f < 4; f++) {
    const splay = FINGER_SPLAY[f] * pose.spread;
    const dir: V3 = [Math.sin(splay), Math.cos(splay), 0];
    const c = pose.curl[f + 1];
    const out: V3[] = [];
    chain(FINGER_BASES[f], dir, FINGER_LENGTHS[f].map((l) => l * fs), FINGER_MAX_BEND.map((b) => b * c), normal, out);
    pts.push(...out);
  }
  return pts;
}

function rotXYZ(p: V3, yaw: number, pitch: number, roll: number): V3 {
  // yaw about y, then pitch about x, then roll about z
  let [x, y, z] = p;
  let c = Math.cos(yaw);
  let s = Math.sin(yaw);
  [x, z] = [x * c + z * s, -x * s + z * c];
  c = Math.cos(pitch);
  s = Math.sin(pitch);
  [y, z] = [y * c - z * s, y * s + z * c];
  c = Math.cos(roll);
  s = Math.sin(roll);
  [x, y] = [x * c - y * s, x * s + y * c];
  return [x, y, z];
}

/**
 * MediaPipe-style landmarks (flat 63) for a hand of the given side in a camera-facing view.
 * Left hands are the mirror image of right hands.
 */
export function renderHand(pose: HandPose, side: Side, aspect: number): number[] {
  const mirror = side === 'Left' ? -1 : 1;
  const local = localHand(pose);
  const out: number[] = new Array(63);
  for (let i = 0; i < local.length; i++) {
    const p: V3 = [local[i][0] * mirror, local[i][1], local[i][2]];
    const r = rotXYZ(p, pose.yaw * mirror, pose.pitch, pose.roll * mirror);
    const xi = pose.x + r[0] * pose.size;
    const yi = pose.y - r[1] * pose.size; // image y grows downward
    const zi = -r[2] * pose.size; // towards camera = negative z in MediaPipe
    out[i * 3] = xi / aspect;
    out[i * 3 + 1] = yi;
    out[i * 3 + 2] = zi / aspect;
  }
  return out;
}

// ---------------------------------------------------------------- scripted motion

export interface TwoHandPose {
  L: HandPose | null;
  R: HandPose | null;
}

export interface Keyframe {
  /** seconds to reach this pose from the previous keyframe */
  dur: number;
  pose: TwoHandPose;
  /** a hold keyframe = a pause between steps */
  hold?: boolean;
}

const PINCH: HandPose['curl'] = [0.45, 0.5, 0.7, 0.75, 0.8];
const GRIP: HandPose['curl'] = [0.6, 0.75, 0.85, 0.9, 0.9];
const FIST: HandPose['curl'] = [0.75, 0.95, 1, 1, 1];

function hp(x: number, y: number, o: Partial<HandPose> = {}): HandPose {
  return { x, y, size: 0.13, yaw: 0, pitch: 0.5, roll: 0, curl: PINCH, spread: 0.6, ...o };
}

/** Subject faces the camera, so their right hand is on the image's left. */
function both(R: HandPose, L: HandPose): TwoHandPose {
  return { R, L };
}

export const SQUARE_KNOT_LABELS = [
  'Cross right end over left',
  'Tuck right end under and pull',
  'Cross left end over right',
  'Tuck left end under and through',
  'Pull both ends tight',
];

export const SQUARE_KNOT_TIPS = [
  'Right end goes over the left.',
  'Tuck the end under, then pull.',
  'Now left goes over right.',
  'Tuck it under and through the loop.',
  'Pull both ends apart firmly.',
];

/** The square-knot-like expert script. Returns keyframes and the index of each step's last keyframe. */
export function squareKnotScript(): { keys: Keyframe[]; stepEnds: number[] } {
  const start = both(hp(0.62, 0.62, { roll: 0.35 }), hp(1.16, 0.62, { roll: 0.35 }));
  const s1a = both(hp(0.8, 0.5, { roll: 0.1, pitch: 0.9 }), hp(1.05, 0.62, { roll: 0.3 }));
  const s1b = both(hp(0.98, 0.5, { roll: -0.2, pitch: 1.1 }), hp(0.88, 0.62, { roll: 0.2 }));
  const s2a = both(hp(0.96, 0.7, { roll: -0.4, pitch: 0.2, yaw: 0.5, curl: GRIP }), hp(0.9, 0.6, { roll: 0.2 }));
  const s2b = both(hp(0.55, 0.62, { roll: 0.4, curl: GRIP }), hp(1.24, 0.62, { roll: 0.4, curl: GRIP }));
  const s3a = both(hp(0.68, 0.62, { roll: 0.3 }), hp(1.0, 0.5, { roll: 0.1, pitch: 0.9 }));
  const s3b = both(hp(0.9, 0.62, { roll: 0.2 }), hp(0.8, 0.5, { roll: -0.2, pitch: 1.1 }));
  const s4a = both(hp(0.92, 0.6, { roll: 0.2 }), hp(0.82, 0.7, { roll: -0.4, pitch: 0.2, yaw: 0.5, curl: GRIP }));
  const s4b = both(hp(0.86, 0.58, { roll: 0.1, curl: GRIP }), hp(0.9, 0.56, { roll: 0.0, pitch: 1.2, yaw: -0.3, curl: GRIP }));
  const s5a = both(hp(0.62, 0.62, { roll: 0.5, curl: FIST }), hp(1.16, 0.62, { roll: 0.5, curl: FIST }));
  const s5b = both(hp(0.46, 0.6, { roll: 0.6, curl: FIST }), hp(1.32, 0.6, { roll: 0.6, curl: FIST }));
  const keys: Keyframe[] = [
    { dur: 0, pose: start },
    { dur: 1.0, pose: start, hold: true },
    { dur: 0.9, pose: s1a },
    { dur: 0.8, pose: s1b },
    { dur: 0.9, pose: s1b, hold: true },
    { dur: 0.8, pose: s2a },
    { dur: 1.0, pose: s2b },
    { dur: 0.9, pose: s2b, hold: true },
    { dur: 0.9, pose: s3a },
    { dur: 0.8, pose: s3b },
    { dur: 0.9, pose: s3b, hold: true },
    { dur: 0.8, pose: s4a },
    { dur: 0.9, pose: s4b },
    { dur: 0.9, pose: s4b, hold: true },
    { dur: 0.8, pose: s5a },
    { dur: 0.9, pose: s5b },
    { dur: 1.0, pose: s5b, hold: true },
  ];
  return { keys, stepEnds: [3, 6, 9, 12, 15] };
}

/** A plausible but wrong performance: open hands waving instead of tying. */
export function wrongScript(): { keys: Keyframe[] } {
  const OPEN: HandPose['curl'] = [0.05, 0.05, 0.05, 0.05, 0.05];
  const a = both(hp(0.5, 0.4, { curl: OPEN, pitch: 0, spread: 1.4 }), hp(1.3, 0.4, { curl: OPEN, pitch: 0, spread: 1.4 }));
  const b = both(hp(0.45, 0.75, { curl: OPEN, pitch: 0, roll: 0.8, spread: 1.4 }), hp(1.35, 0.75, { curl: OPEN, pitch: 0, roll: 0.8, spread: 1.4 }));
  const keys: Keyframe[] = [{ dur: 0, pose: a }];
  for (let i = 0; i < 6; i++) keys.push({ dur: 1.1, pose: i % 2 ? a : b });
  return { keys };
}

/** "Granny knot": the second crossing repeats right-over-left (a classic mistake). */
export function grannyScript(): { keys: Keyframe[]; stepEnds: number[] } {
  const { keys, stepEnds } = squareKnotScript();
  const swapped = keys.map((k, i) => {
    if (i < 8 || i > 13) return k;
    // mirror the hands' roles for steps 3–4
    const { L, R } = k.pose;
    const mirrorPose = (p: HandPose | null, x: number): HandPose | null => (p ? { ...p, x } : null);
    return { ...k, pose: { R: mirrorPose(L, R ? R.x : 0.8), L: mirrorPose(R, L ? L.x : 1.0) } };
  });
  return { keys: swapped, stepEnds };
}

// ---------------------------------------------------------------- sampling

export interface RenderOptions {
  fps: number;
  aspect: number;
  seed?: number;
  /** landmark jitter, std-dev in image-normalised units (MediaPipe ≈ 0.002–0.005). */
  noise?: number;
  /** per-keyframe duration multipliers drawn from [1 - timeWarp, 1 + timeWarp] */
  timeWarp?: number;
  /** learner stands elsewhere / is a different size */
  offset?: [number, number];
  scale?: number;
  /** random error in keyframe poses, 0..1 */
  poseError?: number;
  /** tremor during holds (image units) */
  tremor?: number;
  /** probability per frame of a hand dropping out */
  dropout?: number;
  /** dropouts come in bursts of this many frames (default 1) */
  dropoutBurst?: number;
  /** the learner's anatomy (finger / thumb length multipliers) */
  anatomy?: { finger?: number; thumb?: number };
  /** mirror the whole performance (a left-hander doing the mirror image) */
  mirror?: boolean;
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}
function smooth(t: number): number {
  return t * t * (3 - 2 * t);
}
function lerpPose(a: HandPose, b: HandPose, t: number): HandPose {
  return {
    x: lerp(a.x, b.x, t),
    y: lerp(a.y, b.y, t),
    size: lerp(a.size, b.size, t),
    yaw: lerp(a.yaw, b.yaw, t),
    pitch: lerp(a.pitch, b.pitch, t),
    roll: lerp(a.roll, b.roll, t),
    curl: a.curl.map((c, i) => lerp(c, b.curl[i], t)) as HandPose['curl'],
    spread: lerp(a.spread, b.spread, t),
  };
}

function perturbPose(p: HandPose, rand: () => number, amt: number): HandPose {
  if (!amt) return p;
  const g = () => gaussian(rand) * amt;
  return {
    ...p,
    x: p.x + g() * 0.04,
    y: p.y + g() * 0.04,
    yaw: p.yaw + g() * 0.25,
    pitch: p.pitch + g() * 0.25,
    roll: p.roll + g() * 0.25,
    curl: p.curl.map((c) => Math.min(1, Math.max(0, c + g() * 0.15))) as HandPose['curl'],
    spread: Math.max(0, p.spread + g() * 0.3),
  };
}

export interface RenderedSequence {
  frames: HandFrame[];
  /** time (s) at which each keyframe is reached */
  keyTimes: number[];
  duration: number;
}

export function renderScript(keys: Keyframe[], opts: RenderOptions): RenderedSequence {
  const rand = mulberry32(opts.seed ?? 1);
  const warp = opts.timeWarp ?? 0;
  const scale = opts.scale ?? 1;
  const [ox, oy] = opts.offset ?? [0, 0];
  // scripts are authored for a 16:9 frame; re-centre them for the target aspect
  const srcCx = 16 / 9 / 2;
  const cx = opts.aspect / 2;
  const cy = 0.5;
  // perturb keyframes once (a learner's consistent error), with timing jitter
  const ks = keys.map((k) => ({
    ...k,
    dur: k.dur * (1 + (rand() * 2 - 1) * warp),
    pose: {
      L: k.pose.L ? perturbPose(k.pose.L, rand, opts.poseError ?? 0) : null,
      R: k.pose.R ? perturbPose(k.pose.R, rand, opts.poseError ?? 0) : null,
    },
  }));
  const keyTimes: number[] = [];
  let acc = 0;
  for (const k of ks) {
    acc += k.dur;
    keyTimes.push(acc);
  }
  const duration = acc;
  const frames: HandFrame[] = [];
  const n = Math.floor(duration * opts.fps) + 1;
  let seg = 1;
  const burst = Math.max(1, opts.dropoutBurst ?? 1);
  const dropLeft: Record<string, number> = { Left: 0, Right: 0 };
  for (let f = 0; f < n; f++) {
    const t = f / opts.fps;
    while (seg < ks.length - 1 && keyTimes[seg] < t) seg++;
    const t0 = keyTimes[seg - 1];
    const t1 = keyTimes[seg];
    const u = t1 > t0 ? smooth(Math.min(1, Math.max(0, (t - t0) / (t1 - t0)))) : 1;
    const a = ks[seg - 1].pose;
    const b = ks[Math.min(seg, ks.length - 1)].pose;
    const hands: HandObs[] = [];
    for (const side of ['Left', 'Right'] as const) {
      const key = side === 'Left' ? 'L' : 'R';
      const pa = a[key];
      const pb = b[key];
      if (!pa || !pb) continue;
      if (dropLeft[side] > 0) {
        dropLeft[side]--;
        continue;
      }
      if (opts.dropout && rand() < opts.dropout / burst) {
        dropLeft[side] = burst - 1;
        continue;
      }
      let pose = lerpPose(pa, pb, u);
      pose = { ...pose, x: cx + (pose.x - srcCx) * scale + ox, y: cy + (pose.y - cy) * scale + oy, size: pose.size * scale };
      if (opts.anatomy) pose = { ...pose, fingerScale: opts.anatomy.finger, thumbScale: opts.anatomy.thumb };
      const lm = renderHand(pose, side, opts.aspect);
      const sigma = opts.noise ?? 0;
      const tremor = ks[seg].hold ? (opts.tremor ?? 0) : 0;
      const tx = tremor ? gaussian(rand) * tremor : 0;
      const ty = tremor ? gaussian(rand) * tremor : 0;
      for (let i = 0; i < 21; i++) {
        lm[i * 3] += tx / opts.aspect + (sigma ? gaussian(rand) * sigma : 0);
        lm[i * 3 + 1] += ty + (sigma ? gaussian(rand) * sigma : 0);
        lm[i * 3 + 2] += sigma ? gaussian(rand) * sigma * 2 : 0;
      }
      hands.push({ side, score: 0.95, lm });
    }
    frames.push({ t, hands });
  }
  if (opts.mirror) {
    for (const f of frames)
      f.hands = f.hands.map((hd) => ({ side: hd.side === 'Left' ? 'Right' : 'Left', score: hd.score, lm: hd.lm.map((v, j) => (j % 3 === 0 ? 1 - v : v)) }));
  }
  return { frames, keyTimes, duration };
}

// ---------------------------------------------------------------- ready-made fixtures

export const FIXTURE_ASPECT = 16 / 9;

/** Ground truth for the expert: steps and the pauses between them (seconds). */
export interface ExpertFixture {
  pack: SkillPack;
  /** [start, end] seconds of each true step's motion */
  stepTimes: [number, number][];
}

export function expertFixture(seed = 7): ExpertFixture {
  const { keys, stepEnds } = squareKnotScript();
  const fps = 15;
  const seq = renderScript(keys, { fps, aspect: FIXTURE_ASPECT, seed, noise: 0.0015, tremor: 0.0008 });
  const stepTimes: [number, number][] = [];
  const steps: Step[] = [];
  let prevEnd = 1; // keyframe index where step 1's motion starts (after the opening hold)
  stepEnds.forEach((endKey, i) => {
    const t0 = seq.keyTimes[prevEnd];
    const t1 = seq.keyTimes[endKey];
    stepTimes.push([t0, t1]);
    steps.push({
      index: i,
      label: SQUARE_KNOT_LABELS[i],
      tip: SQUARE_KNOT_TIPS[i],
      start: Math.max(0, Math.round(t0 * fps) - 2),
      end: Math.min(seq.frames.length, Math.round(t1 * fps) + 3),
    });
    prevEnd = endKey + 1;
  });
  const pack: SkillPack = {
    format: 'mimic.skillpack',
    version: 1,
    id: 'demo-square-knot',
    name: 'Square knot (synthetic demo)',
    description: 'Generated two-hand motion that mimics tying a square knot. Use it to try the coach without a tutorial video.',
    createdAt: new Date(0).toISOString(),
    source: { fileName: 'synthetic', durationSec: seq.duration, width: 1280, height: 720, view: 'facing', synthetic: true },
    fps,
    frames: seq.frames,
    steps,
  };
  return { pack, stepTimes };
}

export type LearnerKind = 'good' | 'sloppy' | 'wrong' | 'granny';

/** A learner performance at webcam rate (30 fps). */
export function learnerFixture(kind: LearnerKind, seed = 11, extra: Partial<RenderOptions> = {}): RenderedSequence {
  const base: RenderOptions = {
    fps: 30,
    aspect: 4 / 3, // webcams are usually 4:3 or 16:9; use a different one from the expert on purpose
    seed,
    noise: 0.003,
    timeWarp: 0.35,
    offset: [0.05, 0.04],
    scale: 1.15,
    poseError: 0.25,
    tremor: 0.0015,
    ...extra,
  };
  switch (kind) {
    case 'good':
      return renderScript(squareKnotScript().keys, base);
    case 'sloppy':
      return renderScript(squareKnotScript().keys, { ...base, poseError: 0.9, noise: 0.006, dropout: 0.03 });
    case 'wrong':
      return renderScript(wrongScript().keys, base);
    case 'granny':
      return renderScript(grannyScript().keys, base);
  }
}

/**
 * A demo learner for any pack: replays the expert's steps with random speed changes,
 * jitter and a shifted/scaled body, resampled to `fps`.
 */
export function perturbFrames(
  frames: readonly HandFrame[],
  opts: { fps: number; aspect: number; seed?: number; noise?: number; speedJitter?: number; offset?: [number, number]; scale?: number },
): HandFrame[] {
  if (frames.length < 2) return [];
  const rand = mulberry32(opts.seed ?? 3);
  const t0 = frames[0].t;
  const t1 = frames[frames.length - 1].t;
  const out: HandFrame[] = [];
  let src = t0;
  let speed = 1;
  let nextChange = 0;
  const scale = opts.scale ?? 1;
  const [ox, oy] = opts.offset ?? [0, 0];
  const cx = 0.5;
  const cy = 0.5;
  const at = (t: number) => {
    // binary search for the bracketing frames
    let lo = 0;
    let hi = frames.length - 1;
    while (hi - lo > 1) {
      const mid = (lo + hi) >> 1;
      if (frames[mid].t <= t) lo = mid;
      else hi = mid;
    }
    return { a: frames[lo], b: frames[hi], u: frames[hi].t > frames[lo].t ? Math.min(1, Math.max(0, (t - frames[lo].t) / (frames[hi].t - frames[lo].t))) : 0 };
  };
  for (let k = 0; src <= t1; k++) {
    const t = k / opts.fps;
    if (t >= nextChange) {
      speed = 1 + (rand() * 2 - 1) * (opts.speedJitter ?? 0.3);
      nextChange = t + 0.6 + rand();
    }
    const { a, b, u } = at(src);
    const hands: HandObs[] = [];
    for (const ha of a.hands) {
      const hb = b.hands.find((x) => x.side === ha.side) ?? ha;
      const lm = ha.lm.map((v, j) => {
        let x = v + (hb.lm[j] - v) * u;
        const axis = j % 3;
        if (axis === 0) x = cx + (x - cx) * scale + ox;
        else if (axis === 1) x = cy + (x - cy) * scale + oy;
        else x *= scale;
        return x + (opts.noise ? gaussian(rand) * opts.noise * (axis === 2 ? 2 : 1) : 0);
      });
      hands.push({ side: ha.side, score: ha.score, lm });
    }
    out.push({ t, hands });
    src += speed / opts.fps;
  }
  return out;
}

/**
 * A synthetic calibration: hands rise into view (moving), then hold still, open, palms to the
 * camera, with tracking jitter. 30 fps, 4:3, facing view.
 */
export function calibrationFrames(seed = 5, opts: { fingers?: number; secs?: number } = {}): HandFrame[] {
  const rand = mulberry32(seed);
  const OPEN: HandPose['curl'] = [0.05, 0.05, 0.05, 0.05, 0.05];
  const frames: HandFrame[] = [];
  const secs = opts.secs ?? 5;
  for (let k = 0; k <= secs * 30; k++) {
    const t = k / 30;
    const rise = smooth(Math.min(1, t / 1.2));
    const y = 0.95 - 0.33 * rise;
    const hands: HandObs[] = (
      [
        ['Right', 0.47],
        ['Left', 0.86],
      ] as const
    ).map(([side, x]) => {
      const lm = renderHand({ x, y, size: 0.15, yaw: 0, pitch: 0.05, roll: side === 'Right' ? 0.08 : -0.08, curl: OPEN, spread: 1.1, fingerScale: opts.fingers ?? 1.08 }, side, 4 / 3);
      return { side, score: 0.96, lm: lm.map((v, j) => v + gaussian(rand) * (j % 3 === 2 ? 0.003 : 0.0015)) };
    });
    frames.push({ t, hands });
  }
  return frames;
}
