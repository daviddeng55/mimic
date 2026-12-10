import { describe, expect, it } from 'vitest';
import { gaussian, mulberry32, renderHand, type HandPose } from '../src/core/fixture';
import { HandTracking, JitterMeter } from '../src/core/tracking';

const POSE: HandPose = { x: 0.6, y: 0.55, size: 0.12, yaw: 0, pitch: 0.1, roll: 0, curl: [0.3, 0.2, 0.2, 0.2, 0.2], spread: 1 };
const ASPECT = 4 / 3;

/** A still right hand with white landmark noise σ (image heights), 30 fps. */
function frames(sigma: number, n: number, seed = 7): number[][] {
  const r = mulberry32(seed);
  const base = renderHand(POSE, 'Right', ASPECT);
  return Array.from({ length: n }, () => base.map((v, i) => v + (i % 3 === 2 ? 0 : gaussian(r) * sigma * (i % 3 === 0 ? 1 / ASPECT : 1))));
}

/** Std-dev of the index fingertip x over the frames after the first second. */
function tipSpread(out: number[][]): number {
  const xs = out.slice(30).map((lm) => lm[8 * 3]);
  const m = xs.reduce((a, b) => a + b, 0) / xs.length;
  return Math.sqrt(xs.reduce((a, b) => a + (b - m) ** 2, 0) / xs.length);
}

function track(sigma: number, adaptive: boolean): { out: number[][]; jitter: number } {
  const tr = new HandTracking(adaptive ? {} : { jitterLo: 99, jitterHi: 100 });
  const out: number[][] = [];
  frames(sigma, 150).forEach((lm, i) => {
    const r = tr.process([{ side: 'Right', score: 0.95, lm }], i / 30, ASPECT);
    if (r.hands[0]) out.push([...r.hands[0].lm]);
  });
  return { out, jitter: tr.jitter };
}

describe('noisy camera', () => {
  it('measures jitter in palm widths, growing with the noise', () => {
    const lo = new JitterMeter();
    const hi = new JitterMeter();
    const palm = 0.12 * 0.9; // roughly the palm width of POSE in image heights
    for (const [m, s] of [[lo, 0.002], [hi, 0.006]] as const)
      for (const lm of frames(s, 60)) {
        const iso = lm.map((v, i) => (i % 3 === 0 ? v * ASPECT : v));
        m.push(iso, palm);
      }
    expect(lo.value).toBeGreaterThan(0);
    expect(hi.value / lo.value).toBeGreaterThan(2.4);
    expect(hi.value / lo.value).toBeLessThan(3.6);
  });

  it('smooths harder when the camera is noisy, and not when it is clean', () => {
    const noisyOn = track(0.012, true);
    const noisyOff = track(0.012, false);
    expect(noisyOn.jitter).toBeGreaterThan(0.25);
    expect(tipSpread(noisyOn.out)).toBeLessThan(0.75 * tipSpread(noisyOff.out));
    const cleanOn = track(0.0015, true);
    const cleanOff = track(0.0015, false);
    expect(cleanOn.jitter).toBeLessThan(0.15);
    expect(tipSpread(cleanOn.out)).toBeCloseTo(tipSpread(cleanOff.out), 6);
  });
});
