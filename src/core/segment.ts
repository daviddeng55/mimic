/**
 * Splits a landmark sequence into steps at motion pauses.
 *
 * energy(t) = mean landmark speed in palm-lengths per second, measured over a ±h window
 * (a central difference over ~0.13 s suppresses per-frame jitter far better than a
 * frame-to-frame difference) and then smoothed. Frames whose energy is under an adaptive
 * threshold are "still"; still runs that last at least `minPause` separate steps.
 */
import { handsBySide, palmSize, toIsotropic } from './features';
import type { ExpertView, HandFrame } from './types';

export interface SegmentOptions {
  fps: number;
  aspect: number;
  view?: ExpertView;
  /** 0..1, where the threshold sits between the quiet (p10) and busy (p90) energy levels. */
  sensitivity?: number;
  /** seconds of stillness needed to count as a pause */
  minPause?: number;
  /** moving runs shorter than this (s) are treated as jitter */
  minMove?: number;
  /** seconds of context added on each side of a step */
  pad?: number;
  /** frames where a new shot begins (scene cuts); steps are split there */
  cuts?: readonly number[];
}

export interface Segment {
  start: number;
  end: number; // exclusive
}

export interface Segmentation {
  energy: Float32Array;
  /** pause threshold (auto mode only; NaN otherwise) */
  threshold: number;
  steps: Segment[];
  /** scene cuts the steps were split at (frame where the new shot begins) */
  cuts?: number[];
}

function quantile(sorted: Float32Array, q: number): number {
  if (!sorted.length) return 0;
  const i = Math.min(sorted.length - 1, Math.max(0, Math.round(q * (sorted.length - 1))));
  return sorted[i];
}

/** Per-frame motion energy (palm lengths / second). */
export function motionEnergy(frames: readonly HandFrame[], opts: Pick<SegmentOptions, 'fps' | 'aspect' | 'view'>): Float32Array {
  const n = frames.length;
  const e = new Float32Array(n);
  const h = Math.max(1, Math.round(opts.fps * 0.067)); // ±1 frame at 15 fps, ±2 at 30 fps
  const pa = new Float64Array(63);
  const pb = new Float64Array(63);
  for (let t = 0; t < n; t++) {
    const i0 = Math.max(0, t - h);
    const i1 = Math.min(n - 1, t + h);
    if (i1 === i0) continue;
    const A = handsBySide(frames[i0].hands);
    const B = handsBySide(frames[i1].hands);
    let best = 0;
    for (const side of ['Left', 'Right'] as const) {
      const a = A[side];
      const b = B[side];
      if (!a || !b) continue;
      toIsotropic(a.lm, opts.aspect, opts.view, pa);
      toIsotropic(b.lm, opts.aspect, opts.view, pb);
      const s = (palmSize(pa) + palmSize(pb)) / 2;
      let sum = 0;
      for (let k = 0; k < 21; k++) {
        const dx = pb[k * 3] - pa[k * 3];
        const dy = pb[k * 3 + 1] - pa[k * 3 + 1];
        sum += Math.sqrt(dx * dx + dy * dy); // z is too noisy for motion detection
      }
      const speed = sum / 21 / s / ((frames[i1].t - frames[i0].t) || (i1 - i0) / opts.fps);
      if (speed > best) best = speed;
    }
    e[t] = best;
  }
  return smoothSeries(e, Math.max(1, Math.round(opts.fps * 0.1)));
}

/** Centred moving average with radius r. */
export function smoothSeries(x: Float32Array, r: number): Float32Array {
  const n = x.length;
  const out = new Float32Array(n);
  let acc = 0;
  let lo = 0;
  let hi = -1;
  for (let i = 0; i < n; i++) {
    const a = Math.max(0, i - r);
    const b = Math.min(n - 1, i + r);
    while (hi < b) acc += x[++hi];
    while (lo < a) acc -= x[lo++];
    out[i] = acc / (b - a + 1);
  }
  return out;
}

function runs(mask: Uint8Array): { v: number; start: number; end: number }[] {
  const out: { v: number; start: number; end: number }[] = [];
  let s = 0;
  for (let i = 1; i <= mask.length; i++) {
    if (i === mask.length || mask[i] !== mask[s]) {
      out.push({ v: mask[s], start: s, end: i });
      s = i;
    }
  }
  return out;
}

