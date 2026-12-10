/**
 * Live tracking clean-up between MediaPipe and the coach:
 *
 *   raw hands → confidence gate → side stabiliser → teleport gate → 1€ filter → status
 *
 *  - Confidence gate: detections below `minScore` are treated as not seen. With hysteresis: a
 *    detection on top of a hand tracked a moment ago only needs `keepScore` (in dim light
 *    MediaPipe's confidence hovers around the threshold and the hand would flicker).
 *  - Teleport gate: a wrist that jumps further than `maxJumpPalms` palm widths per frame is
 *    almost always a misdetection (the other hand, a face, the rope). The allowance grows with
 *    the frames elapsed since the last sighting (a fast hand that blurred out for a frame has
 *    moved further), and a jump is accepted when the next detection continues from it.
 *  - Status per side for the UI: `tracked` → `held` (the coach is bridging a short dropout
 *    with the last pose) → `lost` (shown as a fading outline, not scored) → `absent`.
 */
import { HandSideStabilizer, type RawHand } from './handAssign';
import { OneEuro } from './oneEuro';
import { palmSize, toIsotropic } from './features';
import type { HandObs, Side } from './types';

export type TrackStatus = 'tracked' | 'held' | 'lost' | 'absent';

export interface TrackOptions {
  minScore: number;
  /** lower bar for a detection where a hand was tracked within `holdSec` (hysteresis) */
  keepScore: number;
  maxJumpPalms: number;
  /** a jump is only checked when the previous sighting is this recent (s) */
  jumpWindowSec: number;
  holdSec: number;
  lostSec: number;
  minCutoff: number;
  beta: number;
  /** measured landmark jitter (palm widths) below which the 1€ settings above apply as they are */
  jitterLo: number;
  /** jitter at which the noisy-camera settings apply in full */
  jitterHi: number;
  noisyMinCutoff: number;
  noisyBeta: number;
}

export const DEFAULT_TRACK: TrackOptions = {
  minScore: 0.5,
  keepScore: 0.35,
  maxJumpPalms: 3,
  jumpWindowSec: 0.15,
  holdSec: 0.4,
  lostSec: 2.5,
  minCutoff: 1,
  beta: 40,
  jitterLo: 0.15,
  jitterHi: 0.25,
  noisyMinCutoff: 0.35,
  noisyBeta: 12,
};

export interface TrackResult {
  hands: HandObs[];
  status: Record<Side, TrackStatus>;
  /** last accepted observation per side (for drawing "lost" outlines) */
  last: Partial<Record<Side, { hand: HandObs; t: number }>>;
  /** number of detections rejected this frame (low confidence or teleport) */
  rejected: number;
}

const iso = new Float64Array(63);

function wristAndPalm(lm: ArrayLike<number>, aspect: number): [number, number, number] {
  toIsotropic(lm, aspect, 'facing', iso);
  return [iso[0], iso[1], palmSize(iso)];
}

/**
 * Landmark jitter of the live stream, in palm widths: the median over landmarks of the second
 * difference |x(t) − 2x(t−1) + x(t−2)| (white noise σ gives √6·σ; smooth movement adds little at
 * 30 fps). A slow running median of those per-frame values, so a few fast moves do not count.
 */
export class JitterMeter {
  private prev: Float64Array | null = null;
  private prev2: Float64Array | null = null;
  private samples: number[] = [];
  private pos = 0;
  /** current estimate (palm widths), NaN until enough frames */
  value = NaN;

  constructor(private readonly window = 90) {}

  reset(): void {
    this.prev = this.prev2 = null;
  }

  push(lm: ArrayLike<number>, palm: number): void {
    const cur = Float64Array.from(lm as ArrayLike<number>);
    if (this.prev && this.prev2 && palm > 0) {
      const d: number[] = [];
      for (let i = 0; i < 21; i++) {
        const ax = cur[i * 3] - 2 * this.prev[i * 3] + this.prev2[i * 3];
        const ay = cur[i * 3 + 1] - 2 * this.prev[i * 3 + 1] + this.prev2[i * 3 + 1];
        d.push(Math.hypot(ax, ay) / palm);
      }
      d.sort((a, b) => a - b);
      const v = d[10];
      if (this.samples.length < this.window) this.samples.push(v);
      else this.samples[this.pos++ % this.window] = v;
      if (this.samples.length >= 15) {
        const s = [...this.samples].sort((a, b) => a - b);
        this.value = s[s.length >> 1];
      }
    }
    this.prev2 = this.prev;
    this.prev = cur;
  }
}

export class HandTracking {
  readonly opts: TrackOptions;
  private stab = new HandSideStabilizer();
  private filters: Record<Side, OneEuro>;
  private meters: Record<Side, JitterMeter> = { Left: new JitterMeter(), Right: new JitterMeter() };
  private last: Partial<Record<Side, { hand: HandObs; t: number }>> = {};
  private pending: Partial<Record<Side, { x: number; y: number; t: number }>> = {};
  /** typical time between frames (s), learned from the stream */
  private frameDt = 1 / 30;
  private lastT = NaN;

