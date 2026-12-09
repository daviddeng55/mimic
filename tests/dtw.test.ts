import { describe, expect, it } from 'vitest';
import { dtw, StreamingDTW } from '../src/core/dtw';

const abs = (a: number, b: number) => Math.abs(a - b);
const ramp = (n: number, f = (x: number) => x) => Array.from({ length: n }, (_, i) => f(i / (n - 1)));

describe('dtw', () => {
  it('identical sequences cost 0 along the diagonal', () => {
    const a = ramp(20, Math.sin);
    const r = dtw(a, a, abs, { path: true });
    expect(r.cost).toBe(0);
    expect(r.length).toBe(20);
    expect(r.path!.every(([i, j]) => i === j)).toBe(true);
  });

  it('absorbs time warping', () => {
    const a = ramp(30, (x) => Math.sin(3 * x));
    const b = ramp(60, (x) => Math.sin(3 * x * x)); // same shape, different speed profile
    const warped = dtw(a, b, abs).normalized;
    const naive = a.reduce((s, v, i) => s + abs(v, b[Math.round((i * 59) / 29)]), 0) / 30;
    expect(warped).toBeLessThan(0.02);
    expect(warped).toBeLessThan(naive / 3);
  });

  it('path is monotone and covers both ends', () => {
    const r = dtw(ramp(13), ramp(29), abs, { path: true });
    const p = r.path!;
    expect(p[0]).toEqual([0, 0]);
    expect(p[p.length - 1]).toEqual([12, 28]);
    for (let k = 1; k < p.length; k++) {
      expect(p[k][0] - p[k - 1][0]).toBeGreaterThanOrEqual(0);
      expect(p[k][1] - p[k - 1][1]).toBeGreaterThanOrEqual(0);
    }
  });

  it('a Sakoe-Chiba band never lowers the cost and still finds a path', () => {
    const a = ramp(40, (x) => Math.sin(5 * x));
    const b = ramp(25, (x) => Math.sin(5 * x + 0.3));
    const full = dtw(a, b, abs).cost;
    const banded = dtw(a, b, abs, { band: 0.1 }).cost;
    expect(Number.isFinite(banded)).toBe(true);
    expect(banded).toBeGreaterThanOrEqual(full - 1e-12);
  });

  it('handles empty input', () => {
    expect(dtw([], [1], abs).normalized).toBe(Infinity);
  });
});

describe('StreamingDTW', () => {
  const ref = ramp(30, (x) => Math.sin(Math.PI * x) * 2);

  it('tracks progress through the reference, ignoring an idle lead-in', () => {
    const s = new StreamingDTW(ref, abs);
    for (let i = 0; i < 20; i++) s.push(5); // something unrelated first (open begin)
    const user = ramp(60, (x) => Math.sin(Math.PI * x) * 2); // slower performance
    const prog: number[] = [];
    let last = s.push(user[0]);
    for (const u of user.slice(1)) {
      last = s.push(u);
      prog.push(last.progress);
    }
    expect(last.progress).toBeGreaterThan(0.95);
    expect(last.fullCost).toBeLessThan(0.05);
    // mid-way the learner is roughly mid-way
    expect(prog[29]).toBeGreaterThan(0.3);
    expect(prog[29]).toBeLessThan(0.7);
  });

  it('does not reach the end for a mismatching motion', () => {
    const s = new StreamingDTW(ref, abs);
    let st = s.push(-3);
    for (let i = 0; i < 60; i++) st = s.push(-3 + i * 0.01);
    expect(st.fullCost).toBeGreaterThan(2);
  });

  it('end cost matches batch DTW when the learner does exactly one take', () => {
    const user = ramp(45, (x) => Math.sin(Math.PI * x) * 2 + 0.05);
    const s = new StreamingDTW(ref, abs);
    let st = s.push(user[0]);
    for (const u of user.slice(1)) st = s.push(u);
    const batch = dtw(user, ref, abs).normalized;
    expect(st.fullCost).toBeLessThanOrEqual(batch + 0.02);
  });
});