export function segmentByPauses(frames: readonly HandFrame[], opts: SegmentOptions): Segmentation {
  const fps = opts.fps;
  const energy = motionEnergy(frames, opts);
  const n = energy.length;
  if (!n) return { energy, threshold: 0, steps: [] };
  const sorted = Float32Array.from(energy).sort();
  const lo = quantile(sorted, 0.1);
  const hi = quantile(sorted, 0.9);
  const sens = opts.sensitivity ?? 0.3;
  const threshold = lo + sens * (hi - lo);
  const minPause = Math.max(1, Math.round((opts.minPause ?? 0.4) * fps));
  const minMove = Math.max(1, Math.round((opts.minMove ?? 0.3) * fps));
  const pad = Math.round((opts.pad ?? 0.15) * fps);

  const moving = new Uint8Array(n);
  for (let i = 0; i < n; i++) moving[i] = energy[i] > threshold ? 1 : 0;
  // 1. short still gaps inside motion are not pauses
  for (const r of runs(moving)) if (r.v === 0 && r.end - r.start < minPause && r.start > 0 && r.end < n) moving.fill(1, r.start, r.end);
  // 2. short bursts of motion are jitter
  for (const r of runs(moving)) if (r.v === 1 && r.end - r.start < minMove) moving.fill(0, r.start, r.end);

  const motion = runs(moving).filter((r) => r.v === 1);
  const steps: Segment[] = motion.map((r, i) => {
    const prevEnd = i > 0 ? motion[i - 1].end : 0;
    const nextStart = i < motion.length - 1 ? motion[i + 1].start : n;
    return {
      start: Math.max(r.start - pad, Math.ceil((prevEnd + r.start) / 2), 0),
      end: Math.min(r.end + pad, Math.floor((r.end + nextStart) / 2), n),
    };
  });
  const cuts = usableCuts(frames, opts.cuts ?? [], fps);
  return { energy, threshold, steps: splitAtCuts(steps, cuts, Math.max(2, Math.round(0.4 * fps))), cuts };
}

// ---------------------------------------------------------------- real tutorials: count, marks, cuts

export interface SplitOptions extends Pick<SegmentOptions, 'fps' | 'aspect' | 'view'> {
  /** frames where a new shot begins (scene cuts); steps never span one */
  cuts?: readonly number[];
  /** shortest step (s) */
  minStepSec?: number;
}

/** First and last frame (exclusive) with a hand in view. */
export function activeSpan(frames: readonly HandFrame[]): [number, number] {
  let a = 0;
  while (a < frames.length && !frames[a].hands.length) a++;
  let b = frames.length;
  while (b > a && !frames[b - 1].hands.length) b--;
  return [a, b];
}

/**
 * Cuts that can be step boundaries: inside the span with hands, and not so close to its ends that
 * they would leave a sliver (a fade-in just after the hands appear moves the start instead).
 */
function usableCuts(frames: readonly HandFrame[], cuts: readonly number[], fps: number): number[] {
  const [a, b] = activeSpan(frames);
  const edge = Math.round(1.0 * fps);
  return [...new Set(cuts)].filter((c) => c > a + edge && c < b - edge).sort((x, y) => x - y);
}

function splitAtCuts(steps: Segment[], cuts: readonly number[], minLen: number): Segment[] {
  if (!cuts.length) return steps;
  const out: Segment[] = [];
  for (const s of steps) {
    let start = s.start;
    for (const c of cuts) {
      if (c <= start || c >= s.end) continue;
      if (c - start >= minLen) out.push({ start, end: c });
      start = c;
    }
    if (s.end - start >= minLen) out.push({ start, end: s.end });
  }
  return out;
}

/** Span after dropping frames before / after a cut that falls right at its edges. */
function trimmedSpan(frames: readonly HandFrame[], cuts: readonly number[], fps: number): [number, number] {
  let [a, b] = activeSpan(frames);
  const edge = Math.round(1.0 * fps);
  for (const c of cuts) {
    if (c > a && c <= a + edge) a = c;
    if (c < b && c >= b - edge) b = c;
  }
  return [a, b];
}

/** Valley quality of every frame: 1 = motion stops completely here, 0 = no dip at all. */
function valleyDepth(e: Float32Array, win: number): Float32Array {
  const n = e.length;
  const d = new Float32Array(n);
  for (let i = 1; i < n - 1; i++) {
    if (!(e[i] <= e[i - 1] && e[i] <= e[i + 1])) continue;
    let left = e[i];
    let right = e[i];
    for (let j = Math.max(0, i - win); j < i; j++) left = Math.max(left, e[j]);
    for (let j = i + 1; j <= Math.min(n - 1, i + win); j++) right = Math.max(right, e[j]);
    const rim = Math.min(left, right);
    d[i] = rim > 1e-9 ? (rim - e[i]) / rim : 0;
  }
  return d;
}

/** Shrinks a step's still ends (the expert waiting) down to a short pad. */
function trimStill(seg: Segment, e: Float32Array, quiet: number, pad: number): Segment {
  const maxTrim = Math.floor((seg.end - seg.start) * 0.25);
  let a = seg.start;
  while (a < seg.end - 1 && a - seg.start < maxTrim && e[a] < quiet) a++;
  let b = seg.end;
  while (b > a + 1 && seg.end - b < maxTrim && e[b - 1] < quiet) b--;
  return { start: Math.max(seg.start, a - pad), end: Math.min(seg.end, b + pad) };
}

