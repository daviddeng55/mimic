import { describe, expect, it } from 'vitest';
import { backgroundChange, CutDetector, findCuts, handMask, THUMB_H, THUMB_W, toLuma } from '../src/core/cuts';
import { mulberry32 } from '../src/core/fixture';
import type { HandObs } from '../src/core/types';

const P = THUMB_W * THUMB_H;

/** A textured "room": a gradient plus noise, different per scene. */
function scene(seed: number): Uint8Array {
  // furniture: 8 × 9-pixel blocks of random tone, plus sensor noise
  const r = mulberry32(seed);
  const blocks = Array.from({ length: 6 * 3 }, () => 30 + r() * 190);
  const g = new Uint8Array(P);
  for (let y = 0; y < THUMB_H; y++)
    for (let x = 0; x < THUMB_W; x++) g[y * THUMB_W + x] = Math.max(0, Math.min(255, Math.round(blocks[Math.floor(y / 9) * 6 + Math.floor(x / 8)] + (r() - 0.5) * 12)));
  return g;
}

/** A bright hand-sized blob at (cx, cy) (fractions of the frame) on top of a scene. */
function withBlob(bg: Uint8Array, cx: number, cy: number, rw = 0.16, rh = 0.3): Uint8Array {
  const g = bg.slice();
  for (let y = 0; y < THUMB_H; y++)
    for (let x = 0; x < THUMB_W; x++) if (Math.abs(x / THUMB_W - cx) < rw / 2 && Math.abs(y / THUMB_H - cy) < rh / 2) g[y * THUMB_W + x] = 235;
  return g;
}

/** A fake hand whose landmarks fill the blob's box. */
function handAt(cx: number, cy: number, rw = 0.16, rh = 0.3): HandObs {
  const lm: number[] = [];
  for (let j = 0; j < 21; j++) lm.push(cx + (((j * 7) % 21) / 20 - 0.5) * rw * 0.8, cy + ((j % 5) / 4 - 0.5) * rh * 0.8, 0);
  return { side: 'Right', score: 1, lm };
}

function blend(a: Uint8Array, b: Uint8Array, u: number): Uint8Array {
  const g = new Uint8Array(P);
  for (let i = 0; i < P; i++) g[i] = Math.round(a[i] * (1 - u) + b[i] * u);
  return g;
}

function run(frames: { thumb: Uint8Array; hands: HandObs[] }[], fps = 15): { scores: Float32Array; cuts: number[] } {
  const det = new CutDetector({ fps });
  for (const f of frames) det.push(f.thumb, f.hands);
  const scores = det.scores();
  return { scores, cuts: findCuts(scores, { fps }) };
}

describe('X3: scene cuts', () => {
  it('backgroundChange: 0 for the same image, large for a different scene, NaN when hands cover most of it', () => {
    const a = scene(1);
    expect(backgroundChange(a, a)).toBe(0);
    expect(backgroundChange(a, scene(3))).toBeGreaterThan(40);
    const all = new Uint8Array(P).fill(1);
    expect(backgroundChange(a, scene(3), all)).toBeNaN();
  });

  it('a hand moving fast across a still room is not a cut', () => {
    const bg = scene(2);
    const frames = Array.from({ length: 90 }, (_, i) => {
      const cx = 0.2 + 0.6 * Math.abs(Math.sin(i / 6));
      const cy = 0.5 + 0.2 * Math.sin(i / 4);
      return { thumb: withBlob(bg, cx, cy), hands: [handAt(cx, cy)] };
    });
    const { scores, cuts } = run(frames);
    expect(cuts).toEqual([]);
    expect(Math.max(...Array.from(scores).filter(Number.isFinite))).toBeLessThan(6);
  });

  it('a big blob that is not masked (no landmarks) still does not move the median', () => {
    const bg = scene(4);
    const frames = Array.from({ length: 60 }, (_, i) => ({ thumb: withBlob(bg, 0.2 + 0.01 * i, 0.5, 0.3, 0.6), hands: [] }));
    expect(run(frames).cuts).toEqual([]);
  });

  it('finds a hard cut within a frame', () => {
    const a = scene(5);
    const b = scene(9);
    const frames = Array.from({ length: 80 }, (_, i) => ({ thumb: withBlob(i < 40 ? a : b, 0.5, 0.5), hands: [handAt(0.5, 0.5)] }));
    const { cuts } = run(frames);
    expect(cuts.length).toBe(1);
    expect(Math.abs(cuts[0] - 40)).toBeLessThanOrEqual(1);
  });

  it('finds a one-second dissolve once, near its middle', () => {
    const a = scene(6);
    const b = scene(11);
    const frames = Array.from({ length: 90 }, (_, i) => {
      const u = Math.max(0, Math.min(1, (i - 40) / 15));
      return { thumb: blend(a, b, u), hands: [] };
    });
    const { cuts } = run(frames);
    expect(cuts.length).toBe(1);
    expect(cuts[0]).toBeGreaterThanOrEqual(42);
    expect(cuts[0]).toBeLessThanOrEqual(53);
  });

  it('finds a fade to black', () => {
    const a = scene(7);
    const black = new Uint8Array(P);
    const frames = Array.from({ length: 60 }, (_, i) => ({ thumb: blend(a, black, Math.max(0, Math.min(1, (i - 30) / 8))), hands: [] }));
    expect(run(frames).cuts.length).toBe(1);
  });

  it('merges runs less than half a second apart and keeps separate cuts apart', () => {
    const s = new Float32Array(120);
    s[20] = s[21] = 20;
    s[25] = 30; // 4 frames later: same transition
    s[80] = 15;
    expect(findCuts(s, { fps: 15 })).toEqual([25, 80]);
  });

  it('handMask covers the hand box with a margin and nothing else', () => {
    const m = handMask([handAt(0.5, 0.5, 0.2, 0.4)]);
    const at = (x: number, y: number) => m[Math.floor(y * THUMB_H) * THUMB_W + Math.floor(x * THUMB_W)];
    expect(at(0.5, 0.5)).toBe(1);
    expect(at(0.05, 0.05)).toBe(0);
    expect(at(0.95, 0.95)).toBe(0);
  });

  it('toLuma weights green most', () => {
    const g = toLuma([0, 255, 0, 255, 255, 0, 0, 255]);
    expect(g[0]).toBeGreaterThan(g[1]);
  });
});
