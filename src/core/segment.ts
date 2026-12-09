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
}

export interface Segment {
  start: number;
  end: number; // exclusive
}

export interface Segmentation {
  energy: Float32Array;
  threshold: number;
  steps: Segment[];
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
  return { energy, threshold, steps };
}
