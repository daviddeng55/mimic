import { describe, expect, it } from 'vitest';
import { FIXTURE_ASPECT, expertFixture, renderScript, squareKnotScript } from '../src/core/fixture';
import { motionEnergy, segmentByPauses, smoothSeries } from '../src/core/segment';
import { stepsFromSegments } from '../src/core/skillpack';

describe('motion energy', () => {
  it('is near zero during holds and high during moves', () => {
    const { pack, stepTimes } = expertFixture();
    const e = motionEnergy(pack.frames, { fps: pack.fps, aspect: FIXTURE_ASPECT });
    const at = (t: number) => e[Math.round(t * pack.fps)];
    // a quarter into step 1 (its middle is an intermediate keyframe where the hands slow down)
    const [s0, s1] = stepTimes[0];
    expect(at(s0 + (s1 - s0) / 4)).toBeGreaterThan(5 * at(0.5));
  });

  it('smoothSeries preserves a constant and averages a spike', () => {
    const x = new Float32Array(10).fill(2);
    expect(Array.from(smoothSeries(x, 2))).toEqual(Array.from(x));
    const y = new Float32Array(9);
    y[4] = 9;
    expect(smoothSeries(y, 1)[4]).toBeCloseTo(3);
  });
});

describe('S3: step segmentation recovers pauses', () => {
  for (const [label, opts] of [
    ['clean expert', { seed: 7, noise: 0.0015, tremor: 0.0008 }],
    ['jittery expert', { seed: 8, noise: 0.004, tremor: 0.002 }],
    ['30 fps expert', { seed: 9, noise: 0.0025, tremor: 0.001, fps: 30 }],
  ] as const) {
    it(`${label}: same step count, boundaries within ±0.5 s`, () => {
      const { keys, stepEnds } = squareKnotScript();
      const fps = 'fps' in opts ? opts.fps : 15;
      const seq = renderScript(keys, { fps, aspect: FIXTURE_ASPECT, ...opts });
      const seg = segmentByPauses(seq.frames, { fps, aspect: FIXTURE_ASPECT });
      expect(seg.steps.length).toBe(stepEnds.length);
      let prev = 1;
      stepEnds.forEach((endKey, i) => {
        const t0 = seq.keyTimes[prev];
        const t1 = seq.keyTimes[endKey];
        expect(Math.abs(seg.steps[i].start / fps - t0)).toBeLessThan(0.5);
        expect(Math.abs(seg.steps[i].end / fps - t1)).toBeLessThan(0.5);
        prev = endKey + 1;
      });
    });
  }

  it('steps never overlap and stay in range', () => {
    const { pack } = expertFixture(3);
    const { steps } = segmentByPauses(pack.frames, { fps: pack.fps, aspect: FIXTURE_ASPECT });
    for (let i = 0; i < steps.length; i++) {
      expect(steps[i].start).toBeGreaterThanOrEqual(0);
      expect(steps[i].end).toBeLessThanOrEqual(pack.frames.length);
      expect(steps[i].end).toBeGreaterThan(steps[i].start);
      if (i) expect(steps[i].start).toBeGreaterThanOrEqual(steps[i - 1].end);
    }
  });

  it('higher sensitivity never yields fewer still frames', () => {
    const { pack } = expertFixture(4);
    const lo = segmentByPauses(pack.frames, { fps: pack.fps, aspect: FIXTURE_ASPECT, sensitivity: 0.1 });
    const hi = segmentByPauses(pack.frames, { fps: pack.fps, aspect: FIXTURE_ASPECT, sensitivity: 0.6 });
    expect(hi.threshold).toBeGreaterThan(lo.threshold);
    const covered = (s: typeof lo.steps) => s.reduce((a, x) => a + x.end - x.start, 0);
    expect(covered(hi.steps)).toBeLessThanOrEqual(covered(lo.steps));
  });

  it('treats frames without hands as stillness and copes with an empty input', () => {
    const { pack } = expertFixture(5);
    const frames = pack.frames.map((f, i) => (i % 40 < 12 ? { ...f, hands: [] } : f));
    expect(() => segmentByPauses(frames, { fps: pack.fps, aspect: FIXTURE_ASPECT })).not.toThrow();
    expect(segmentByPauses([], { fps: 15, aspect: 1 }).steps).toEqual([]);
  });

  it('labels five steps with the square-knot names', () => {
    const { pack } = expertFixture();
    const seg = segmentByPauses(pack.frames, { fps: pack.fps, aspect: FIXTURE_ASPECT });
    const steps = stepsFromSegments(seg.steps);
    expect(steps[0].label).toMatch(/Cross right/);
    expect(stepsFromSegments(seg.steps.slice(0, 3))[2].label).toBe('Step 3');
  });
});
