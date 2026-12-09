/**
 * Angle steps: filtering the measured bend and grading it against a target.
 */

/** 100 at the target, 75 at the tolerance edge, −25 points per further tolerance width. */
export function angleScore(absErr: number, tol: number): number {
  if (!Number.isFinite(absErr)) return 0;
  return Math.max(0, Math.min(100, 100 - (25 * absErr) / Math.max(0.1, tol)));
}

export interface AngleSample {
  /** bend in degrees, or null when the rod was not found this frame */
  value: number | null;
  /** 0..1 */
  confidence?: number;
}

/**
 * Median-of-5 + EMA on the per-frame bend. A single wild reading (a misdetection) is ignored
 * unless the next readings agree with it; after `lostSec` without a reading the angle is NaN.
 */
export class AngleFilter {
  private buf: number[] = [];
  private ema = NaN;
  private lastT = -Infinity;
  private pending: number[] = [];

  constructor(
    private readonly alpha = 0.45,
    private readonly jump = 20,
    private readonly lostSec = 0.6,
    private readonly minConf = 0.25,
  ) {}

  reset(): void {
    this.buf = [];
    this.ema = NaN;
    this.lastT = -Infinity;
    this.pending = [];
  }

  get value(): number {
    return this.ema;
  }

  push(s: AngleSample | null | undefined, t: number): number {
    const v = s && s.value !== null && (s.confidence ?? 1) >= this.minConf ? s.value : null;
    if (v === null) {
      if (t - this.lastT > this.lostSec) this.reset();
      return this.ema;
    }
    if (Number.isFinite(this.ema) && Math.abs(v - this.ema) > this.jump) {
      this.pending.push(v);
      // three consecutive readings that agree with each other are a real change
      const p = this.pending;
      if (p.length < 3 || Math.max(...p.slice(-3)) - Math.min(...p.slice(-3)) > this.jump / 2) return this.ema;
      this.buf = p.slice(-3);
      this.ema = this.buf[1];
      this.pending = [];
      this.lastT = t;
      return this.ema;
    }
    this.pending = [];
    this.lastT = t;
    this.buf.push(v);
    if (this.buf.length > 5) this.buf.shift();
    const med = [...this.buf].sort((a, b) => a - b)[this.buf.length >> 1];
    this.ema = Number.isFinite(this.ema) ? this.ema + this.alpha * (med - this.ema) : med;
    return this.ema;
  }
}

/** The tip for an off-target bend, or null when within tolerance. */
export function angleTip(value: number, target: number, tol: number): { key: string; text: string } | null {
  const err = value - target;
  if (Math.abs(err) <= tol) return null;
  const n = Math.max(1, Math.round(Math.abs(err)));
  if (target <= tol) return { key: 'straighten', text: `Straighten the rod: it reads ${Math.round(value)} degrees.` };
  if (err < 0) return { key: 'more', text: `Bend about ${n} degrees more.` };
  return { key: 'less', text: `Too far. Ease back about ${n} degrees.` };
}
