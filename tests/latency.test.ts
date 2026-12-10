import { describe, expect, it } from 'vitest';
import { LatencyMeter } from '../src/core/latency';

describe('LatencyMeter', () => {
  it('reports percentiles, mean, max and last', () => {
    const m = new LatencyMeter(1000);
    for (let i = 1; i <= 100; i++) m.add(i);
    const s = m.stats();
    expect(s.n).toBe(100);
    expect(s.p50).toBe(50);
    expect(s.p95).toBe(95);
    expect(s.max).toBe(100);
    expect(s.mean).toBeCloseTo(50.5);
    expect(s.last).toBe(100);
  });

  it('keeps only the most recent `capacity` samples', () => {
    const m = new LatencyMeter(10);
    for (let i = 0; i < 25; i++) m.add(i < 15 ? 1000 : 5);
    const s = m.stats();
    expect(s.n).toBe(10);
    expect(s.max).toBe(5);
  });

  it('ignores NaN, Infinity and negative samples; empty stats are NaN', () => {
    const m = new LatencyMeter(4);
    expect(Number.isNaN(m.stats().p50)).toBe(true);
    m.add(NaN);
    m.add(Infinity);
    m.add(-3);
    expect(m.count).toBe(0);
    m.add(7);
    expect(m.stats()).toMatchObject({ n: 1, p50: 7, p95: 7, max: 7, last: 7 });
    m.reset();
    expect(m.count).toBe(0);
  });
});
