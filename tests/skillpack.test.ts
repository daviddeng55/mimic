import { describe, expect, it } from 'vitest';
import { expertFixture } from '../src/core/fixture';
import { compactFrames, PackError, parsePack, stepDuration, stepFrames } from '../src/core/skillpack';

describe('skill pack', () => {
  const { pack } = expertFixture();

  it('round-trips through JSON', () => {
    const json = JSON.parse(JSON.stringify({ ...pack, frames: compactFrames(pack.frames) }));
    const p = parsePack(json);
    expect(p.steps.length).toBe(5);
    expect(p.frames.length).toBe(pack.frames.length);
    expect(p.frames[10].hands[0].lm[0]).toBeCloseTo(pack.frames[10].hands[0].lm[0], 3);
    expect(stepFrames(p, 0).length).toBe(p.steps[0].end - p.steps[0].start);
    expect(stepDuration(p, 0)).toBeGreaterThan(0.5);
  });

  it('rejects things that are not skill packs', () => {
    expect(() => parsePack(null)).toThrow(PackError);
    expect(() => parsePack({ format: 'nope' })).toThrow(/Not a Mimic/);
    expect(() => parsePack({ ...pack, version: 2 })).toThrow(/version/);
    expect(() => parsePack({ ...pack, steps: [] })).toThrow(/no steps/);
    expect(() => parsePack({ ...pack, frames: [] })).toThrow(/no frames/);
  });

  it('repairs out-of-range steps and drops malformed hands', () => {
    const bad = JSON.parse(JSON.stringify(pack));
    bad.steps = [{ start: -5, end: 9999, label: '' }, { start: 3, end: 4 }];
    bad.frames[0].hands.push({ side: 'Middle', lm: [1, 2] });
    const p = parsePack(bad);
    expect(p.steps).toHaveLength(1);
    expect(p.steps[0].start).toBe(0);
    expect(p.steps[0].end).toBe(p.frames.length);
    expect(p.steps[0].label).toBe('Step 1');
    expect(p.frames[0].hands.every((h) => h.side === 'Left' || h.side === 'Right')).toBe(true);
  });

  it('compacting keeps the JSON small', () => {
    const size = JSON.stringify(compactFrames(pack.frames)).length;
    expect(size / pack.frames.length).toBeLessThan(2000); // bytes per two-hand frame
  });
});
