/**
 * Live tracking clean-up between MediaPipe and the coach:
 *
 *   raw hands → confidence gate → side stabiliser → teleport gate → 1€ filter → status
 *
 *  - Confidence gate: detections below `minScore` are treated as not seen.
 *  - Teleport gate: a wrist that jumps further than `maxJumpPalms` palm widths between two
 *    consecutive frames is almost always a misdetection (the other hand, a face, the rope).
 *    The jump is accepted only if the next frame confirms it.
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
  maxJumpPalms: number;
  /** a jump is only checked when the previous sighting is this recent (s) */
  jumpWindowSec: number;
  holdSec: number;
  lostSec: number;
  minCutoff: number;
  beta: number;
}

export const DEFAULT_TRACK: TrackOptions = {
  minScore: 0.5,
  maxJumpPalms: 3,
  jumpWindowSec: 0.15,
  holdSec: 0.4,
  lostSec: 2.5,
  minCutoff: 1,
  beta: 40,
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

export class HandTracking {
  readonly opts: TrackOptions;
  private stab = new HandSideStabilizer();
  private filters: Record<Side, OneEuro>;
  private last: Partial<Record<Side, { hand: HandObs; t: number }>> = {};
  private pending: Partial<Record<Side, { x: number; y: number; t: number }>> = {};

  constructor(opts: Partial<TrackOptions> = {}) {
    this.opts = { ...DEFAULT_TRACK, ...opts };
    this.filters = { Left: new OneEuro(63, this.opts.minCutoff, this.opts.beta), Right: new OneEuro(63, this.opts.minCutoff, this.opts.beta) };
  }

  reset(): void {
    this.stab.reset();
    this.filters.Left.reset();
    this.filters.Right.reset();
    this.last = {};
    this.pending = {};
  }

  /** `filter: false` skips the 1€ filter (input already smooth, e.g. synthetic). */
  process(raw: readonly RawHand[], t: number, aspect: number, filter = true): TrackResult {
    let rejected = 0;
    const confident = raw.filter((r) => {
      const ok = r.score >= this.opts.minScore;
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
        if (jump > this.opts.maxJumpPalms) {
          const pend = this.pending[hd.side];
          const confirmed = pend && t - pend.t <= this.opts.jumpWindowSec && Math.hypot(x - pend.x, y - pend.y) / s < 1;
          if (!confirmed) {
            this.pending[hd.side] = { x, y, t };
            rejected++;
            continue;
          }
          this.filters[hd.side].reset(); // a real jump: do not smear the filter across it
        }
      }
      delete this.pending[hd.side];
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
      this.filters[s].reset();
      const l = this.last[s];
      if (!l) continue;
      const gap = t - l.t;
      status[s] = gap <= this.opts.holdSec ? 'held' : gap <= this.opts.lostSec ? 'lost' : 'absent';
      if (status[s] === 'absent') delete this.last[s];
    }
    return { hands, status, last: { ...this.last }, rejected };
  }
}
