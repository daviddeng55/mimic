/**
 * Dynamic time warping.
 *
 * - `dtw()`            classic full alignment of two sequences (optional Sakoe-Chiba band).
 * - `StreamingDTW`     subsequence DTW for live coaching: the expert step (reference) must be
 *                      matched in full, but it may start at any learner frame (open begin) and
 *                      we read off the best partial alignment at every frame (open end).
 *                      O(M) time and memory per learner frame.
 */
import { frameDistance } from './features';

export type Dist<T> = (a: T, b: T) => number;

export interface DtwResult {
  /** Sum of local distances along the optimal path. */
  cost: number;
  /** Number of cells on the path. */
  length: number;
  /** cost / length: mean local distance, comparable across sequence lengths. */
  normalized: number;
  /** Optimal path as [i, j] pairs (only when requested). */
  path?: [number, number][];
}

/**
 * Full DTW between `a` (length N) and `b` (length M).
 * `band` is the Sakoe-Chiba radius as a fraction of max(N, M) (1 = unconstrained).
 */
export function dtw<T>(a: readonly T[], b: readonly T[], dist: Dist<T>, opts: { band?: number; path?: boolean } = {}): DtwResult {
  const n = a.length;
  const m = b.length;
  if (!n || !m) return { cost: Infinity, length: 0, normalized: Infinity, path: opts.path ? [] : undefined };
  const bandFrac = opts.band ?? 1;
  // The band must at least cover the diagonal slope difference or no path exists.
  const r = Math.max(Math.ceil(bandFrac * Math.max(n, m)), Math.abs(n - m) + 1);
  const INF = Infinity;
  const D = new Float64Array(n * m).fill(INF);
  const L = new Int32Array(n * m);
  for (let i = 0; i < n; i++) {
    // project the diagonal: j ≈ i * m / n
    const centre = Math.round((i * (m - 1)) / Math.max(1, n - 1));
    const j0 = Math.max(0, centre - r);
    const j1 = Math.min(m - 1, centre + r);
    for (let j = j0; j <= j1; j++) {
      const d = dist(a[i], b[j]);
      const k = i * m + j;
      if (i === 0 && j === 0) {
        D[k] = d;
        L[k] = 1;
        continue;
      }
      let best = INF;
      let bl = 0;
      if (i > 0 && j > 0 && D[k - m - 1] < best) {
        best = D[k - m - 1];
        bl = L[k - m - 1];
      }
      if (i > 0 && D[k - m] < best) {
        best = D[k - m];
        bl = L[k - m];
      }
      if (j > 0 && D[k - 1] < best) {
        best = D[k - 1];
        bl = L[k - 1];
      }
      if (best < INF) {
        D[k] = best + d;
        L[k] = bl + 1;
      }
    }
  }
  const end = n * m - 1;
  const cost = D[end];
  const length = L[end];
  const res: DtwResult = { cost, length, normalized: length ? cost / length : Infinity };
  if (opts.path && Number.isFinite(cost)) {
    const path: [number, number][] = [];
    let i = n - 1;
    let j = m - 1;
    path.push([i, j]);
    while (i > 0 || j > 0) {
      const k = i * m + j;
      const diag = i > 0 && j > 0 ? D[k - m - 1] : INF;
      const up = i > 0 ? D[k - m] : INF;
      const left = j > 0 ? D[k - 1] : INF;
      if (diag <= up && diag <= left) {
        i--;
        j--;
      } else if (up <= left) i--;
      else j--;
      path.push([i, j]);
    }
    res.path = path.reverse();
  }
  return res;
}

/** DTW over feature vectors with the default pose distance. */
export function poseDtw(a: readonly Float32Array[], b: readonly Float32Array[], opts: { band?: number; path?: boolean } = {}): DtwResult {
  return dtw(a, b, frameDistance, opts);
}

export interface StreamState {
  /** Expert frame index the learner is currently at (best open-end alignment). */
  index: number;
  /** index / (M - 1), 0..1 */
  progress: number;
  /** Normalised cost of the best alignment ending at `index`. */
  costAtIndex: number;
  /** Normalised cost of aligning the WHOLE reference, ending at the current learner frame. */
  fullCost: number;
  /** Local distance between the current learner frame and expert frame `index`. */
  local: number;
  /** Learner time covered by the whole-reference alignment (now − its start), in push() time units. */
  fullSpan: number;
}

/**
 * Subsequence DTW, advanced one learner frame at a time.
 *
 * D[j] = best cumulative cost of aligning reference[0..j] to a learner subsequence that ends at the
 * current frame. L[j] is that path's length, so D[j] / L[j] is a mean distance.
 */
export class StreamingDTW<T = Float32Array> {
  private D: Float64Array;
  private L: Float64Array;
  private nD: Float64Array;
  private nL: Float64Array;
  private local: Float64Array;
  /** learner time at which the best path to j started (open begin) */
  private S: Float64Array;
  private nS: Float64Array;
  private now = 0;
  private frames = 0;
  private lastIndex = 0;

