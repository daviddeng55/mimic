/**
 * Camera-angle invariance (core/view.ts): the estimator learns a learner camera's roll and tilt
 * relative to the expert's from (learner frame, matched expert frame) pairs, and undoes it.
 */
import { describe, expect, it } from 'vitest';
import { expertFixture } from '../src/core/fixture';
import { frameDistance, frameFeatures } from '../src/core/features';
import { packAspect } from '../src/core/skillpack';
import { rotateFeatures, ViewEstimator } from '../src/core/view';
import { viewRotate } from '../src/sim/sim';
import type { HandFrame } from '../src/core/types';

const DEG = Math.PI / 180;
const pack = expertFixture().pack;
const aspect = packAspect(pack);
const frames = pack.frames.filter((f) => f.hands.length === 2).slice(0, 240);
const feats = frames.map((f) => frameFeatures(f, { aspect }));

/** the same frame seen by a camera turned by roll / tilt */
function turned(f: HandFrame, roll: number, tilt: number, yaw = 0): Float32Array {
  const hands = f.hands.map((h) => {
    const lm = Array.from(h.lm);
    viewRotate(lm, aspect, roll, tilt, yaw);
    return { ...h, lm };
  });
  return frameFeatures({ t: f.t, hands }, { aspect });
}

describe('view', () => {
  it('rotateFeatures undoes a camera roll exactly', () => {
    const roll = 18 * DEG;
    for (let i = 0; i < feats.length; i += 40) {
      const tf = turned(frames[i], roll, 0);
      expect(frameDistance(tf, feats[i])).toBeGreaterThan(0.05);
      expect(frameDistance(rotateFeatures(tf, -roll, 0, new Float32Array(tf.length)), feats[i])).toBeLessThan(1e-3);
    }
  });

  for (const [roll, tilt] of [
    [15, 0],
    [-20, 0],
    [0, 20],
    [10, -15],
  ]) {
    it(`learns a camera turned ${roll}° roll / ${tilt}° tilt`, () => {
      const v = new ViewEstimator();
      for (let i = 0; i < feats.length; i++) v.observe(turned(frames[i], roll * DEG, tilt * DEG), feats[i], i / 30);
      expect(Math.abs(v.roll / DEG + roll)).toBeLessThan(3);
      expect(Math.abs(v.tilt / DEG + tilt)).toBeLessThan(5);
    });
  }

  it('learns a camera turned 20° to the side (yaw)', () => {
    const v = new ViewEstimator();
    for (let i = 0; i < feats.length; i++) v.observe(turned(frames[i], 0, 0, 20 * DEG), feats[i], i / 30);
    expect(Math.abs(v.yaw / DEG + 20)).toBeLessThan(5);
    expect(Math.abs(v.roll / DEG)).toBeLessThan(3);
  });

  it('stays level for a level camera', () => {
    const v = new ViewEstimator();
    for (let i = 0; i < feats.length; i++) v.observe(feats[i], feats[i], i / 30);
    expect(v.roll).toBe(0);
    expect(v.tilt).toBe(0);
    expect(v.yaw).toBe(0);
  });

  it('a fit is cheap enough for live use', () => {
    const v = new ViewEstimator();
    for (let i = 0; i < 40; i++) v.observe(turned(frames[i * 5], 0.2, 0), feats[i * 5], i);
    const t0 = performance.now();
    for (let k = 0; k < 10; k++) v.fit();
    const ms = (performance.now() - t0) / 10;
    expect(ms).toBeLessThan(25);
    console.log(`view fit: ${ms.toFixed(2)} ms`);
  });
});
