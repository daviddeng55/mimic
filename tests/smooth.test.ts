import { describe, expect, it } from 'vitest';
import { FIXTURE_ASPECT, renderScript, squareKnotScript } from '../src/core/fixture';
import { fillGaps, smoothFrames } from '../src/core/smooth';
import type { HandFrame } from '../src/core/types';

const lmAt = (v: number) => new Array(63).fill(v);

describe('fillGaps', () => {
  it('interpolates short gaps and leaves long ones', () => {
    const frames: HandFrame[] = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9].map((i) => ({
      t: i / 10,
      hands: [0, 3, 9].includes(i) || i === 4 ? [{ side: 'Left', score: 1, lm: lmAt(i) }] : [],
    }));
    const out = fillGaps(frames, 2);
    expect(out[1].hands[0].lm[0]).toBeCloseTo(1);
    expect(out[2].hands[0].lm[0]).toBeCloseTo(2);
    expect(out[5].hands.length).toBe(0); // gap of 4 > 2
    expect(frames[1].hands.length).toBe(0); // input untouched
  });
});

describe('smoothFrames', () => {
  it('reduces jitter relative to the clean signal', () => {
    const { keys } = squareKnotScript();
    const clean = renderScript(keys, { fps: 15, aspect: FIXTURE_ASPECT, seed: 3 }).frames;
    const noisy = renderScript(keys, { fps: 15, aspect: FIXTURE_ASPECT, seed: 3, noise: 0.004 }).frames;
    const err = (fr: HandFrame[]) => {
      let s = 0;
      let n = 0;
      fr.forEach((f, i) =>
        f.hands.forEach((h) => {
          const c = clean[i].hands.find((x) => x.side === h.side)!;
          h.lm.forEach((v, j) => {
            s += (v - c.lm[j]) ** 2;
            n++;
          });
        }),
      );
      return Math.sqrt(s / n);
    };
    expect(err(smoothFrames(noisy, 1))).toBeLessThan(err(noisy) * 0.8);
  });
});
