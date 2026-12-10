/**
 * `EVAL_ANALYZE=1 npm run eval -- analyze` — breakdowns for finding the worst failure (debugging aid).
 */
import { it } from 'vitest';
import { expertFixture } from '../src/core/fixture';
import { compactFrames } from '../src/core/skillpack';
import type { SkillPack } from '../src/core/types';
import './overrides';
import { buildEvalSet, EXPERTS, type Split } from './dataset';
import { runAttempt, type AttemptOutcome } from './harness';
import { buildExpertPack } from '../src/sim/skills';

it.skipIf(!process.env.EVAL_ANALYZE)('analyze', () => {
  const split = (process.env.EVAL_SPLIT ?? 'dev') as Split;
  const packs = new Map<string, SkillPack>();
  for (const e of EXPERTS[split])
    packs.set(e.id, buildExpertPack(e, () => {
      const p = expertFixture().pack;
      return { ...p, frames: compactFrames(p.frames) };
    }).pack);
  const res: AttemptOutcome[] = buildEvalSet(split, Number(process.env.EVAL_N ?? 80)).map((a) => runAttempt(a, packs.get(a.expert)!));
  const rows: string[] = [];
  // false fails in clean reps (no earlier mistake could have caused them)
  for (const a of res.filter((x) => x.profile === 'clean'))
    for (const s of a.steps.filter((x) => !x.pass))
      rows.push(`clean false-fail ${a.id} step ${s.index + 1} completed=${s.completed} score=${s.score} attempts=${s.attempts} handed=${a.handed} mirror=${a.mirror} fps=${a.fps} aspect=${a.aspect.toFixed(2)} cal=${a.calibrated}`);
  // handedness decisions
  const wrongHand = res.filter((a) => a.handed !== (a.mirror ? 'left' : 'right'));
  rows.push(`handedness wrong in ${wrongHand.length}/${res.length} reps: ${wrongHand.map((a) => `${a.id}(${a.steps[0].kind},${a.handed})`).join(' ')}`);
  // score histograms
  const hist = (xs: number[]) => {
    const b = new Array(11).fill(0);
    for (const x of xs) b[Math.min(10, Math.floor(x / 10))]++;
    return b.map((n, i) => `${i * 10}:${n}`).join(' ');
  };
  const steps = res.flatMap((a) => a.steps);
  rows.push(`right completed scores: ${hist(steps.filter((s) => s.right && s.completed).map((s) => s.score))}`);
  rows.push(`wrong completed scores: ${hist(steps.filter((s) => !s.right && s.completed).map((s) => s.score))}`);
  rows.push(`right timed out: ${steps.filter((s) => s.right && !s.completed).length}, wrong completed: ${steps.filter((s) => !s.right && s.completed).length}/${steps.filter((s) => !s.right).length}`);
  // handedness: the decision evidence for right and wrong choices
  const dec = res.filter((a) => a.decision);
  const ok = (a: (typeof res)[number]) => (a.handed === 'left') === a.mirror;
  const fmt = (a: (typeof res)[number]) => {
    const d = a.decision!;
    const truth = a.mirror ? 1 : 0;
    const at = d.step < 0 ? 'totals' : `step ${d.step + 1} ${a.steps[d.step].kind}`;
    return `${a.id}(${a.steps.map((x) => x.kind).join(',')}) ${at} t=${d.t.toFixed(1)} true=${d.scores[truth].toFixed(0)} other=${d.scores[1 - truth].toFixed(0)}`;
  };
  rows.push(`decisions wrong: ${dec.filter((a) => !ok(a)).map(fmt).join(' | ')}`);
  const margins = dec.filter(ok).map((a) => a.decision!.scores[a.mirror ? 1 : 0] - a.decision!.scores[a.mirror ? 0 : 1]);
  rows.push(`right decisions margin (true − other): ${hist(margins.map((m) => Math.max(0, Math.min(99, m + 50))))} (shifted +50)`);
  const winners = dec.filter(ok).map((a) => Math.max(...a.decision!.scores));
  rows.push(`right decisions winning score: ${hist(winners)}`);
  rows.push(`left-handers' decisions: ${dec.filter((a) => a.mirror).map((a) => `${a.decision!.step < 0 ? 'T' : a.decision!.step + 1}:${(a.decision!.scores[1] - a.decision!.scores[0]).toFixed(0)}${ok(a) ? '' : '✗'}`).join(' ')}`);
  rows.push(`right-handers' decisions for left: ${dec.filter((a) => !a.mirror && a.handed === 'left').map((a) => `${a.decision!.step < 0 ? 'T' : a.decision!.step + 1}:${(a.decision!.scores[1] - a.decision!.scores[0]).toFixed(0)}`).join(' ')}`);
  rows.push(`decided at step: ${JSON.stringify(Object.fromEntries([-1, 0, 1, 2, 3, 4].map((k) => [k, dec.filter((a) => a.decision!.step === k).length])))}`);
  rows.push(`right decisions with a wrong step 1, margin: ${dec.filter((a) => ok(a) && a.steps[0].kind !== 'right').map((a) => (a.decision!.scores[a.mirror ? 1 : 0] - a.decision!.scores[a.mirror ? 0 : 1]).toFixed(0)).join(' ')}`);
  rows.push(`right completed live@end: ${hist(steps.filter((s) => s.right && s.completed).map((s) => s.liveAtEnd))}`);
  rows.push(`wrong completed live@end: ${hist(steps.filter((s) => !s.right && s.completed).map((s) => s.liveAtEnd))}`);
  rows.push(`false-pass live@end: ${hist(steps.filter((s) => !s.right && s.pass).map((s) => s.liveAtEnd))}`);
  // per kind: completed rate and mean score
  const kinds = [...new Set(steps.map((s) => s.kind))];
  for (const k of kinds) {
    const ss = steps.filter((s) => s.kind === k);
    rows.push(`${k.padEnd(16)} n=${String(ss.length).padStart(4)} completed=${(ss.filter((s) => s.completed).length / ss.length * 100).toFixed(0).padStart(3)}% passed=${(ss.filter((s) => s.pass).length / ss.length * 100).toFixed(0).padStart(3)}% mean=${(ss.reduce((a, s) => a + s.score, 0) / ss.length).toFixed(1)}`);
  }
  console.log(rows.join('\n'));
});
