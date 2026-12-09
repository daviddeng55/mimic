import { describe, expect, it } from 'vitest';
import { linearFit, repStats } from '../src/core/stats';
import type { Rep } from '../src/core/types';

const rep = (total: number, steps: number[] = [], completed = true): Rep => ({
  skillId: 's',
  skillName: 'S',
  createdAt: new Date().toISOString(),
  durationSec: 10,
  total,
  completed,
  steps: steps.map((score, index) => ({ index, label: `s${index}`, score, durationSec: 2, completed: true })),
  frames: [],
  source: 'demo',
});

describe('rep stats', () => {
  it('fits a line', () => {
    const f = linearFit([10, 20, 30, 40]);
    expect(f.slope).toBeCloseTo(10);
    expect(f.intercept).toBeCloseTo(10);
    expect(linearFit([5]).slope).toBe(0);
  });

  it('summarises improvement', () => {
    const s = repStats([rep(40, [30, 50]), rep(50, [40, 60]), rep(60), rep(70), rep(80, [90, 70], false), rep(90)]);
    expect(s.count).toBe(6);
    expect(s.completed).toBe(5);
    expect(s.best).toBe(90);
    expect(s.last).toBe(90);
    expect(s.delta).toBeCloseTo(80 - 50);
    expect(s.slope).toBeCloseTo(10);
    expect(s.stepMeans[0]).toBeCloseTo((30 + 40 + 90) / 3);
  });

  it('handles empty and single histories', () => {
    expect(repStats([]).count).toBe(0);
    expect(repStats([rep(55)]).delta).toBe(0);
  });
});
