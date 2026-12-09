import { describe, expect, it } from 'vitest';
import { OneEuro } from '../src/core/oneEuro';
import { learnerFixture } from '../src/core/fixture';

describe('OneEuro', () => {
  it('passes a constant through and settles on a step', () => {
    const f = new OneEuro(1);
    const v = [2];
    for (let i = 0; i < 5; i++) {
      v[0] = 2;
      f.filter(v, i / 30);
    }
    expect(v[0]).toBeCloseTo(2);
    let x = [0];
    for (let i = 5; i < 60; i++) {
      x = [1];
      f.filter(x, i / 30);
    }
    expect(x[0]).toBeCloseTo(1, 2);
  });

  it('reduces landmark error on a jittery moving learner (defaults are not laggy)', () => {
    const clean = learnerFixture('good', 4, { noise: 0, tremor: 0 }).frames;
    const noisy = learnerFixture('good', 4, { noise: 0.006, tremor: 0 }).frames;
    const filters = { Left: new OneEuro(63), Right: new OneEuro(63) };
    let raw = 0;
    let filt = 0;
    noisy.forEach((fr, i) =>
      fr.hands.forEach((h) => {
        const lm = h.lm.slice();
        filters[h.side].filter(lm, fr.t);
        const c = clean[i].hands.find((x) => x.side === h.side)!;
        for (let j = 0; j < 63; j++) {
          if (j % 3 === 2) continue;
          raw += (h.lm[j] - c.lm[j]) ** 2;
          filt += (lm[j] - c.lm[j]) ** 2;
        }
      }),
    );
    expect(Math.sqrt(filt)).toBeLessThan(Math.sqrt(raw) * 0.8);
  });
});
