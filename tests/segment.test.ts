import { describe, expect, it } from 'vitest';
import { FIXTURE_ASPECT, expertFixture, renderScript, squareKnotScript } from '../src/core/fixture';
import { activeSpan, motionEnergy, segmentAtMarks, segmentByCount, segmentByPauses, smoothSeries, stepQuality } from '../src/core/segment';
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

  it('labels the sample’s five steps with the square-knot names, and nothing else', () => {
    const { pack } = expertFixture();
    const seg = segmentByPauses(pack.frames, { fps: pack.fps, aspect: FIXTURE_ASPECT });
    const steps = stepsFromSegments(seg.steps, undefined, { squareKnot: true });
    expect(steps[0].label).toMatch(/Cross right/);
    expect(stepsFromSegments(seg.steps.slice(0, 3), undefined, { squareKnot: true })[2].label).toBe('Step 3');
    // a real tutorial split into five steps (the default count) gets neutral names
    expect(stepsFromSegments(seg.steps).map((s) => s.label)).toEqual(['Step 1', 'Step 2', 'Step 3', 'Step 4', 'Step 5']);
    expect(stepsFromSegments(seg.steps)[0].tip).toBeUndefined();
  });
});

describe('X1: split by step count', () => {
  const opts = (fps: number) => ({ fps, aspect: FIXTURE_ASPECT });
  /** true pause windows between step k and step k+1 (s) */
  const pauses = (keyTimes: number[], stepEnds: number[]) => stepEnds.slice(0, -1).map((endKey, k) => [keyTimes[endKey], keyTimes[stepEnds[k] + 1]] as const);

  for (const [label, o] of [
    ['clean expert', { seed: 7, noise: 0.0015, tremor: 0.0008, fps: 15 }],
    ['jittery expert', { seed: 8, noise: 0.004, tremor: 0.002, fps: 15 }],
    ['30 fps expert', { seed: 9, noise: 0.0025, tremor: 0.001, fps: 30 }],
  ] as const) {
    it(`${label}: 5 steps, every boundary inside a true pause (±0.5 s)`, () => {
      const { keys, stepEnds } = squareKnotScript();
      const seq = renderScript(keys, { aspect: FIXTURE_ASPECT, ...o });
      const seg = segmentByCount(seq.frames, { ...opts(o.fps), count: 5 });
      expect(seg.steps.length).toBe(5);
      const win = pauses(seq.keyTimes, stepEnds);
      for (let k = 0; k < 4; k++) {
        // the boundary is anywhere between this step's end and the next one's start
        const b0 = seg.steps[k].end / o.fps;
        const b1 = seg.steps[k + 1].start / o.fps;
        expect(b0).toBeGreaterThan(win[k][0] - 0.5);
        expect(b1).toBeLessThan(win[k][1] + 0.5);
      }
    });
  }

  it('asking for fewer steps merges at the shallowest dips; more steps splits the longest', () => {
    const { pack } = expertFixture();
    const three = segmentByCount(pack.frames, { ...opts(15), count: 3 });
    const eight = segmentByCount(pack.frames, { ...opts(15), count: 8 });
    expect(three.steps.length).toBe(3);
    expect(eight.steps.length).toBe(8);
    for (const seg of [three, eight]) {
      for (let i = 0; i < seg.steps.length; i++) {
        expect(seg.steps[i].end - seg.steps[i].start).toBeGreaterThanOrEqual(2);
        if (i) expect(seg.steps[i].start).toBeGreaterThanOrEqual(seg.steps[i - 1].end);
      }
    }
  });

  it('a scene cut is always a boundary and no step spans it', () => {
    const { pack } = expertFixture();
    const cut = Math.round(pack.frames.length * 0.43);
    for (const count of [2, 4, 6]) {
      const seg = segmentByCount(pack.frames, { ...opts(15), count, cuts: [cut] });
      expect(seg.cuts).toEqual([cut]);
      expect(seg.steps.some((s) => s.start < cut && s.end > cut)).toBe(false);
      expect(seg.steps.some((s) => s.start === cut || s.end === cut)).toBe(true);
    }
  });

  it('cuts right where the hands appear (a fade-in) move the start instead of making a sliver', () => {
    const { pack } = expertFixture();
    const seg = segmentByCount(pack.frames, { ...opts(15), count: 5, cuts: [3] });
    expect(seg.cuts).toEqual([]);
    expect(seg.steps[0].start).toBeGreaterThanOrEqual(3);
    expect(Math.min(...seg.steps.map((s) => s.end - s.start))).toBeGreaterThan(15);
  });

  it('ignores frames without hands at either end (title card, end card)', () => {
    const { pack } = expertFixture();
    const blank = (t: number) => ({ t, hands: [] });
    const frames = [...Array.from({ length: 40 }, (_, i) => blank(i / 15)), ...pack.frames.map((f) => ({ ...f, t: f.t + 40 / 15 })), blank(99)];
    expect(activeSpan(frames)).toEqual([40, 40 + pack.frames.length]);
    const seg = segmentByCount(frames, { ...opts(15), count: 5 });
    expect(seg.steps[0].start).toBeGreaterThanOrEqual(40);
    expect(seg.steps[4].end).toBeLessThanOrEqual(40 + pack.frames.length);
  });

  it('copes with too short or empty input', () => {
    expect(segmentByCount([], { ...opts(15), count: 5 }).steps).toEqual([]);
    const { pack } = expertFixture();
    const short = pack.frames.slice(0, 20);
    const seg = segmentByCount(short, { ...opts(15), count: 9 });
    for (const s of seg.steps) expect(s.end - s.start).toBeGreaterThanOrEqual(2);
  });
});

