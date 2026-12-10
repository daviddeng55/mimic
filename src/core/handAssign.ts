/**
 * MediaPipe's handedness label occasionally flips for a frame, or both hands get the same
 * label when they overlap (common while tying a knot). This keeps sides stable using
 * wrist continuity with the previous frame.
 */
import type { HandObs, Side } from './types';

export interface RawHand {
  side: Side;
  score: number;
  lm: number[];
}

const other = (s: Side): Side => (s === 'Left' ? 'Right' : 'Left');

function wristDist(a: number[], b: number[]): number {
  return Math.hypot(a[0] - b[0], a[1] - b[1]);
}

export class HandSideStabilizer {
  private prev: Partial<Record<Side, number[]>> = {};
  private prevAge: Record<Side, number> = { Left: 0, Right: 0 };
  /** consecutive frames in which continuity overrode two distinct labels */
  private overrides = 0;

  /**
   * @param maxOverride how many frames in a row continuity may overrule two distinct labels.
   *   MediaPipe's handedness flips for a frame or three while the hands cross; continuity
   *   bridges that. A disagreement that lasts longer means continuity itself went wrong (a flip
   *   was accepted while the wrists were close, and the hands then moved apart): without this
   *   limit the swap would last until the end of the rep.
   */
  constructor(private readonly maxOverride = 5) {}

  reset(): void {
    this.prev = {};
    this.prevAge = { Left: 0, Right: 0 };
    this.overrides = 0;
  }

  assign(raw: readonly RawHand[]): HandObs[] {
    const hands = [...raw].sort((a, b) => b.score - a.score).slice(0, 2);
    let out: HandObs[];
    const pL = this.prev.Left;
    const pR = this.prev.Right;
    if (hands.length === 2) {
      const [a, b] = hands;
      if (a.side !== b.side) {
        out = hands.map((h) => ({ ...h }));
        // labels disagree with continuity in a clear-cut way → trust continuity, for a short while
        let overrode = false;
        if (pL && pR) {
          const ha = a.side === 'Left' ? a : b;
          const hb = a.side === 'Left' ? b : a;
          const keep = wristDist(ha.lm, pL) + wristDist(hb.lm, pR);
          const swap = wristDist(ha.lm, pR) + wristDist(hb.lm, pL);
          if (swap < keep * 0.5 && this.overrides < this.maxOverride) {
            out = [{ ...ha, side: 'Right' }, { ...hb, side: 'Left' }];
            overrode = true;
          }
        }
        this.overrides = overrode ? this.overrides + 1 : 0;
      } else if (pL && pR) {
        const keep = wristDist(a.lm, this.prev[a.side]!) + wristDist(b.lm, this.prev[other(a.side)]!);
        const swap = wristDist(a.lm, this.prev[other(a.side)]!) + wristDist(b.lm, this.prev[a.side]!);
        out = keep <= swap ? [{ ...a }, { ...b, side: other(a.side) }] : [{ ...a, side: other(a.side) }, { ...b, side: a.side }];
      } else {
        // no history: trust the more confident label
        out = [{ ...a }, { ...b, side: other(a.side) }];
      }
    } else if (hands.length === 1) {
      const h = hands[0];
      let side = h.side;
      const pSame = this.prev[side];
      const pOther = this.prev[other(side)];
      if (pSame && pOther) {
        if (wristDist(h.lm, pOther) < 0.5 * wristDist(h.lm, pSame)) side = other(side);
      } else if (!pSame && pOther && this.prevAge[other(side)] < 5) {
        // the only hand we tracked a moment ago is probably this one
        if (wristDist(h.lm, pOther) < 0.08) side = other(side);
      }
      out = [{ ...h, side }];
    } else out = [];

    for (const s of ['Left', 'Right'] as const) {
      const h = out.find((o) => o.side === s);
      if (h) {
        this.prev[s] = h.lm.slice(0, 3);
        this.prevAge[s] = 0;
      } else if (this.prev[s] && ++this.prevAge[s] > 15) {
        delete this.prev[s];
      }
    }
    return out;
  }
}

/**
 * MediaPipe documents handedness as the subject's own hand for un-mirrored input, but
 * builds and models have disagreed about this. For tips ("raise your LEFT hand") we infer
 * the convention from geometry: a learner facing the camera has their right hand on the
 * image's left (smaller raw x) most of the time.
 */
export class SideConvention {
  private agree = 0;
  private disagree = 0;

  observe(hands: readonly HandObs[]): void {
    const r = hands.find((h) => h.side === 'Right');
    const l = hands.find((h) => h.side === 'Left');
    if (!r || !l) return;
    const dx = r.lm[0] - l.lm[0];
    if (Math.abs(dx) < 0.05) return; // hands overlapping: no evidence
    if (dx < 0) this.agree++;
    else this.disagree++;
  }

  /** Seeds the convention from a calibration (still overridable by strong evidence). */
  preset(swapped: boolean): void {
    this.agree = swapped ? 0 : 30;
    this.disagree = swapped ? 30 : 0;
  }

  reset(): void {
    this.agree = 0;
    this.disagree = 0;
  }

  /** true when labels look mirrored (needs enough evidence first). */
  get swapped(): boolean {
    return this.disagree > this.agree * 2 && this.disagree >= 15;
  }

  word(s: Side): string {
    const actual = this.swapped ? other(s) : s;
    return actual === 'Left' ? 'left' : 'right';
  }
}
