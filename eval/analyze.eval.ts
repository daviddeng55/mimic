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
import { buildExpertPack } from './skills';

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
