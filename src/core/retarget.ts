/**
 * Bone retargeting: rebuild the expert's hands with the learner's bone proportions.
 *
 * Pose features are positions relative to the wrist in palm units, which already removes hand
 * size and camera distance. Finger proportions are still personal: someone with long fingers
 * holding exactly the expert's pose has fingertips further from the wrist (in palm units) and
 * would lose points for anatomy rather than technique. Retargeting keeps every bone's direction
 * from the expert and takes its length from the learner's calibration, so only the pose is
 * compared.
 */
import { palmSize } from './features';
import type { HandFrame, Side, SkillPack } from './types';

/** Bones as [parent, child] in topological order (parents come first). */
export const BONES: readonly (readonly [number, number])[] = [
  [0, 1], [1, 2], [2, 3], [3, 4],
  [0, 5], [5, 6], [6, 7], [7, 8],
  [0, 9], [9, 10], [10, 11], [11, 12],
  [0, 13], [13, 14], [14, 15], [15, 16],
  [0, 17], [17, 18], [18, 19], [19, 20],
];

/** Bone lengths in palm units, one per entry of BONES. */
export type BoneRatios = number[];

export type Anatomy = Partial<Record<Side, BoneRatios>>;

const tmp = new Float64Array(63);

/** Lifts image-normalised landmarks into an isotropic space (x and z × aspect). Mirroring does not matter here. */
function lift(lm: ArrayLike<number>, aspect: number, out: Float64Array): Float64Array {
  for (let i = 0; i < 21; i++) {
    out[i * 3] = lm[i * 3] * aspect;
    out[i * 3 + 1] = lm[i * 3 + 1];
    out[i * 3 + 2] = lm[i * 3 + 2] * aspect;
  }
  return out;
}

export function boneRatios(lm: ArrayLike<number>, aspect: number): BoneRatios {
  const p = lift(lm, aspect, tmp);
  const s = palmSize(p);
  return BONES.map(([a, b]) => Math.hypot(p[b * 3] - p[a * 3], p[b * 3 + 1] - p[a * 3 + 1], p[b * 3 + 2] - p[a * 3 + 2]) / s);
}

/** Returns new image-normalised landmarks with the bone lengths of `ratios` (palm units of the source hand). */
export function retargetLandmarks(lm: ArrayLike<number>, aspect: number, ratios: BoneRatios): number[] {
  const p = lift(lm, aspect, new Float64Array(63));
  const s = palmSize(p);
  const q = new Float64Array(63);
  q[0] = p[0];
  q[1] = p[1];
  q[2] = p[2];
  BONES.forEach(([a, b], k) => {
    const dx = p[b * 3] - p[a * 3];
    const dy = p[b * 3 + 1] - p[a * 3 + 1];
    const dz = p[b * 3 + 2] - p[a * 3 + 2];
    const len = Math.hypot(dx, dy, dz) || 1e-9;
    const L = ratios[k] * s;
    q[b * 3] = q[a * 3] + (dx / len) * L;
    q[b * 3 + 1] = q[a * 3 + 1] + (dy / len) * L;
    q[b * 3 + 2] = q[a * 3 + 2] + (dz / len) * L;
  });
  const out = new Array<number>(63);
  for (let i = 0; i < 21; i++) {
    out[i * 3] = q[i * 3] / aspect;
    out[i * 3 + 1] = q[i * 3 + 1];
    out[i * 3 + 2] = q[i * 3 + 2] / aspect;
  }
  return out;
}

/** Element-wise median of several ratio vectors (robust to a few bad frames). */
export function medianRatios(list: readonly BoneRatios[]): BoneRatios | null {
  if (!list.length) return null;
  return BONES.map((_, k) => {
    const v = list.map((r) => r[k]).sort((a, b) => a - b);
    const m = v.length >> 1;
    return v.length % 2 ? v[m] : (v[m - 1] + v[m]) / 2;
  });
}

/** Expert frames with every hand rebuilt to the learner's proportions. One side's ratios stand in for a missing other side. */
export function retargetFrames(frames: readonly HandFrame[], aspect: number, anatomy: Anatomy): HandFrame[] {
  const pick = (s: Side) => anatomy[s] ?? anatomy[s === 'Left' ? 'Right' : 'Left'];
  return frames.map((f) => ({
    t: f.t,
    hands: f.hands.map((hd) => {
      const r = pick(hd.side);
      return r ? { ...hd, lm: retargetLandmarks(hd.lm, aspect, r) } : hd;
    }),
  }));
}

export function retargetPack(p: SkillPack, anatomy: Anatomy | null | undefined): SkillPack {
  if (!anatomy || (!anatomy.Left && !anatomy.Right) || !p.frames.length) return p;
  return { ...p, frames: retargetFrames(p.frames, p.source.width / p.source.height, anatomy) };
}