  constructor(opts: Partial<TrackOptions> = {}) {
    this.opts = { ...DEFAULT_TRACK, ...opts };
    this.filters = { Left: new OneEuro(63, this.opts.minCutoff, this.opts.beta), Right: new OneEuro(63, this.opts.minCutoff, this.opts.beta) };
  }

  /**
   * Smooths harder on a noisy camera (dim light, a poor webcam): the 1€ settings move from
   * (minCutoff, beta) at jitterLo to (noisyMinCutoff, noisyBeta) at jitterHi and a little beyond.
   */
  private adapt(side: Side): void {
    const o = this.opts;
    const j = this.jitter;
    const k = Number.isFinite(j) && o.jitterHi > o.jitterLo ? Math.max(0, Math.min(1.5, (j - o.jitterLo) / (o.jitterHi - o.jitterLo))) : 0;
    this.filters[side].setParams(Math.max(0.2, o.minCutoff + (o.noisyMinCutoff - o.minCutoff) * k), Math.max(5, o.beta + (o.noisyBeta - o.beta) * k));
  }

  /** landmark jitter of the stream (palm widths, see JitterMeter), NaN until measured */
  get jitter(): number {
    const v = [this.meters.Left.value, this.meters.Right.value].filter((x) => Number.isFinite(x));
    return v.length ? v.reduce((a, b) => a + b, 0) / v.length : NaN;
  }

  reset(): void {
    this.meters.Left.reset();
    this.meters.Right.reset();
    this.stab.reset();
    this.filters.Left.reset();
    this.filters.Right.reset();
    this.last = {};
    this.pending = {};
    this.frameDt = 1 / 30;
    this.lastT = NaN;
  }

  /** Is this detection where a hand was tracked within `holdSec` (within 1.5 palm widths)? */
  private nearTracked(lm: ArrayLike<number>, t: number, aspect: number): boolean {
    const [x, y, s] = wristAndPalm(lm, aspect);
    for (const side of ['Left', 'Right'] as const) {
      const l = this.last[side];
      if (!l || t - l.t > this.opts.holdSec) continue;
      const [px, py, ps] = wristAndPalm(l.hand.lm, aspect);
      if (Math.hypot(x - px, y - py) / ((s + ps) / 2) <= 1.5) return true;
    }
    return false;
  }

  /** `filter: false` skips the 1€ filter (input already smooth, e.g. synthetic). */
  process(raw: readonly RawHand[], t: number, aspect: number, filter = true): TrackResult {
    let rejected = 0;
    const dtIn = t - this.lastT;
    if (dtIn > 0 && dtIn < 0.5) this.frameDt += 0.1 * (dtIn - this.frameDt);
    this.lastT = t;
    const confident = raw.filter((r) => {
      const ok = r.score >= this.opts.minScore || (r.score >= this.opts.keepScore && this.nearTracked(r.lm, t, aspect));
      if (!ok) rejected++;
      return ok;
    });
    const assigned = this.stab.assign(confident);
    const hands: HandObs[] = [];
    for (const hd of assigned) {
      const prev = this.last[hd.side];
      if (prev && t - prev.t <= this.opts.jumpWindowSec) {
        const [px, py, ps] = wristAndPalm(prev.hand.lm, aspect);
        const [x, y, s] = wristAndPalm(hd.lm, aspect);
        const jump = Math.hypot(x - px, y - py) / ((ps + s) / 2);
        // frames since the last sighting (a missed frame or two during fast motion)
        const frames = Math.max(1, Math.min(3, (t - prev.t) / this.frameDt));
        if (jump > this.opts.maxJumpPalms * frames) {
          const pend = this.pending[hd.side];
          // confirmed when this detection continues from the jumped-to place at a plausible speed
          const confirmed = pend && t - pend.t <= this.opts.jumpWindowSec && Math.hypot(x - pend.x, y - pend.y) / s <= this.opts.maxJumpPalms;
          if (!confirmed) {
            this.pending[hd.side] = { x, y, t };
            rejected++;
            continue;
          }
          this.filters[hd.side].reset(); // a real jump: do not smear the filter across it
        }
      }
      delete this.pending[hd.side];
      toIsotropic(hd.lm, aspect, 'facing', iso);
      this.meters[hd.side].push(iso, palmSize(iso));
      this.adapt(hd.side);
      const lm = hd.lm.slice();
      if (filter) this.filters[hd.side].filter(lm, t);
      const obs = { side: hd.side, score: hd.score, lm };
      hands.push(obs);
      this.last[hd.side] = { hand: obs, t };
    }
    const status = { Left: 'absent', Right: 'absent' } as Record<Side, TrackStatus>;
    for (const s of ['Left', 'Right'] as const) {
      if (hands.some((x) => x.side === s)) {
        status[s] = 'tracked';
        continue;
      }
      const l = this.last[s];
      const gap = l ? t - l.t : Infinity;
      status[s] = !l ? 'absent' : gap <= this.opts.holdSec ? 'held' : gap <= this.opts.lostSec ? 'lost' : 'absent';
      // keep the filter across a short dropout (dim light: MediaPipe misses every other frame);
      // a hand that is really gone starts afresh
      if (status[s] !== 'held') this.filters[s].reset();
      if (status[s] === 'absent') delete this.last[s];
    }
    return { hands, status, last: { ...this.last }, rejected };
  }
}
