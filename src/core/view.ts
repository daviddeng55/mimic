/**
 * Camera-angle invariance. A learner's webcam is rarely set up like the expert's camera: tilted
 * down at a desk, or not quite level. Positional features (joints relative to the wrist, the
 * offset between the hands) turn with the camera, so a crooked camera reads as a crooked hand
 * and every step fails (eval: 10° of roll took step accuracy from 99 % to 77 %).
 *
 * The estimator learns the camera's roll and tilt relative to the expert's view while coaching:
 * it keeps recent pairs of (learner frame, the expert frame DTW matched it to) and, twice a
 * second, finds the roll × tilt that makes the pairs closest under the grading distance itself.
 * A persistent camera turn affects every frame of every step the same way, while a learner's
 * own pose errors vary, so the fit follows the camera. Flexion angles do not depend on the view
 * and are left alone. A small prior keeps the correction at zero when nothing is gained.
 */
import { DEFAULT_WEIGHTS, frameDistance, OFF, OFF_INTER, OFF_MASK, POS_DIM } from './features';

export interface ViewConfig {
  /** largest correction either way (rad) */
  maxAngle: number;
  /** pairs kept for the fit */
  pairs: number;
  /** seconds between kept pairs */
  sampleSec: number;
  /** seconds between fits */
  fitSec: number;
  /** pairs needed before the first fit */
  minPairs: number;
  /** step toward the newest fit (0–1) */
  alpha: number;
  /** cost added per rad² of correction (prior toward a level camera) */
  prior: number;
  /** fraction of pairs that count (the best-matching ones: a mistake's frames are left out) */
  keep: number;
  /** a new fit must lower the cost by at least this fraction, or the estimate stays */
  minGain: number;
}

export const DEFAULT_VIEW: ViewConfig = { maxAngle: 0.7, pairs: 40, sampleSec: 0.25, fitSec: 1, minPairs: 8, alpha: 0.4, prior: 0.1, keep: 0.6, minGain: 0.15 };

const DEG = Math.PI / 180;

/**
 * Turns the positional parts of a feature vector: roll in the image plane, then tilt about the
 * horizontal axis, then yaw about the vertical axis.
 */
export function rotateFeatures(src: Float32Array, roll: number, tilt: number, out: Float32Array = src, yaw = 0): Float32Array {
  if (out !== src) out.set(src);
  if (!roll && !tilt && !yaw) return out;
  const cr = Math.cos(roll);
  const sr = Math.sin(roll);
  const ct = Math.cos(tilt);
  const st = Math.sin(tilt);
  const cy = Math.cos(yaw);
  const sy = Math.sin(yaw);
  const turn = (o: number) => {
    const x = src[o];
    const y = src[o + 1];
    const z = src[o + 2];
    const x1 = x * cr - y * sr;
    const y1 = x * sr + y * cr;
    const y2 = y1 * ct - z * st;
    const z2 = y1 * st + z * ct;
    out[o] = x1 * cy + z2 * sy;
    out[o + 1] = y2;
    out[o + 2] = -x1 * sy + z2 * cy;
  };
  if (src[OFF_MASK]) for (let k = 0; k < POS_DIM; k += 3) turn(OFF.Left + k);
  if (src[OFF_MASK + 1]) for (let k = 0; k < POS_DIM; k += 3) turn(OFF.Right + k);
  if (src[OFF_MASK] && src[OFF_MASK + 1]) turn(OFF_INTER);
  return out;
}

export class ViewEstimator {
  roll = 0;
  tilt = 0;
  yaw = 0;
  fits = 0;
  private readonly cfg: ViewConfig;
  private readonly learner: Float32Array[] = [];
  private readonly expert: Float32Array[] = [];
  private next = 0;
  private lastSample = -Infinity;
  private lastFit = -Infinity;
  private readonly tmp = new Float32Array(OFF_MASK + 2);
  private dists: number[] = [];

  constructor(cfg: Partial<ViewConfig> = {}) {
    this.cfg = { ...DEFAULT_VIEW, ...cfg };
  }

  /** The correction applied to a learner feature vector (in place). */
  apply(f: Float32Array): Float32Array {
    return rotateFeatures(f, this.roll, this.tilt, f, this.yaw);
  }

  /** `raw`: the learner's uncorrected features; `expert`: the expert frame DTW matched them to. */
  observe(raw: Float32Array, expert: Float32Array | undefined, t: number): void {
    if (!expert || t - this.lastSample < this.cfg.sampleSec) return;
    // only frames where the learner shows every hand the expert does tell us about the view (an
    // extra resting hand is fine: the distance ignores hands only the learner shows)
    if ((expert[OFF_MASK] && !raw[OFF_MASK]) || (expert[OFF_MASK + 1] && !raw[OFF_MASK + 1]) || (!expert[OFF_MASK] && !expert[OFF_MASK + 1])) return;
    this.lastSample = t;
    if (this.learner.length < this.cfg.pairs) {
      this.learner.push(Float32Array.from(raw));
      this.expert.push(expert);
    } else {
      this.learner[this.next].set(raw);
      this.expert[this.next] = expert;
      this.next = (this.next + 1) % this.cfg.pairs;
    }
    if (this.learner.length >= this.cfg.minPairs && t - this.lastFit >= this.cfg.fitSec) {
      this.lastFit = t;
      this.fit();
    }
  }

  /** Trimmed mean distance of the pairs under a correction (the best-matching `keep` share), plus the prior. */
  private cost(roll: number, tilt: number, yaw: number): number {
    const n = this.learner.length;
    const d = this.dists;
    d.length = n;
    for (let i = 0; i < n; i++) d[i] = frameDistance(rotateFeatures(this.learner[i], roll, tilt, this.tmp, yaw), this.expert[i], DEFAULT_WEIGHTS);
    d.sort((a, b) => a - b);
    const k = Math.max(1, Math.round(n * this.cfg.keep));
    let s = 0;
    for (let i = 0; i < k; i++) s += d[i];
    return s / k + this.cfg.prior * (roll * roll + tilt * tilt + yaw * yaw);
  }

  /** Pattern search from the current estimate (8° steps, halved down to 1°), then a step toward the best. */
  fit(): void {
    const max = this.cfg.maxAngle;
    const cur = [this.roll, this.tilt, this.yaw];
    const here = this.cost(cur[0], cur[1], cur[2]);
    let best = here;
    const b = [...cur];
    for (let step = 8 * DEG; step >= DEG - 1e-9; ) {
      let moved = false;
      for (let axis = 0; axis < 3 && !moved; axis++)
        for (const sign of [1, -1]) {
          const c3 = [...b];
          c3[axis] += sign * step;
          if (Math.abs(c3[axis]) > max) continue;
          const c = this.cost(c3[0], c3[1], c3[2]);
          if (c < best) {
            best = c;
            b[axis] = c3[axis];
            moved = true;
            break;
          }
        }
      if (!moved) step /= 2;
    }
    this.fits++;
    if (best > here * (1 - this.cfg.minGain)) return; // not worth turning for
    this.roll += this.cfg.alpha * (b[0] - this.roll);
    this.tilt += this.cfg.alpha * (b[1] - this.tilt);
    this.yaw += this.cfg.alpha * (b[2] - this.yaw);
  }
}