  /**
   * @param ref expert frames for one step
   * @param dist local distance
   * @param slack progress picks the furthest expert frame whose normalised cost is within `slack` of the best
   * @param maxBack how far (frames) the progress estimate may move backwards per update; keeps the ghost steady
   * @param prior  shrinkage for choosing progress: a prefix's mean cost is computed as
   *               (D + prior.weight·prior.cost) / (L + prior.weight), so a 1–2 frame "fresh start"
   *               that happens to match cannot beat a long alignment that explains the whole motion.
   */
  constructor(
    private readonly ref: readonly T[],
    private readonly dist: Dist<T>,
    private readonly slack = 0.03,
    private readonly maxBack = 2,
    private readonly prior = { cost: 0.3, weight: 4 },
    private readonly localWeight = 0.5,
  ) {
    const m = ref.length;
    this.D = new Float64Array(m);
    this.L = new Float64Array(m);
    this.nD = new Float64Array(m);
    this.nL = new Float64Array(m);
    this.local = new Float64Array(m);
    this.S = new Float64Array(m);
    this.nS = new Float64Array(m);
    this.reset();
  }

  get length(): number {
    return this.ref.length;
  }

  get framesSeen(): number {
    return this.frames;
  }

  reset(): void {
    this.D.fill(Infinity);
    this.L.fill(0);
    this.frames = 0;
    this.lastIndex = 0;
  }

  /** Adds one learner frame. `t` (e.g. seconds) defaults to the frame count. */
  push(x: T, t: number = this.frames): StreamState {
    const m = this.ref.length;
    const D = this.D;
    const L = this.L;
    const nD = this.nD;
    const nL = this.nL;
    const S = this.S;
    const nS = this.nS;
    this.now = t;
    const loc = this.local;
    for (let j = 0; j < m; j++) loc[j] = this.dist(x, this.ref[j]);
    // open begin: the reference may start at this learner frame
    // Open begin: the reference may start at this learner frame. Staying on ref[0] across
    // learner frames can never be cheaper than starting fresh, so nD[0] is just the local cost.
    nD[0] = loc[0];
    nL[0] = 1;
    nS[0] = t;
    for (let j = 1; j < m; j++) {
      // Three predecessors: (i-1, j-1) diagonal, (i-1, j) learner advances, (i, j-1) expert
      // advances; chosen by mean cost so paths of different length compete fairly.
      // (Inlined: this runs M times per camera frame.)
      const lj = loc[j];
      let bestD = Infinity;
      let bestL = 0;
      let bestS = t;
      let bestMean = Infinity;
      let d = D[j - 1];
      if (d < Infinity) {
        const mean = (d + lj) / (L[j - 1] + 1);
        if (mean < bestMean) {
          bestMean = mean;
          bestD = d;
          bestL = L[j - 1];
          bestS = S[j - 1];
        }
      }
      d = D[j];
      if (d < Infinity) {
        const mean = (d + lj) / (L[j] + 1);
        if (mean < bestMean) {
          bestMean = mean;
          bestD = d;
          bestL = L[j];
          bestS = S[j];
        }
      }
      d = nD[j - 1];
      if (d < Infinity) {
        const mean = (d + lj) / (nL[j - 1] + 1);
        if (mean < bestMean) {
          bestD = d;
          bestL = nL[j - 1];
          bestS = nS[j - 1];
        }
      }
      nD[j] = bestD + loc[j];
      nL[j] = bestL + 1;
      nS[j] = bestS;
    }
    this.D = nD;
    this.L = nL;
    this.S = nS;
    this.nD = D;
    this.nL = L;
    this.nS = S;
    this.frames++;
    return this.state();
  }

  /** Normalised cost of the prefix ending at reference frame j. */
  meanCost(j: number): number {
    const l = this.L[j];
    return l > 0 ? this.D[j] / l : Infinity;
  }

  /**
   * How well "the learner is at reference frame j right now" explains what we've seen: the
   * shrunk mean cost of the best path to j, plus the current local mismatch at j. The mean of
   * a long path barely moves when a few bad cells are appended, so without the local term the
   * estimate would run ahead of the learner.
   */
  private shrunkCost(j: number): number {
    const l = this.L[j];
    if (!(l > 0)) return Infinity;
    return (this.D[j] + this.prior.cost * this.prior.weight) / (l + this.prior.weight) + this.localWeight * this.local[j];
  }

  private state(): StreamState {
    const m = this.ref.length;
    let best = Infinity;
    for (let j = 0; j < m; j++) {
      const c = this.shrunkCost(j);
      if (c < best) best = c;
    }
    let idx = 0;
    for (let j = m - 1; j >= 0; j--) {
      if (this.shrunkCost(j) <= best + this.slack) {
        idx = j;
        break;
      }
    }
    if (idx < this.lastIndex - this.maxBack) idx = this.lastIndex - this.maxBack;
    this.lastIndex = idx;
    return {
      index: idx,
      progress: m > 1 ? idx / (m - 1) : 1,
      costAtIndex: this.meanCost(idx),
      fullCost: this.meanCost(m - 1),
      local: this.local[idx],
      fullSpan: Number.isFinite(this.D[m - 1]) ? this.now - this.S[m - 1] : 0,
    };
  }
}
