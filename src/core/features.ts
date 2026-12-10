/**
 * Pose features for matching.
 *
 * A frame (0–2 hands) becomes a fixed-length Float32Array:
 *
 *   [ L: 20 joints × xyz relative to wrist / palm size | L: 15 flexion angles / π ]
 *   [ R: same ]
 *   [ inter-hand: (R palm centre − L palm centre) / mean palm size ]
 *   [ mask: L present, R present ]
 *
 * Positions are translation- and scale-invariant (so camera distance and hand
 * size do not matter) but keep orientation (palm up vs palm down matters for
 * knots). Flexion angles are invariant to orientation as well.
 */
import { type ExpertView, type HandFrame, type HandObs, N_LM, type Side } from './types';

export const POS_DIM = (N_LM - 1) * 3; // 60
export const ANG_DIM = 15;
export const HAND_DIM = POS_DIM + ANG_DIM; // 75
export const OFF: Record<Side, number> = { Left: 0, Right: HAND_DIM };
export const OFF_INTER = HAND_DIM * 2; // 150
export const OFF_MASK = OFF_INTER + 3; // 153
export const FEAT_DIM = OFF_MASK + 2; // 155

export const FINGERS = ['thumb', 'index', 'middle', 'ring', 'pinky'] as const;
export type Finger = (typeof FINGERS)[number];

/** Landmark chains per finger, starting at the wrist. Angles are measured at chain[1..3]. */
export const FINGER_CHAINS: readonly (readonly number[])[] = [
  [0, 1, 2, 3, 4],
  [0, 5, 6, 7, 8],
  [0, 9, 10, 11, 12],
  [0, 13, 14, 15, 16],
  [0, 17, 18, 19, 20],
];

/** Landmarks whose mean is the "palm centre". */
const PALM = [0, 5, 9, 13, 17];

export interface FeatureOptions {
  /** width / height of the source image. */
  aspect: number;
  view?: ExpertView;
}

/** Converts a raw MediaPipe hand to isotropic coordinates (units of image height), in the canonical "facing" view. */
export function toIsotropic(lm: ArrayLike<number>, aspect: number, view: ExpertView = 'facing', out?: Float64Array): Float64Array {
  const p = out ?? new Float64Array(N_LM * 3);
  const sx = view === 'pov' ? -aspect : aspect;
  const sz = view === 'pov' ? -aspect : aspect;
  for (let i = 0; i < N_LM; i++) {
    p[i * 3] = lm[i * 3] * sx;
    p[i * 3 + 1] = lm[i * 3 + 1];
    p[i * 3 + 2] = lm[i * 3 + 2] * sz;
  }
  return p;
}

function dist3(p: Float64Array, a: number, b: number): number {
  const dx = p[a * 3] - p[b * 3];
  const dy = p[a * 3 + 1] - p[b * 3 + 1];
  const dz = p[a * 3 + 2] - p[b * 3 + 2];
  return Math.sqrt(dx * dx + dy * dy + dz * dz);
}

/** Robust hand size: mean wrist→MCP length plus the knuckle width. */
export function palmSize(p: Float64Array): number {
  const s = (dist3(p, 0, 5) + dist3(p, 0, 9) + dist3(p, 0, 13) + dist3(p, 0, 17) + dist3(p, 5, 17)) / 5;
  return s > 1e-6 ? s : 1e-6;
}

function palmCentre(p: Float64Array): [number, number, number] {
  let x = 0;
  let y = 0;
  let z = 0;
  for (const i of PALM) {
    x += p[i * 3];
    y += p[i * 3 + 1];
    z += p[i * 3 + 2];
  }
  return [x / PALM.length, y / PALM.length, z / PALM.length];
}

/** Angle (radians, 0 = straight) between bone a→b and bone b→c. */
function bendAngle(p: Float64Array, a: number, b: number, c: number): number {
  const ux = p[b * 3] - p[a * 3];
  const uy = p[b * 3 + 1] - p[a * 3 + 1];
  const uz = p[b * 3 + 2] - p[a * 3 + 2];
  const vx = p[c * 3] - p[b * 3];
  const vy = p[c * 3 + 1] - p[b * 3 + 1];
  const vz = p[c * 3 + 2] - p[b * 3 + 2];
  const nu = Math.sqrt(ux * ux + uy * uy + uz * uz);
  const nv = Math.sqrt(vx * vx + vy * vy + vz * vz);
  if (nu < 1e-9 || nv < 1e-9) return 0;
  let c0 = (ux * vx + uy * vy + uz * vz) / (nu * nv);
  if (c0 > 1) c0 = 1;
  else if (c0 < -1) c0 = -1;
  return Math.acos(c0);
}

/** Flexion angles (radians) of one hand, 3 per finger in FINGERS order. */
export function flexionAngles(p: Float64Array, out?: Float64Array): Float64Array {
  const a = out ?? new Float64Array(ANG_DIM);
  let k = 0;
  for (const ch of FINGER_CHAINS) {
    for (let j = 1; j <= 3; j++) a[k++] = bendAngle(p, ch[j - 1], ch[j], ch[j + 1]);
  }
  return a;
}