function quietLevel(e: Float32Array, a: number, b: number): number {
  const s = Float32Array.from(e.subarray(a, b)).sort();
  return quantile(s, 0.1) + 0.1 * (quantile(s, 0.9) - quantile(s, 0.1));
}

/**
 * Splits the motion into exactly `count` steps (fewer if the video is too short), for tutorials
 * where the expert never pauses cleanly. Boundaries go where motion dips the most: every local
 * minimum of the (smoothed) motion energy is scored by its relative depth, and dynamic
 * programming picks the best set with a minimum spacing and a mild preference for even steps.
 * Scene cuts are always boundaries.
 */
export function segmentByCount(frames: readonly HandFrame[], opts: SplitOptions & { count: number }): Segmentation {
  const fps = opts.fps;
  const energy = motionEnergy(frames, opts);
  const cuts = usableCuts(frames, opts.cuts ?? [], fps);
  const [s0, s1] = trimmedSpan(frames, opts.cuts ?? [], fps);
  const span = s1 - s0;
  if (span < 2) return { energy, threshold: NaN, steps: [], cuts };
  const inner = cuts.filter((c) => c > s0 && c < s1);
  const count = Math.max(1 + inner.length, Math.round(opts.count));
  const ideal = span / count;
  const minLen = Math.max(2, Math.round(Math.min((opts.minStepSec ?? 1.5) * fps, 0.45 * ideal)));
  const smooth = smoothSeries(energy, Math.max(1, Math.round(0.25 * fps)));
  const win = Math.round(Math.min(4 * fps, Math.max(1 * fps, 0.5 * ideal)));
  const depth = valleyDepth(smooth, win);

  // candidate boundaries: real dips plus the cuts (forced)
  const cand: { i: number; score: number; forced: boolean }[] = [];
  for (let i = s0 + minLen; i <= s1 - minLen; i++) if (depth[i] > 0.05 && !inner.some((c) => Math.abs(c - i) < minLen)) cand.push({ i, score: depth[i], forced: false });
  for (const c of inner) cand.push({ i: c, score: 1, forced: true });
  cand.sort((a, b) => a.i - b.i);

  const K = count - 1;
  const boundaries = K > 0 ? chooseBoundaries(cand, K, s0, s1, minLen, ideal) ?? evenBoundaries(smooth, s0, s1, count, inner, minLen) : [];
  const edges = [s0, ...boundaries, s1];
  const quiet = quietLevel(energy, s0, s1);
  const pad = Math.round(0.15 * fps);
  const steps: Segment[] = [];
  for (let k = 0; k + 1 < edges.length; k++) {
    if (edges[k + 1] - edges[k] < 2) continue;
    steps.push(trimStill({ start: edges[k], end: edges[k + 1] }, energy, quiet, pad));
  }
  return { energy, threshold: NaN, steps, cuts };
}

/** DP over candidate boundaries: exactly K of them, all forced ones included, spaced ≥ minLen. */
function chooseBoundaries(cand: { i: number; score: number; forced: boolean }[], K: number, s0: number, s1: number, minLen: number, ideal: number): number[] | null {
  const C = cand.length;
  if (C < K) return null;
  const BETA = 0.15;
  const lenCost = (len: number) => BETA * Math.abs(Math.log(Math.max(1, len) / ideal));
  // forcedBefore[j] = number of forced candidates with index < j
  const forcedBefore = new Int32Array(C + 1);
  for (let j = 0; j < C; j++) forcedBefore[j + 1] = forcedBefore[j] + (cand[j].forced ? 1 : 0);
  const NEG = -Infinity;
  let prev = new Float64Array(C).fill(NEG);
  const back: Int32Array[] = [];
  // first boundary: no forced candidate may be skipped before it
  for (let j = 0; j < C; j++) {
    if (cand[j].i - s0 < minLen || forcedBefore[j] > 0) continue;
    prev[j] = cand[j].score - lenCost(cand[j].i - s0);
  }
  back.push(new Int32Array(C).fill(-1));
  for (let k = 1; k < K; k++) {
    const cur = new Float64Array(C).fill(NEG);
    const bk = new Int32Array(C).fill(-1);
    for (let j = 0; j < C; j++) {
      for (let i = j - 1; i >= 0; i--) {
        if (prev[i] === NEG) continue;
        const len = cand[j].i - cand[i].i;
        // two cuts close together are still both cuts (a short shot)
        if (len < minLen && !(cand[i].forced && cand[j].forced && len >= 2)) continue;
        if (forcedBefore[j] - forcedBefore[i + 1] > 0) continue; // would skip a cut
        const v = prev[i] + cand[j].score - lenCost(len);
        if (v > cur[j]) {
          cur[j] = v;
          bk[j] = i;
        }
      }
    }
    back.push(bk);
    prev = cur;
  }
  let best = -1;
  let bestV = NEG;
  for (let j = 0; j < C; j++) {
    if (prev[j] === NEG || s1 - cand[j].i < minLen) continue;
    if (forcedBefore[C] - forcedBefore[j + 1] > 0) continue; // a cut after the last boundary
    const v = prev[j] - lenCost(s1 - cand[j].i);
    if (v > bestV) {
      bestV = v;
      best = j;
    }
  }
  if (best < 0) return null;
  const out: number[] = [];
  for (let k = K - 1, j = best; k >= 0 && j >= 0; k--) {
    out.push(cand[j].i);
    j = back[k][j];
  }
  return out.reverse();
}

