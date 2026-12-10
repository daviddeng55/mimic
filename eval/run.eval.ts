/**
 * `npm run eval` — runs the grading eval and writes the results into EVAL.md.
 *
 * Environment:
 *   EVAL_SPLIT   dev | test | holdout | both (default both = dev + test)
 *   EVAL_N       attempts per skill and split (default 80)
 *   EVAL_ONLY    only attempts whose id contains this text
 *   EVAL_WRITE   0 = print only, do not touch EVAL.md or eval/results
 *   EVAL_LABEL   grader label for the results header (default: the git revision)
 *   EVAL_DUMP    directory to write <split>-failures.json to on any run (for diffs)
 *   EVAL_WEIGHTS JSON overrides for DEFAULT_WEIGHTS (distance), for parameter sweeps
 *   EVAL_COACH   JSON overrides for DEFAULT_COACH (engine), for parameter sweeps
 */
import { execSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { it } from 'vitest';
import { expertFixture } from '../src/core/fixture';
import { compactFrames } from '../src/core/skillpack';
import type { SkillPack } from '../src/core/types';
import { buildEvalSet, EXPERTS, type Split } from './dataset';
import { OVERRIDDEN } from './overrides';
import { runAttempt, type AttemptOutcome } from './harness';
import { clusters, computeMetrics, diagMetrics, EXPECTED, failures, renderResults, spliceResults } from './report';
import { buildExpertPack } from '../src/sim/skills';

const env = process.env;
const SPLITS: Split[] = env.EVAL_SPLIT === 'dev' ? ['dev'] : env.EVAL_SPLIT === 'test' ? ['test'] : env.EVAL_SPLIT === 'holdout' ? ['holdout'] : ['dev', 'test'];
const N = Number(env.EVAL_N ?? 80);
const ONLY = env.EVAL_ONLY ?? '';
const WRITE = env.EVAL_WRITE !== '0' && !ONLY && N === 80 && SPLITS.length === 2 && !OVERRIDDEN;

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
    const d = diagMetrics(res);
    console.log(`   diagnosis: recall ${(d.recall * 100).toFixed(1)} % (${d.correct}/${d.wrong}) · precision ${(d.precision * 100).toFixed(1)} % · false alarms ${d.falseAlarms} · coach accuracy ${(d.coachAccuracy * 100).toFixed(1)} % · time to tip ${d.tipMedian.toFixed(1)} s (p90 ${d.tipP90.toFixed(1)} s) · right steps that heard a tip ${d.nagged}`);
    for (const [beh, kind] of Object.entries(EXPECTED)) {
      const c = d.perKind[kind];
      if (c) console.log(`     ${kind.padEnd(14)} P ${(c.precision * 100).toFixed(0).padStart(3)} %  R ${(c.recall * 100).toFixed(0).padStart(3)} %   ${JSON.stringify(d.confusion[beh] ?? {})}`);
    }
    console.log(`     right          ${JSON.stringify(d.confusion.right ?? {})}`);
    for (const c of clusters(failures(res)).slice(0, 12)) console.log(`   ${String(c.n).padStart(3)} × ${c.key}  [${c.ids.slice(0, 3).join(' ')}]`);
    if (env.EVAL_DUMP) writeFileSync(`${env.EVAL_DUMP}/${split}-failures.json`, `${JSON.stringify(failures(res), null, 1)}\n`);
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
