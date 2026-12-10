import { writeFileSync } from 'node:fs';
import { it } from 'vitest';
import { expertFixture } from '../src/core/fixture';
import { compactFrames } from '../src/core/skillpack';
import './overrides';
import { buildEvalSet, EXPERTS } from './dataset';
import { runAttempt } from './harness';
import { buildExpertPack } from '../src/sim/skills';
import { EXPECTED } from './report';

it.runIf(!!process.env.SCRATCH)('dump diagnosis vectors', () => {
  const rows: unknown[] = [];
  for (const split of ['dev', 'test', 'holdout'] as const) {
    const packs = new Map(EXPERTS[split].map((e) => [e.id, buildExpertPack(e, () => { const p = expertFixture().pack; return { ...p, frames: compactFrames(p.frames) }; }).pack]));
    for (const a of buildEvalSet(split)) {
      const o = runAttempt(a, packs.get(a.expert)!);
      for (const s of o.steps) rows.push({ split, id: a.id, step: s.index, kind: s.kind, right: s.right, expected: s.right ? null : EXPECTED[s.kind], rule: s.diag, costs: s.diagCosts ?? null });
    }
  }
  writeFileSync(process.env.OUT!, JSON.stringify(rows));
  console.log('rows', rows.length);
});
