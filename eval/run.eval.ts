/**
 * `npm run eval` — runs the grading eval and writes the results into EVAL.md.
 *
 * Environment:
 *   EVAL_SPLIT   dev | test | both (default both)
 *   EVAL_N       attempts per skill and split (default 80)
 *   EVAL_ONLY    only attempts whose id contains this text
 *   EVAL_WRITE   0 = print only, do not touch EVAL.md or eval/results
 *   EVAL_LABEL   grader label for the results header (default: the git revision)
 *   EVAL_WEIGHTS JSON overrides for DEFAULT_WEIGHTS (distance), for parameter sweeps
 *   EVAL_COACH   JSON overrides for DEFAULT_COACH (engine), for parameter sweeps
 */
import { execSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { it } from 'vitest';
import { DEFAULT_COACH } from '../src/core/coachEngine';
import { DEFAULT_WEIGHTS } from '../src/core/features';
import { expertFixture } from '../src/core/fixture';
import { compactFrames } from '../src/core/skillpack';
import type { SkillPack } from '../src/core/types';
import { buildEvalSet, EXPERTS, type Split } from './dataset';
import { runAttempt, type AttemptOutcome } from './harness';
import { clusters, computeMetrics, failures, renderResults, spliceResults } from './report';
import { buildExpertPack } from './skills';

const env = process.env;
const SPLITS: Split[] = env.EVAL_SPLIT === 'dev' ? ['dev'] : env.EVAL_SPLIT === 'test' ? ['test'] : ['dev', 'test'];
const N = Number(env.EVAL_N ?? 80);
const ONLY = env.EVAL_ONLY ?? '';
const OVERRIDES = !!(env.EVAL_WEIGHTS || env.EVAL_COACH);
const WRITE = env.EVAL_WRITE !== '0' && !ONLY && N === 80 && SPLITS.length === 2 && !OVERRIDES;
if (env.EVAL_WEIGHTS) Object.assign(DEFAULT_WEIGHTS, JSON.parse(env.EVAL_WEIGHTS));
if (env.EVAL_COACH) Object.assign(DEFAULT_COACH, JSON.parse(env.EVAL_COACH));

function gitLabel(): string {
  try {
    const rev = execSync('git rev-parse --short HEAD', { encoding: 'utf8' }).trim();
    const dirty = execSync('git status --porcelain -- src', { encoding: 'utf8' }).trim().length > 0;
    return dirty ? `${rev} + uncommitted changes in src/` : rev;
  } catch {
    return 'unknown';
  }
}

/** The shipped square-knot demo pack, exactly as src/packs.ts builds it. */
function shippedDemo(): SkillPack {
  const p = expertFixture().pack;
  return { ...p, frames: compactFrames(p.frames) };
}

it.skipIf(!!process.env.EVAL_TRACE || !!process.env.EVAL_ANALYZE)('grading eval', () => {
  const packs = new Map<string, SkillPack>();
  const unsegmented: string[] = [];
  for (const split of SPLITS)
    for (const e of EXPERTS[split]) {
      const { pack, segmented } = buildExpertPack(e, shippedDemo);
      if (!segmented && !e.shipped) unsegmented.push(e.id);
      packs.set(e.id, pack);
    }
  if (unsegmented.length) console.log(`experts using script boundaries (segmentation miscounted): ${unsegmented.join(', ')}`);

  const results: { name: Split; res: AttemptOutcome[] }[] = [];
  for (const split of SPLITS) {
    const t0 = performance.now();
    const set = buildEvalSet(split, N).filter((a) => a.id.includes(ONLY));
    const res = set.map((a) => runAttempt(a, packs.get(a.expert)!));
    const m = computeMetrics(res);
    const secs = ((performance.now() - t0) / 1000).toFixed(1);
    console.log(
      `[${split}] ${m.attempts} reps, ${m.steps} steps (${m.right} right / ${m.wrong} wrong) in ${secs}s → accuracy ${(m.accuracy * 100).toFixed(1)} % · balanced ${(m.balanced * 100).toFixed(1)} % · false pass ${(m.falsePass * 100).toFixed(1)} % (${m.fp}) · false fail ${(m.falseFail * 100).toFixed(1)} % (${m.fn}) · reps ${(m.repAccuracy * 100).toFixed(1)} % · first try ${(m.firstTry * 100).toFixed(1)} % · aborted ${m.aborted}`,
    );
    for (const c of clusters(failures(res)).slice(0, 12)) console.log(`   ${String(c.n).padStart(3)} × ${c.key}  [${c.ids.slice(0, 3).join(' ')}]`);
    results.push({ name: split, res });
  }

  if (WRITE) {
    const dir = new URL('./results/', import.meta.url);
    if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
    for (const { name, res } of results) {
      writeFileSync(new URL(`${name}-summary.json`, dir), `${JSON.stringify(computeMetrics(res), null, 1)}\n`);
      writeFileSync(new URL(`${name}-failures.json`, dir), `${JSON.stringify(failures(res), null, 1)}\n`);
    }
    const docUrl = new URL('../EVAL.md', import.meta.url);
    const doc = existsSync(docUrl) ? readFileSync(docUrl, 'utf8') : '# Grading eval\n';
    const block = renderResults(results, { label: env.EVAL_LABEL ?? gitLabel(), date: new Date().toLocaleDateString('sv-SE') });
    writeFileSync(docUrl, spliceResults(doc, block));
  }
});
