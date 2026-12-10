/**
 * Rolling latency statistics for the live coach (frame-to-feedback, detection, …).
 * A fixed-size ring buffer: adding a sample is O(1) and allocation-free; stats() sorts a copy.
 */
export interface LatencyStats {
  n: number;
  mean: number;
  p50: number;
  p95: number;
  max: number;
  /** most recent sample */
  last: number;
}

const EMPTY: LatencyStats = { n: 0, mean: NaN, p50: NaN, p95: NaN, max: NaN, last: NaN };

export class LatencyMeter {
  private buf: Float64Array;
  private n = 0;
  private pos = 0;

  constructor(readonly capacity = 300) {
    this.buf = new Float64Array(Math.max(1, capacity));
  }

  /** Records one sample (ms). Non-finite or negative values are ignored. */
  add(ms: number): void {
    if (!Number.isFinite(ms) || ms < 0) return;
    this.buf[this.pos] = ms;
    this.pos = (this.pos + 1) % this.buf.length;
    if (this.n < this.buf.length) this.n++;
  }

  reset(): void {
    this.n = 0;
    this.pos = 0;
  }

  get count(): number {
    return this.n;
  }

  stats(): LatencyStats {
    if (!this.n) return { ...EMPTY };
    const a = Array.from(this.n === this.buf.length ? this.buf : this.buf.subarray(0, this.n)).sort((x, y) => x - y);
    const q = (p: number) => a[Math.min(a.length - 1, Math.max(0, Math.ceil(p * a.length) - 1))];
    let sum = 0;
    for (const v of a) sum += v;
    const last = this.buf[(this.pos - 1 + this.buf.length) % this.buf.length];
    return { n: a.length, mean: sum / a.length, p50: q(0.5), p95: q(0.95), max: a[a.length - 1], last };
  }
}