const scratchL = new Float64Array(N_LM * 3);
const scratchR = new Float64Array(N_LM * 3);
const scratchAng = new Float64Array(ANG_DIM);

function writeHand(p: Float64Array, out: Float32Array, off: number): number {
  const s = palmSize(p);
  const wx = p[0];
  const wy = p[1];
  const wz = p[2];
  for (let i = 1; i < N_LM; i++) {
    const o = off + (i - 1) * 3;
    out[o] = (p[i * 3] - wx) / s;
    out[o + 1] = (p[i * 3 + 1] - wy) / s;
    out[o + 2] = (p[i * 3 + 2] - wz) / s;
  }
  flexionAngles(p, scratchAng);
  for (let k = 0; k < ANG_DIM; k++) out[off + POS_DIM + k] = scratchAng[k] / Math.PI;
  return s;
}

/** Picks at most one observation per side (highest score wins). */
export function handsBySide(hands: readonly HandObs[]): Partial<Record<Side, HandObs>> {
  const res: Partial<Record<Side, HandObs>> = {};
  for (const h of hands) {
    const cur = res[h.side];
    if (!cur || h.score > cur.score) res[h.side] = h;
  }
  return res;
}

/** Feature vector for one frame. */
export function frameFeatures(frame: HandFrame, opts: FeatureOptions, out?: Float32Array): Float32Array {
  const f = out ?? new Float32Array(FEAT_DIM);
  f.fill(0);
  const by = handsBySide(frame.hands);
  const view = opts.view ?? 'facing';
  let sL = 0;
  let sR = 0;
  if (by.Left) {
    toIsotropic(by.Left.lm, opts.aspect, view, scratchL);
    sL = writeHand(scratchL, f, OFF.Left);
    f[OFF_MASK] = 1;
  }
  if (by.Right) {
    toIsotropic(by.Right.lm, opts.aspect, view, scratchR);
    sR = writeHand(scratchR, f, OFF.Right);
    f[OFF_MASK + 1] = 1;
  }
  if (by.Left && by.Right) {
    const cl = palmCentre(scratchL);
    const cr = palmCentre(scratchR);
    const s = (sL + sR) / 2;
    f[OFF_INTER] = (cr[0] - cl[0]) / s;
    f[OFF_INTER + 1] = (cr[1] - cl[1]) / s;
    f[OFF_INTER + 2] = (cr[2] - cl[2]) / s;
  }
  return f;
}

export function sequenceFeatures(frames: readonly HandFrame[], opts: FeatureOptions): Float32Array[] {
  return frames.map((fr) => frameFeatures(fr, opts));
}

export interface DistanceWeights {
  pos: number;
  ang: number;
  /** weight of the inter-hand term relative to one hand */
  inter: number;
  /** depth (z) is MediaPipe's noisiest axis; down-weight it. */
  z: number;
  /** cost of a hand being present in one frame and absent in the other, in units of (pos + ang). */
  missing: number;
  /** inter-hand differences are capped (palm units) so one wild frame cannot dominate. */
  interCap: number;
  /** palm units → distance units for the inter-hand term */
  interScale: number;
  /** cost when the expert frame shows no hands at all */
  unknown: number;
  /**
   * Power of the generalised mean over a hand's five fingers. 1 is a plain mean, in which one
   * wrong finger is diluted by four right ones. Higher powers let the worst finger dominate,
   * while uniform small errors (tracking noise) keep the same cost.
   */
  fingerPower: number;
  /** Power of the generalised mean over the two hands and the inter-hand term (2 = RMS). */
  partPower: number;
}

export const DEFAULT_WEIGHTS: DistanceWeights = { pos: 1, ang: 1, inter: 0.35, z: 0.5, missing: 0.9, interCap: 4, interScale: 0.5, unknown: 0.3, fingerPower: 3, partPower: 4 };

/** Mean per-joint position error (palm units) between two hands' feature blocks. */
export function handPosError(a: Float32Array, b: Float32Array, off: number, z = DEFAULT_WEIGHTS.z): number {
  let sum = 0;
  for (let i = 0; i < N_LM - 1; i++) {
    const o = off + i * 3;
    const dx = a[o] - b[o];
    const dy = a[o + 1] - b[o + 1];
    const dz = (a[o + 2] - b[o + 2]) * z;
    sum += Math.sqrt(dx * dx + dy * dy + dz * dz);
  }
  return sum / (N_LM - 1);
}

/** Mean absolute flexion error (fraction of π). */
export function handAngError(a: Float32Array, b: Float32Array, off: number): number {
  let sum = 0;
  const o = off + POS_DIM;
  for (let k = 0; k < ANG_DIM; k++) sum += Math.abs(a[o + k] - b[o + k]);
  return sum / ANG_DIM;
}

/** x^p for the powers used here (fast paths for the common ones). */
function pow(x: number, p: number): number {
  if (p === 1) return x;
  if (p === 2) return x * x;
  if (p === 3) return x * x * x;
  if (p === 4) {
    const x2 = x * x;
    return x2 * x2;
  }
  return Math.pow(x, p);
}

