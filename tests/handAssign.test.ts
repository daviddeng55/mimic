import { describe, expect, it } from 'vitest';
import { HandSideStabilizer, type RawHand } from '../src/core/handAssign';

const hand = (side: 'Left' | 'Right', x: number, score = 0.9): RawHand => ({ side, score, lm: [x, 0.5, 0, ...new Array(60).fill(0)] });

describe('HandSideStabilizer', () => {
  it('passes through consistent labels', () => {
    const s = new HandSideStabilizer();
    const out = s.assign([hand('Right', 0.3), hand('Left', 0.7)]);
    expect(out.find((h) => h.side === 'Right')!.lm[0]).toBe(0.3);
  });

  it('fixes duplicate labels using continuity', () => {
    const s = new HandSideStabilizer();
    s.assign([hand('Right', 0.3), hand('Left', 0.7)]);
    const out = s.assign([hand('Right', 0.31, 0.95), hand('Right', 0.69, 0.9)]);
    expect(out.find((h) => h.side === 'Left')!.lm[0]).toBe(0.69);
    expect(out.find((h) => h.side === 'Right')!.lm[0]).toBe(0.31);
  });

  it('fixes a one-frame label flip of a single hand', () => {
    const s = new HandSideStabilizer();
    s.assign([hand('Right', 0.3), hand('Left', 0.7)]);
    const out = s.assign([hand('Right', 0.71)]);
    expect(out[0].side).toBe('Left');
  });

  it('swaps both labels when continuity clearly disagrees', () => {
    const s = new HandSideStabilizer();
    s.assign([hand('Right', 0.3), hand('Left', 0.7)]);
    const out = s.assign([hand('Left', 0.3), hand('Right', 0.7)]);
    expect(out.find((h) => h.side === 'Right')!.lm[0]).toBe(0.3);
  });

  it('keeps at most two hands', () => {
    const s = new HandSideStabilizer();
    expect(s.assign([hand('Right', 0.1), hand('Left', 0.5), hand('Left', 0.9, 0.2)])).toHaveLength(2);
    expect(s.assign([])).toHaveLength(0);
  });
});
