/**
 * Regression guard for live grading accuracy: a slice of the EVAL.md dev set (see eval/).
 * The full eval is `npm run eval`.
 */
import { describe, expect, it } from 'vitest';
import { buildEvalSet, EXPERTS } from '../eval/dataset';
import { runAttempt } from '../eval/harness';
import { computeMetrics, diagMetrics } from '../eval/report';
import { buildExpertPack } from '../src/sim/skills';
import { expertFixture } from '../src/core/fixture';
import { compactFrames } from '../src/core/skillpack';

/** Raised as the grader improves; see the log in EVAL.md. */
const MIN_ACCURACY = 0.95;
const MIN_DIAG_RECALL = 0.65;
const MIN_DIAG_PRECISION = 0.65;

describe('live grading (eval slice)', () => {
  it(`grades right and wrong steps with ≥ ${MIN_ACCURACY * 100} % accuracy`, () => {
    const packs = new Map(
      EXPERTS.dev.map((e) => [
        e.id,
        buildExpertPack(e, () => {
          const p = expertFixture().pack;
          return { ...p, frames: compactFrames(p.frames) };
        }).pack,
      ]),
    );
    const res = buildEvalSet('dev', 15).map((a) => runAttempt(a, packs.get(a.expert)!));
    const m = computeMetrics(res);
    expect(m.wrong).toBeGreaterThan(50);
    expect(m.accuracy).toBeGreaterThanOrEqual(MIN_ACCURACY);
    // the coach names the right mistake for most wrong steps, and almost never for right ones
    const d = diagMetrics(res);
    expect(d.recall).toBeGreaterThanOrEqual(MIN_DIAG_RECALL);
    expect(d.precision).toBeGreaterThanOrEqual(MIN_DIAG_PRECISION);
    expect(d.falseAlarmRate).toBeLessThanOrEqual(0.03);
  }, 60_000);

  it('grades through a turned camera (12° roll, 15° tilt) with ≥ 93 % accuracy', () => {
    const packs = new Map(
      EXPERTS.dev.map((e) => [
        e.id,
        buildExpertPack(e, () => {
          const p = expertFixture().pack;
          return { ...p, frames: compactFrames(p.frames) };
        }).pack,
      ]),
    );
    const deg = Math.PI / 180;
    const res = buildEvalSet('dev', 10).map((a) => runAttempt({ ...a, cam: { ...a.cam, roll: 12 * deg, tilt: 15 * deg } }, packs.get(a.expert)!));
    expect(computeMetrics(res).accuracy).toBeGreaterThanOrEqual(0.93);
  }, 60_000);
});
