/**
 * One Euro filter (Casiez et al. 2012): low lag when moving fast, strong smoothing when
 * nearly still. Used on every landmark coordinate of the live webcam stream.
 */
export class OneEuro {
  private x: Float64Array | null = null;
  private dx: Float64Array;
  private tPrev = 0;

  constructor(
    private readonly dim: number,
    private readonly minCutoff = 1.2,
    private readonly beta = 0.02,
    private readonly dCutoff = 1,
  ) {
    this.dx = new Float64Array(dim);
  }

  reset(): void {
    this.x = null;
    this.dx.fill(0);
  }

  private static alpha(cutoff: number, dt: number): number {
    const tau = 1 / (2 * Math.PI * cutoff);
    return 1 / (1 + tau / dt);
  }

  /** Filters `v` (length dim) in place; `t` in seconds. */
  filter(v: number[] | Float64Array, t: number): void {
    if (!this.x) {
      this.x = Float64Array.from(v);
      this.tPrev = t;
      return;
    }
    const dt = Math.max(1e-3, t - this.tPrev);
    this.tPrev = t;
    const ad = OneEuro.alpha(this.dCutoff, dt);
    for (let i = 0; i < this.dim; i++) {
      const d = (v[i] - this.x[i]) / dt;
      this.dx[i] += ad * (d - this.dx[i]);
      const cutoff = this.minCutoff + this.beta * Math.abs(this.dx[i]);
      const a = OneEuro.alpha(cutoff, dt);
      this.x[i] += a * (v[i] - this.x[i]);
      v[i] = this.x[i];
    }
  }
}
