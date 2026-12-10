/**
 * `EVAL_TRACE=<attempt id> npm run eval -- trace` — prints one attempt's timeline (debugging aid).
 */
import { it } from 'vitest';
import { expertFixture } from '../src/core/fixture';
import { compactFrames } from '../src/core/skillpack';
import './overrides';
import { buildEvalSet, EXPERTS } from './dataset';
import { runAttempt } from './harness';
import { buildExpertPack } from '../src/sim/skills';

const id = process.env.EVAL_TRACE;

it.skipIf(!id)('trace one attempt', () => {
  const split = id!.startsWith('test') ? 'test' : 'dev';
  const spec = buildEvalSet(split).find((a) => a.id === id);
  if (!spec) throw new Error(`no attempt ${id}`);
  const e = EXPERTS[split].find((x) => x.id === spec.expert)!;
  const { pack } = buildExpertPack(e, () => {
    const p = expertFixture().pack;
    return { ...p, frames: compactFrames(p.frames) };
  });
  const every = Number(process.env.EVAL_EVERY ?? 0.25);
  let last = -Infinity;
  const fmt = (x: number) => (Number.isFinite(x) ? x.toFixed(1).padStart(5) : '    —');
  console.log(JSON.stringify({ ...spec, cam: { ...spec.cam } }, null, 0));
  console.log(`expert steps: ${pack.steps.map((s) => `${s.start}-${s.end}`).join(' ')} (fps ${pack.fps})`);
  const out = runAttempt(spec, pack, (r) => {
    if (r.t - last < every && !r.events.length) return;
    last = r.t;
    const R = r.pose.R;
    const L = r.pose.L;
    const ps = (h: typeof R) => (h ? `x${h.x.toFixed(2)} y${h.y.toFixed(2)} yw${h.yaw.toFixed(2)} pi${h.pitch.toFixed(2)} ro${h.roll.toFixed(2)} c${h.curl.map((c) => c.toFixed(1)).join('')}` : '—');
    if (process.env.EVAL_POSE) console.log(`        R ${ps(R)} | L ${ps(L)}`);
    console.log(`${r.t.toFixed(2).padStart(6)}  step ${r.coachStep + 1}  hands ${r.hands}  live ${fmt(r.live)}  prog ${r.progress.toFixed(2)}  ifEnded ${fmt(r.stepScore)}  cost ${Number.isFinite(r.fullCost) ? r.fullCost.toFixed(3) : '  —  '}  local ${Number.isFinite(r.local) ? r.local.toFixed(3) : '  —  '} @${r.stepFrame}  ${r.events.join(' ')}`);
  });
  for (const s of out.steps) console.log(`step ${s.index + 1}: ${s.kind.padEnd(14)} right=${s.right} pass=${s.pass} completed=${s.completed} score=${s.score} attempts=${s.attempts} latency=${s.latency.toFixed(2)}`);
  console.log(`handed=${out.handed} sim=${out.simSec}s`);
});
