/**
 * EXPERIMENT. Trains the mistake-naming model (eval/mistakeModel.ts) on the dev split's diagnoses and
 * reports it against the hand-written rules on dev, test and the held-out skill.
 *
 *   SCRATCH=1 IN=<dump.json> [L2=..] [ITERS=..] [SMALL=1] [SAVE=<weights.json>] npx vitest run --config eval/vitest.config.ts eval/train.eval.ts
 *
 * The dump comes from eval/dumpDiag.eval.ts (SCRATCH=1 OUT=<dump.json>): one row per step with
 * the behaviour, the expected mistake and the first diagnosis's costs.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { it } from 'vitest';
import { available, features, MODEL_CLASSES, scores, train } from './mistakeModel';

const argmax = (a: number[]) => a.reduce((bi, v, i) => (v > a[bi] ? i : bi), 0);

interface Row { split: string; kind: string; right: boolean; expected: string | null; rule: string | null; costs: Record<string, number> | null }

it.runIf(!!process.env.SCRATCH)('train mistake model', () => {
  const rows = JSON.parse(readFileSync(process.env.IN!, 'utf8')) as Row[];
  const lab = (r: Row) => MODEL_CLASSES.indexOf((r.right ? 'none' : r.expected) as never);
  // SMALL=1: only scale-free features (each kind's gap to the best and to the step done right, trigger)
  const keep = (x: number[]) => (process.env.SMALL ? x.filter((_, i) => (i < 40 ? i % 4 === 2 || i % 4 === 3 || i % 4 === 1 : i === 42 || i >= 48)) : x);
  const feat = (c: Record<string, number>) => keep(features(c));
  const tr = rows.filter((r) => r.split === 'dev' && r.costs);
  const m = train(tr.map((r) => feat(r.costs!)), tr.map(lab), tr.map((r) => available(r.costs!)), { l2: Number(process.env.L2 ?? 0.01), iters: Number(process.env.ITERS ?? 600), lr: 0.05 });
  const report = (split: string, pick: (r: Row) => string | null) => {
    const rs = rows.filter((r) => r.split === split);
    const wrong = rs.filter((r) => !r.right);
    const named = (r: Row) => { const p = pick(r); return p && p !== 'none' && p !== 'refine' ? p : null; };
    const hit = wrong.filter((r) => named(r) === r.expected).length;
    const said = rs.filter((r) => named(r)).length;
    const fa = rs.filter((r) => r.right && named(r)).length;
    return `R ${((hit / wrong.length) * 100).toFixed(1)} P ${((hit / said) * 100).toFixed(1)} FA ${fa}`;
  };
  for (const split of ['dev', 'test', 'holdout']) {
    console.log(`${split.padEnd(8)} rules: ${report(split, (r) => r.rule)}   model: ${report(split, (r) => (r.costs ? MODEL_CLASSES[argmax(scores(m, feat(r.costs), available(r.costs)))] : null))}`);
  }
  if (process.env.SAVE) writeFileSync(process.env.SAVE, `${JSON.stringify({ ...m, w: m.w.map((r) => r.map((v) => +v.toFixed(5))), b: m.b.map((v) => +v.toFixed(5)), mean: m.mean.map((v) => +v.toFixed(5)), std: m.std.map((v) => +v.toFixed(5)) })}\n`);
});
