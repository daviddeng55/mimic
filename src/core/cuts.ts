/**
 * Scene-change detection for tutorial videos (hard cuts, dissolves, zooms to a close-up, fades).
 *
 * During extraction every sampled frame is also reduced to a tiny grayscale thumbnail. A cut
 * changes the *background*; hand motion does not. So the statistic is the median per-pixel
 * change between the frames ±k apart (k ≈ 0.27 s), taken over pixels outside both frames'
 * hand boxes. On a real tutorial (48 × 27 thumbnails, 0–255 levels) hand motion keeps it at ≤ 5
 * while a 1-s dissolve to a close-up peaks at 27 and a fade to black at 93.
 */
import type { HandObs } from './types';

export const THUMB_W = 48;
export const THUMB_H = 27;

/** Median absolute difference of the usable pixels (mask = 1 means "hand, ignore"); NaN when fewer than 25 % are usable. */
export function backgroundChange(a: ArrayLike<number>, b: ArrayLike<number>, mask?: ArrayLike<number>): number {
  const hist = new Uint32Array(256);
  let n = 0;
  for (let i = 0; i < a.length; i++) {
    if (mask && mask[i]) continue;
    hist[Math.abs(a[i] - b[i])]++;
    n++;
  }
  if (n < a.length * 0.25) return NaN;
  const half = n / 2;
  let acc = 0;
  for (let v = 0; v < 256; v++) {
    acc += hist[v];
    if (acc >= half) return v;
  }
  return 255;
}

/** Marks the (grown) bounding boxes of the given hands on a w × h grid. */
export function handMask(hands: readonly HandObs[], w = THUMB_W, h = THUMB_H, grow = 0.35, out?: Uint8Array): Uint8Array {
  const m = out ?? new Uint8Array(w * h);
  for (const hd of hands) {
    let x0 = 1;
    let y0 = 1;
    let x1 = 0;
    let y1 = 0;
    for (let j = 0; j < 21; j++) {
      const x = hd.lm[j * 3];
      const y = hd.lm[j * 3 + 1];
      if (x < x0) x0 = x;
      if (x > x1) x1 = x;
      if (y < y0) y0 = y;
      if (y > y1) y1 = y;
    }
    const gx = (x1 - x0) * grow;
    const gy = (y1 - y0) * grow;
    const c0 = Math.max(0, Math.floor((x0 - gx) * w));
    const c1 = Math.min(w - 1, Math.ceil((x1 + gx) * w));
    const r0 = Math.max(0, Math.floor((y0 - gy) * h));
    const r1 = Math.min(h - 1, Math.ceil((y1 + gy) * h));
    for (let r = r0; r <= r1; r++) m.fill(1, r * w + c0, r * w + c1 + 1);
  }
  return m;
}

/** RGBA pixels (from a canvas) → 8-bit luma. */
export function toLuma(rgba: ArrayLike<number>, out?: Uint8Array): Uint8Array {
  const n = rgba.length >> 2;
  const g = out ?? new Uint8Array(n);
  for (let i = 0, j = 0; i < n; i++, j += 4) g[i] = (rgba[j] * 77 + rgba[j + 1] * 150 + rgba[j + 2] * 29) >> 8;
  return g;
}

export interface CutOptions {
  fps: number;
  /** half-window in seconds: frames t−k and t+k are compared */
  halfWindowSec?: number;
  /** median background change (0–255 levels) that counts as a scene change */
  threshold?: number;
}

/**
 * Streams thumbnails in frame order and scores frame t once frame t + k has arrived.
 * `scores()` returns one value per pushed frame (NaN where it could not be measured).
 */
export class CutDetector {
  private thumbs: Uint8Array[] = [];
  private hands: (readonly HandObs[])[] = [];
  private out: number[] = [];
  readonly k: number;
  private mask: Uint8Array;

  constructor(
    readonly opts: CutOptions,
    readonly w = THUMB_W,
    readonly h = THUMB_H,
  ) {
    this.k = Math.max(1, Math.round((opts.halfWindowSec ?? 0.27) * opts.fps));
    this.mask = new Uint8Array(w * h);
  }

  push(thumb: Uint8Array, hands: readonly HandObs[]): void {
    this.thumbs.push(thumb);
    this.hands.push(hands);
    const t = this.thumbs.length - 1 - this.k;
    if (t >= 0) this.out[t] = this.score(t);
    // keep only the window still needed
    const drop = this.thumbs.length - 1 - 2 * this.k - 1;
    if (drop >= 0) this.thumbs[drop] = EMPTY;
  }

  private score(t: number): number {
    const a = Math.max(0, t - this.k);
    const b = Math.min(this.thumbs.length - 1, t + this.k);
    if (a === b || this.thumbs[a] === EMPTY || this.thumbs[b] === EMPTY) return NaN;
    this.mask.fill(0);
    handMask(this.hands[a], this.w, this.h, 0.35, this.mask);
    handMask(this.hands[b], this.w, this.h, 0.35, this.mask);
    return backgroundChange(this.thumbs[a], this.thumbs[b], this.mask);
  }

  /** Per-frame scores; the last k frames are scored against the final frame. */
  scores(): Float32Array {
    const n = this.thumbs.length;
    const s = new Float32Array(n);
    for (let t = 0; t < n; t++) s[t] = t < this.out.length && this.out[t] !== undefined ? this.out[t] : this.tailScore(t);
    return s;
  }

  private tailScore(t: number): number {
    const b = this.thumbs.length - 1;
    const a = Math.max(0, t - this.k);
    if (a >= b || this.thumbs[a] === EMPTY) return NaN;
    this.mask.fill(0);
    handMask(this.hands[a], this.w, this.h, 0.35, this.mask);
    handMask(this.hands[b], this.w, this.h, 0.35, this.mask);
    return backgroundChange(this.thumbs[a], this.thumbs[b], this.mask);
  }
}

const EMPTY = new Uint8Array(0);

/**
 * Frames where a new shot begins: the peak of every run of scores at or above the threshold.
 * Runs less than half a second apart are one transition (a dissolve can dip in the middle).
 */
export function findCuts(scores: ArrayLike<number>, opts: CutOptions): number[] {
  const thr = opts.threshold ?? 12;
  const gap = Math.max(1, Math.round(0.5 * opts.fps));
  const runs: { a: number; b: number }[] = [];
  const n = scores.length;
  for (let i = 0; i < n; ) {
    if (!(scores[i] >= thr)) {
      i++;
      continue;
    }
    let j = i;
    while (j < n && scores[j] >= thr) j++;
    const last = runs[runs.length - 1];
    if (last && i - last.b < gap) last.b = j;
    else runs.push({ a: i, b: j });
    i = j;
  }
  return runs.map(({ a, b }) => {
    let best = a;
    for (let i = a; i < b; i++) if (scores[i] > scores[best]) best = i;
    // a plateau: take its middle
    let k = best;
    while (k + 1 < b && scores[k + 1] === scores[best]) k++;
    return Math.round((best + k) / 2);
  });
}
