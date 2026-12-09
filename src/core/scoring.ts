/**
 * Mapping from DTW cost (mean pose distance along the alignment) to a match percentage.
 *
 *   score(c) = 100 / (1 + (c / c50)^k)
 *
 * c50 is the cost that maps to 50 %. It is calibrated on the synthetic fixture so that a
 * correct-but-human performance (timing ±35 %, pose error, jitter, different body size and
 * position) lands in the 80s–90s and a different motion lands below 45 %. A skill pack can
 * override it (`pack.scoring.c50`).
 */
export const DEFAULT_C50 = 0.3;
const K = 2.5;

export function costToScore(cost: number, c50 = DEFAULT_C50): number {
  if (!Number.isFinite(cost)) return 0;
  if (cost <= 0) return 100;
  return 100 / (1 + Math.pow(cost / c50, K));
}

/** Duration-weighted mean; steps with zero weight count as 1. */
export function weightedTotal(scores: readonly number[], weights: readonly number[]): number {
  let s = 0;
  let w = 0;
  scores.forEach((x, i) => {
    const wi = weights[i] > 0 ? weights[i] : 1;
    s += x * wi;
    w += wi;
  });
  return w ? s / w : 0;
}