/** Fallback: cuts plus boundaries spread evenly, each nudged to the lowest motion nearby. */
function evenBoundaries(e: Float32Array, s0: number, s1: number, count: number, cuts: number[], minLen: number): number[] {
  const out = [...cuts];
  const free = count - 1 - cuts.length;
  for (let k = 1; k <= free; k++) {
    const target = Math.round(s0 + ((s1 - s0) * k) / (free + 1));
    const r = Math.max(1, Math.floor(minLen / 2));
    let best = target;
    for (let i = Math.max(s0 + 1, target - r); i <= Math.min(s1 - 1, target + r); i++) if (e[i] < e[best]) best = i;
    if (out.every((b) => Math.abs(b - best) >= minLen)) out.push(best);
  }
  return out.sort((a, b) => a - b);
}

/**
 * Steps from boundaries the author marked while watching (frame indices). Each mark snaps to the
 * lowest motion within ±`snapSec`; marks that end up too close together, or too close to the
 * span's ends, are merged away. Scene cuts are added as boundaries.
 */
export function segmentAtMarks(frames: readonly HandFrame[], marks: readonly number[], opts: SplitOptions & { snapSec?: number }): Segmentation {
  const fps = opts.fps;
  const energy = motionEnergy(frames, opts);
  const cuts = usableCuts(frames, opts.cuts ?? [], fps);
  const [s0, s1] = trimmedSpan(frames, opts.cuts ?? [], fps);
  if (s1 - s0 < 2) return { energy, threshold: NaN, steps: [], cuts };
  const smooth = smoothSeries(energy, Math.max(1, Math.round(0.2 * fps)));
  const r = Math.round((opts.snapSec ?? 0.6) * fps);
  const minLen = Math.max(2, Math.round((opts.minStepSec ?? 0.4) * fps));
  const snapped = marks.map((m) => {
    const c = Math.round(m);
    let best = Math.max(s0, Math.min(s1 - 1, c));
    for (let i = Math.max(s0 + 1, c - r); i <= Math.min(s1 - 1, c + r); i++) {
      // the lowest energy wins; ties go to the frame nearest the mark
      if (smooth[i] < smooth[best] - 1e-9 || (Math.abs(smooth[i] - smooth[best]) <= 1e-9 && Math.abs(i - c) < Math.abs(best - c))) best = i;
    }
    return best;
  });
  const all = [...snapped, ...cuts.filter((c) => c > s0 && c < s1)].sort((a, b) => a - b);
  const bounds: number[] = [];
  for (const b of all) {
    if (b - s0 < minLen || s1 - b < minLen) continue;
    const last = bounds[bounds.length - 1];
    if (last !== undefined && b - last < minLen) {
      // keep a cut over a nearby mark
      if (cuts.includes(b)) bounds[bounds.length - 1] = b;
      continue;
    }
    bounds.push(b);
  }
  const edges = [s0, ...bounds, s1];
  const steps: Segment[] = [];
  for (let k = 0; k + 1 < edges.length; k++) if (edges[k + 1] - edges[k] >= 2) steps.push({ start: edges[k], end: edges[k + 1] });
  return { energy, threshold: NaN, steps, cuts };
}

/** Per step: share of frames with both hands, with any hand, and its mean motion (palm lengths / s). */
export interface StepQuality {
  both: number;
  any: number;
  motion: number;
}

export function stepQuality(frames: readonly HandFrame[], seg: Segment, energy?: Float32Array): StepQuality {
  let both = 0;
  let any = 0;
  let m = 0;
  const n = Math.max(1, seg.end - seg.start);
  for (let i = seg.start; i < seg.end; i++) {
    const k = frames[i]?.hands.length ?? 0;
    if (k >= 2) both++;
    if (k >= 1) any++;
    if (energy) m += energy[i] ?? 0;
  }
  return { both: both / n, any: any / n, motion: m / n };
}
