/** Improvement statistics over a learner's reps. */
import type { Rep } from './types';

export interface RepStats {
  count: number;
  completed: number;
  best: number;
  last: number;
  /** mean of the last min(3, n) reps minus mean of the first min(3, n) reps */
  delta: number;
  /** least-squares slope of total vs rep index (points per rep) */
  slope: number;
  intercept: number;
  /** mean score per step index across reps that reached it */
  stepMeans: number[];
}

export function linearFit(ys: readonly number[]): { slope: number; intercept: number } {
  const n = ys.length;
  if (n < 2) return { slope: 0, intercept: n ? ys[0] : 0 };
  const mx = (n - 1) / 2;
  const my = ys.reduce((a, b) => a + b, 0) / n;
  let num = 0;
  let den = 0;
  ys.forEach((y, x) => {
    num += (x - mx) * (y - my);
    den += (x - mx) ** 2;
  });
  const slope = num / den;
  return { slope, intercept: my - slope * mx };
}

const mean = (xs: readonly number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0);

export function repStats(reps: readonly Rep[], stepCount?: number): RepStats {
  const totals = reps.map((r) => r.total);
  const k = Math.min(3, Math.floor(totals.length / 2));
  const fit = linearFit(totals);
  const steps = stepCount ?? Math.max(0, ...reps.flatMap((r) => r.steps.map((s) => s.index + 1)));
  const stepMeans = Array.from({ length: steps }, (_, i) => mean(reps.flatMap((r) => r.steps.filter((s) => s.index === i).map((s) => s.score))));
  return {
    count: reps.length,
    completed: reps.filter((r) => r.completed).length,
    best: totals.length ? Math.max(...totals) : 0,
    last: totals.length ? totals[totals.length - 1] : 0,
    delta: k ? mean(totals.slice(-k)) - mean(totals.slice(0, k)) : 0,
    slope: fit.slope,
    intercept: fit.intercept,
    stepMeans,
  };
}
