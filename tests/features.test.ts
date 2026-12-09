import { describe, expect, it } from 'vitest';
import { FEAT_DIM, OFF_MASK, frameDistance, frameFeatures, meanFeatures, palmSize, toIsotropic } from '../src/core/features';
import { renderHand, type HandPose } from '../src/core/fixture';
import type { HandFrame } from '../src/core/types';

const pose = (o: Partial<HandPose> = {}): HandPose => ({ x: 0.8, y: 0.5, size: 0.12, yaw: 0, pitch: 0.3, roll: 0.2, curl: [0.3, 0.4, 0.5, 0.5, 0.6], spread: 1, ...o });
const frame = (p: HandPose, side: 'Left' | 'Right' = 'Right', aspect = 16 / 9): HandFrame => ({ t: 0, hands: [{ side, score: 1, lm: renderHand(p, side, aspect) }] });
const two = (r: HandPose, l: HandPose, aspect = 16 / 9): HandFrame => ({
  t: 0,
  hands: [
    { side: 'Right', score: 1, lm: renderHand(r, 'Right', aspect) },
    { side: 'Left', score: 1, lm: renderHand(l, 'Left', aspect) },
  ],
});

describe('features', () => {
  it('has a fixed size and presence mask', () => {
    const f = frameFeatures(frame(pose()), { aspect: 16 / 9 });
    expect(f.length).toBe(FEAT_DIM);
    expect(f[OFF_MASK]).toBe(0);
    expect(f[OFF_MASK + 1]).toBe(1);
  });

  it('is invariant to translation and hand size', () => {
    const a = frameFeatures(frame(pose()), { aspect: 16 / 9 });
    const b = frameFeatures(frame(pose({ x: 1.2, y: 0.3, size: 0.2 })), { aspect: 16 / 9 });
    expect(frameDistance(a, b)).toBeLessThan(1e-4);
  });

  it('is invariant to the image aspect ratio', () => {
    const a = frameFeatures(frame(pose({ x: 0.6 }), 'Right', 16 / 9), { aspect: 16 / 9 });
    const b = frameFeatures(frame(pose({ x: 0.6 }), 'Right', 4 / 3), { aspect: 4 / 3 });
    expect(frameDistance(a, b)).toBeLessThan(1e-4);
  });

  it('two-hand features are invariant to moving and scaling the whole scene', () => {
    const a = frameFeatures(two(pose({ x: 0.6 }), pose({ x: 1.1 })), { aspect: 16 / 9 });
    const b = frameFeatures(two(pose({ x: 0.5, y: 0.6, size: 0.18 }), pose({ x: 0.5 + 0.5 * 1.5, y: 0.6, size: 0.18 })), { aspect: 16 / 9 });
    expect(frameDistance(a, b)).toBeLessThan(1e-3);
  });

  it('a pov view is a 180° turn of a facing view', () => {
    const lm = renderHand(pose(), 'Right', 1);
    const facing = toIsotropic(lm, 1, 'facing');
    const pov = toIsotropic(lm, 1, 'pov');
    expect(pov[3]).toBeCloseTo(-facing[3]);
    expect(pov[4]).toBeCloseTo(facing[4]);
    expect(palmSize(pov)).toBeCloseTo(palmSize(facing));
  });

  it('distance grows with finger curl difference', () => {
    const base = frameFeatures(frame(pose()), { aspect: 16 / 9 });
    let prev = 0;
    for (const c of [0.5, 0.65, 0.8, 1]) {
      const f = frameFeatures(frame(pose({ curl: [0.3, c, c, c, c] })), { aspect: 16 / 9 });
      const d = frameDistance(base, f);
      expect(d).toBeGreaterThan(prev);
      prev = d;
    }
  });

  it('penalises a hand the learner hides, not one the expert hides', () => {
    const both = frameFeatures(two(pose({ x: 0.6 }), pose({ x: 1.1 })), { aspect: 16 / 9 });
    const one = frameFeatures(frame(pose({ x: 0.6 })), { aspect: 16 / 9 });
    // learner = one hand, expert = both: the learner is missing a hand
    expect(frameDistance(one, both)).toBeGreaterThan(0.4);
    // learner = both, expert = one (other hand occluded in the video): unknown, not wrong
    expect(frameDistance(both, one)).toBeLessThan(1e-4);
    const none = frameFeatures({ t: 0, hands: [] }, { aspect: 1 });
    expect(frameDistance(none, none)).toBe(0);
    // an empty expert frame is neutral, not free
    expect(frameDistance(both, none)).toBeCloseTo(0.3);
  });

  it('meanFeatures averages hands only where present', () => {
    const a = frameFeatures(frame(pose()), { aspect: 16 / 9 });
    const none = frameFeatures({ t: 0, hands: [] }, { aspect: 1 });
    const m = meanFeatures([a, none]);
    expect(m[OFF_MASK + 1]).toBe(0.5);
    expect(m[75]).toBeCloseTo(a[75]);
  });
});
