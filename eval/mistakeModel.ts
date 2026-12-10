/**
 * EXPERIMENT, not shipped (see EVAL.md, diagnosis log: "learned decision"). A learned decision
 * for naming a mistake. diagnoseAttempt computes how well each counterfactual
 * template explains the attempt (costs), plus a few movement cues; this model turns those into
 * "which mistake was it" (or none). It is a multinomial logistic regression over standardised
 * features, trained on the eval's dev split (eval/train.eval.ts) and checked on the test split and
 * on a held-out skill nothing was tuned on. Kinds whose template does not exist for the step are
 * masked out.
 */
import { MISTAKE_KINDS, type MistakeKind } from '../src/core/mistakes';

export const MODEL_CLASSES = [...MISTAKE_KINDS, 'none'] as const;
export type ModelClass = (typeof MODEL_CLASSES)[number];

export interface MistakeModel {
  /** feature means and standard deviations (from the training set) */
  mean: number[];
  std: number[];
  /** weights [class][feature] and biases [class] */
  w: number[][];
  b: number[];
}

/** Lowest cost per mistake kind (over its side variants); undefined if the kind has no template. */
export function kindCosts(costs: Record<string, number>): Partial<Record<MistakeKind, number>> {
  const out: Partial<Record<MistakeKind, number>> = {};
  for (const [id, c] of Object.entries(costs)) {
    if (id.startsWith('@') || id === 'right') continue;
    const k = id.split(':')[0] as MistakeKind;
    if (!(MISTAKE_KINDS as readonly string[]).includes(k)) continue;
    if (out[k] === undefined || c < out[k]!) out[k] = c;
  }
  return out;
}

const ABSENT = 1.5;

/** Feature vector of one diagnosis (from the costs record diagnoseAttempt keeps). */
export function features(costs: Record<string, number>): number[] {
  const kc = kindCosts(costs);
  const right = costs.right ?? ABSENT;
  const present = MISTAKE_KINDS.filter((k) => kc[k] !== undefined && k !== 'off-track');
  const min = Math.min(right, ...present.map((k) => kc[k]!));
  const x: number[] = [];
  for (const k of MISTAKE_KINDS) {
    if (k === 'off-track') continue;
    const c = kc[k];
    x.push(c ?? ABSENT, c === undefined ? 1 : 0, (c ?? ABSENT) - min, (c ?? ABSENT) - right);
  }
  const rx = costs['@rx'] || 1;
  const px = costs['@px'] || 0;
  const late = costs['@late'] ?? 0;
  const lx = costs['@lx'] ?? 0;
  const trig = costs['@trigger'] ?? 2;
  x.push(right, min, right - min, lx / rx, late / rx, px ? late / px : 0, px ? lx / px : 0, px ? 1 : 0, trig === 1 ? 1 : 0, trig === 2 ? 1 : 0, trig === 3 ? 1 : 0, Math.min(2, (costs['@t'] ?? 0) / 10));
  return x;
}

/** Classes that can be predicted for this diagnosis: kinds with a template, off-track and none. */
export function available(costs: Record<string, number>): boolean[] {
  const kc = kindCosts(costs);
  return MODEL_CLASSES.map((c) => c === 'none' || c === 'off-track' || kc[c as MistakeKind] !== undefined);
}

/** Class scores (logits), masked classes at -Infinity. */
export function scores(m: MistakeModel, x: readonly number[], mask: readonly boolean[]): number[] {
  return m.w.map((wj, j) => {
    if (!mask[j]) return -Infinity;
    let s = m.b[j];
    for (let i = 0; i < x.length; i++) s += (wj[i] * (x[i] - m.mean[i])) / m.std[i];
    return s;
  });
}

export function predict(m: MistakeModel, costs: Record<string, number>): { cls: ModelClass; p: number } {
  const sc = scores(m, features(costs), available(costs));
  let best = 0;
  for (let j = 1; j < sc.length; j++) if (sc[j] > sc[best]) best = j;
  let z = 0;
  for (const s of sc) if (s > -Infinity) z += Math.exp(s - sc[best]);
  return { cls: MODEL_CLASSES[best], p: 1 / z };
}

/** Trains the model with full-batch Adam on softmax cross-entropy + L2. */
export function train(xs: number[][], ys: number[], masks: boolean[][], opts: { l2: number; iters: number; lr: number; classWeight?: number[] }): MistakeModel {
  const n = xs.length;
  const d = xs[0].length;
  const C = MODEL_CLASSES.length;
  const mean = Array.from({ length: d }, (_, i) => xs.reduce((a, x) => a + x[i], 0) / n);
  const std = Array.from({ length: d }, (_, i) => Math.sqrt(xs.reduce((a, x) => a + (x[i] - mean[i]) ** 2, 0) / n) || 1);
  const zs = xs.map((x) => x.map((v, i) => (v - mean[i]) / std[i]));
  const w = Array.from({ length: C }, () => new Array<number>(d).fill(0));
  const b = new Array<number>(C).fill(0);
  const mw = w.map((r) => r.map(() => 0));
  const vw = w.map((r) => r.map(() => 0));
  const mb = b.map(() => 0);
  const vb = b.map(() => 0);
  const cw = opts.classWeight ?? new Array<number>(C).fill(1);
  for (let it = 1; it <= opts.iters; it++) {
    const gw = w.map((r) => r.map(() => 0));
    const gb = b.map(() => 0);
    for (let k = 0; k < n; k++) {
      const z = zs[k];
      const sc = w.map((wj, j) => {
        if (!masks[k][j]) return -Infinity;
        let s = b[j];
        for (let i = 0; i < d; i++) s += wj[i] * z[i];
        return s;
      });
      const mx = Math.max(...sc);
      const ex = sc.map((s) => (s === -Infinity ? 0 : Math.exp(s - mx)));
      const tot = ex.reduce((a, v) => a + v, 0);
      const wt = cw[ys[k]] / n;
      for (let j = 0; j < C; j++) {
        if (!masks[k][j]) continue;
        const g = (ex[j] / tot - (j === ys[k] ? 1 : 0)) * wt;
        gb[j] += g;
        for (let i = 0; i < d; i++) gw[j][i] += g * z[i];
      }
    }
    const b1 = 0.9;
    const b2 = 0.999;
    for (let j = 0; j < C; j++) {
      for (let i = 0; i < d; i++) {
        const g = gw[j][i] + opts.l2 * w[j][i];
        mw[j][i] = b1 * mw[j][i] + (1 - b1) * g;
        vw[j][i] = b2 * vw[j][i] + (1 - b2) * g * g;
        w[j][i] -= (opts.lr * (mw[j][i] / (1 - b1 ** it))) / (Math.sqrt(vw[j][i] / (1 - b2 ** it)) + 1e-8);
      }
      mb[j] = b1 * mb[j] + (1 - b1) * gb[j];
      vb[j] = b2 * vb[j] + (1 - b2) * gb[j] * gb[j];
      b[j] -= (opts.lr * (mb[j] / (1 - b1 ** it))) / (Math.sqrt(vb[j] / (1 - b2 ** it)) + 1e-8);
    }
  }
  return { mean, std, w, b };
}
