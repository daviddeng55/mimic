import { describe, expect, it } from 'vitest';
import { FIXTURE_ASPECT, expertFixture, learnerFixture } from '../src/core/fixture';
import { frameDistance, frameFeatures, sequenceFeatures } from '../src/core/features';
import { poseDtw, StreamingDTW } from '../src/core/dtw';
import { costToScore, weightedTotal } from '../src/core/scoring';

const expert = expertFixture();
const ef = sequenceFeatures(expert.pack.frames, { aspect: FIXTURE_ASPECT });
const scoreOf = (frames: ReturnType<typeof learnerFixture>['frames']) =>
  costToScore(poseDtw(sequenceFeatures(frames, { aspect: 4 / 3 }), ef, { band: 0.4 }).normalized);

describe('costToScore', () => {
  it('is 100 at zero cost, 50 at c50 and decreasing', () => {
    expect(costToScore(0)).toBe(100);
    expect(costToScore(0.3, 0.3)).toBeCloseTo(50);
    expect(costToScore(Infinity)).toBe(0);
    let prev = 101;
    for (let c = 0; c < 2; c += 0.05) {
      const s = costToScore(c);
      expect(s).toBeLessThan(prev);
      prev = s;
    }
  });

  it('weightedTotal weights by duration', () => {
    expect(weightedTotal([100, 0], [3, 1])).toBe(75);
    expect(weightedTotal([], [])).toBe(0);
  });
});

describe('S1: matching rewards the right motion and punishes the wrong one', () => {
  for (const seed of [1, 2, 3, 4]) {
    it(`good learner (seed ${seed}) ≥ 80 %`, () => {
      expect(scoreOf(learnerFixture('good', seed).frames)).toBeGreaterThanOrEqual(80);
    });
    it(`wrong motion (seed ${seed}) ≤ 45 %`, () => {
      expect(scoreOf(learnerFixture('wrong', seed).frames)).toBeLessThanOrEqual(45);
    });
  }

  it('ranks good > granny knot > wrong', () => {
    const g = scoreOf(learnerFixture('good', 5).frames);
    const gr = scoreOf(learnerFixture('granny', 5).frames);
    const w = scoreOf(learnerFixture('wrong', 5).frames);
    expect(g).toBeGreaterThan(gr);
    expect(gr).toBeGreaterThan(w);
  });

  it('a sloppy learner lands between good and wrong', () => {
    const s = scoreOf(learnerFixture('sloppy', 6).frames);
    expect(s).toBeLessThan(scoreOf(learnerFixture('good', 6).frames));
    expect(s).toBeGreaterThan(scoreOf(learnerFixture('wrong', 6).frames));
  });
});

describe('S2: score degrades monotonically with error', () => {
  it('more landmark noise → lower or equal score', () => {
    const scores = [0, 0.003, 0.006, 0.012, 0.024].map((noise) => scoreOf(learnerFixture('good', 1, { noise, poseError: 0, timeWarp: 0 }).frames));
    for (let i = 1; i < scores.length; i++) expect(scores[i]).toBeLessThanOrEqual(scores[i - 1]);
    expect(scores[0] - scores[scores.length - 1]).toBeGreaterThan(20);
  });

  it('more pose error → lower score on average', () => {
    const avg = (poseError: number) =>
      [1, 2, 3].map((seed) => scoreOf(learnerFixture('good', seed, { poseError }).frames)).reduce((a, b) => a + b) / 3;
    const levels = [0, 0.5, 1, 2].map(avg);
    for (let i = 1; i < levels.length; i++) expect(levels[i]).toBeLessThan(levels[i - 1]);
  });

  it('time warping alone costs little', () => {
    const steady = scoreOf(learnerFixture('good', 2, { timeWarp: 0 }).frames);
    const warped = scoreOf(learnerFixture('good', 2, { timeWarp: 0.5 }).frames);
    expect(Math.abs(steady - warped)).toBeLessThan(6);
  });
});

describe('S5: per-frame matching cost', () => {
  it('features + one streaming DTW update take < 2 ms', () => {
    const step = ef.slice(0, 60); // a long 4 s step at 15 fps
    const s = new StreamingDTW(step, frameDistance);
    const frames = learnerFixture('good', 3).frames;
    const out = new Float32Array(155);
    const t0 = performance.now();
    const n = 600;
    for (let i = 0; i < n; i++) s.push(frameFeatures(frames[i % frames.length], { aspect: 4 / 3 }, out));
    const per = (performance.now() - t0) / n;
    expect(per).toBeLessThan(2);
  });
});