function root(x: number, p: number): number {
  if (p === 1) return x;
  if (p === 2) return Math.sqrt(x);
  return Math.pow(x, 1 / p);
}

/**
 * One hand's error: per finger, the mean position error of its four joints (palm units) and
 * the mean flexion error of its three joints (fraction of π); fingers combined by a
 * generalised mean of power `fingerPower` (1 = the mean over all joints).
 */
export function handError(a: Float32Array, b: Float32Array, off: number, w: DistanceWeights = DEFAULT_WEIGHTS): number {
  const p = w.fingerPower;
  const wh = w.pos + w.ang;
  let acc = 0;
  for (let f = 0; f < 5; f++) {
    let pos = 0;
    for (let k = 0; k < 4; k++) {
      const o = off + (f * 4 + k) * 3;
      const dx = a[o] - b[o];
      const dy = a[o + 1] - b[o + 1];
      const dz = (a[o + 2] - b[o + 2]) * w.z;
      pos += Math.sqrt(dx * dx + dy * dy + dz * dz);
    }
    let ang = 0;
    const oa = off + POS_DIM + f * 3;
    for (let k = 0; k < 3; k++) ang += Math.abs(a[oa + k] - b[oa + k]);
    acc += pow((w.pos * (pos / 4) + w.ang * (ang / 3)) / wh, p);
  }
  return root(acc / 5, p);
}

/**
 * Distance between a learner frame `a` and a reference (expert) frame `b`. ≈0 for the same
 * pose, ≈0.1 for MediaPipe jitter, ≥0.5 for clearly different poses.
 *
 * Asymmetric on purpose: a hand missing from the *expert* frame is unknown (usually occluded
 * by the rope or the other hand in the video), so the learner is not penalised for showing
 * it; a hand the expert shows but the learner does not is penalised.
 *
 * Per-hand terms (and the inter-hand term) are combined as a weighted generalised mean of
 * power `partPower` rather than a plain mean, so one badly wrong hand cannot hide behind one
 * perfect hand; within a hand, likewise for one wrong finger (`fingerPower`).
 */
export function frameDistance(a: Float32Array, b: Float32Array, w: DistanceWeights = DEFAULT_WEIGHTS): number {
  let sum = 0;
  let wsum = 0;
  const P = w.partPower;
  for (let s = 0; s < 2; s++) {
    const pa = a[OFF_MASK + s] > 0.5;
    const pb = b[OFF_MASK + s] > 0.5;
    if (pa && pb) {
      sum += pow(handError(a, b, s * HAND_DIM, w), P);
      wsum += 1;
    } else if (pb && !pa) {
      sum += pow(w.missing, P);
      wsum += 1;
    }
  }
  if (a[OFF_MASK] > 0.5 && a[OFF_MASK + 1] > 0.5 && b[OFF_MASK] > 0.5 && b[OFF_MASK + 1] > 0.5) {
    const dx = a[OFF_INTER] - b[OFF_INTER];
    const dy = a[OFF_INTER + 1] - b[OFF_INTER + 1];
    const dz = (a[OFF_INTER + 2] - b[OFF_INTER + 2]) * w.z;
    const t = Math.min(Math.sqrt(dx * dx + dy * dy + dz * dz), w.interCap) * w.interScale;
    sum += w.inter * pow(t, P);
    wsum += w.inter;
  }
  if (wsum > 0) return root(sum / wsum, P);
  // Nothing comparable. If the expert frame is empty but the learner is there, return a
  // neutral cost so DTW neither rushes into nor avoids these frames.
  return a[OFF_MASK] > 0.5 || a[OFF_MASK + 1] > 0.5 ? w.unknown : 0;
}

/** Element-wise mean of feature vectors (mask entries become presence fractions). */
export function meanFeatures(list: readonly Float32Array[]): Float32Array {
  const m = new Float32Array(FEAT_DIM);
  if (!list.length) return m;
  // Hand blocks are averaged only over frames where that hand is present.
  const counts = [0, 0, 0];
  for (const f of list) {
    const pl = f[OFF_MASK] > 0.5;
    const pr = f[OFF_MASK + 1] > 0.5;
    if (pl) {
      counts[0]++;
      for (let k = 0; k < HAND_DIM; k++) m[k] += f[k];
    }
    if (pr) {
      counts[1]++;
      for (let k = 0; k < HAND_DIM; k++) m[HAND_DIM + k] += f[HAND_DIM + k];
    }
    if (pl && pr) {
      counts[2]++;
      for (let k = 0; k < 3; k++) m[OFF_INTER + k] += f[OFF_INTER + k];
    }
  }
  if (counts[0]) for (let k = 0; k < HAND_DIM; k++) m[k] /= counts[0];
  if (counts[1]) for (let k = 0; k < HAND_DIM; k++) m[HAND_DIM + k] /= counts[1];
  if (counts[2]) for (let k = 0; k < 3; k++) m[OFF_INTER + k] /= counts[2];
  m[OFF_MASK] = counts[0] / list.length;
  m[OFF_MASK + 1] = counts[1] / list.length;
  return m;
}