describe('X2: split at the author’s marks', () => {
  it('marks up to 0.6 s off a pause snap into it', () => {
    const { keys, stepEnds } = squareKnotScript();
    const seq = renderScript(keys, { fps: 15, aspect: FIXTURE_ASPECT, seed: 7, noise: 0.0015, tremor: 0.0008 });
    // the author taps a little late or early around each pause
    const mids = stepEnds.slice(0, -1).map((endKey) => (seq.keyTimes[endKey] + seq.keyTimes[endKey + 1]) / 2);
    const marks = mids.map((m, i) => Math.round((m + (i % 2 ? 0.55 : -0.55)) * 15));
    const seg = segmentAtMarks(seq.frames, marks, { fps: 15, aspect: FIXTURE_ASPECT });
    expect(seg.steps.length).toBe(5);
    stepEnds.slice(0, -1).forEach((endKey, k) => {
      const b = seg.steps[k + 1].start / 15;
      expect(b).toBeGreaterThan(seq.keyTimes[endKey] - 0.1);
      expect(b).toBeLessThan(seq.keyTimes[endKey + 1] + 0.1);
    });
  });

  it('random marks always give ordered steps of at least 2 frames', () => {
    const { pack } = expertFixture();
    let seed = 1;
    const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
    for (let trial = 0; trial < 200; trial++) {
      const marks = Array.from({ length: Math.floor(rnd() * 12) }, () => Math.floor(rnd() * pack.frames.length * 1.2) - 10);
      const cuts = rnd() < 0.3 ? [Math.floor(rnd() * pack.frames.length)] : [];
      const seg = segmentAtMarks(pack.frames, marks, { fps: 15, aspect: FIXTURE_ASPECT, cuts });
      for (let i = 0; i < seg.steps.length; i++) {
        expect(seg.steps[i].end - seg.steps[i].start).toBeGreaterThanOrEqual(2);
        expect(seg.steps[i].start).toBeGreaterThanOrEqual(0);
        expect(seg.steps[i].end).toBeLessThanOrEqual(pack.frames.length);
        if (i) expect(seg.steps[i].start).toBeGreaterThanOrEqual(seg.steps[i - 1].end);
      }
      for (const c of seg.cuts ?? []) expect(seg.steps.some((s) => s.start < c && s.end > c)).toBe(false);
    }
  });

  it('no marks: one step over the motion; a cut still splits it', () => {
    const { pack } = expertFixture();
    expect(segmentAtMarks(pack.frames, [], { fps: 15, aspect: FIXTURE_ASPECT }).steps.length).toBe(1);
    const cut = Math.round(pack.frames.length / 2);
    const seg = segmentAtMarks(pack.frames, [], { fps: 15, aspect: FIXTURE_ASPECT, cuts: [cut] });
    expect(seg.steps.map((s) => s.end)).toContain(cut);
  });
});

describe('auto (pauses) never spans a cut either', () => {
  it('splits a pause-detected step at a cut inside it', () => {
    const { pack } = expertFixture();
    const plain = segmentByPauses(pack.frames, { fps: 15, aspect: FIXTURE_ASPECT });
    const s = plain.steps[2];
    const cut = Math.round((s.start + s.end) / 2);
    const seg = segmentByPauses(pack.frames, { fps: 15, aspect: FIXTURE_ASPECT, cuts: [cut] });
    expect(seg.steps.length).toBe(plain.steps.length + 1);
    expect(seg.steps.some((x) => x.start < cut && x.end > cut)).toBe(false);
  });
});

describe('step quality', () => {
  it('reports hand coverage and motion per step', () => {
    const { pack } = expertFixture();
    const seg = segmentByPauses(pack.frames, { fps: 15, aspect: FIXTURE_ASPECT });
    const q = stepQuality(pack.frames, seg.steps[0], seg.energy);
    expect(q.both).toBe(1);
    expect(q.any).toBe(1);
    expect(q.motion).toBeGreaterThan(0.2);
    const oneHand = pack.frames.map((f) => ({ ...f, hands: f.hands.slice(0, 1) }));
    expect(stepQuality(oneHand, seg.steps[0]).both).toBe(0);
  });
});
