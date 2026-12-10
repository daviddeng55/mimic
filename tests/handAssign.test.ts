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

  it('does not lock in a swap: labels win when they keep disagreeing with continuity', () => {
    const s = new HandSideStabilizer();
    s.assign([hand('Right', 0.3), hand('Left', 0.7)]);
    // a flip accepted while the hands were close, then the hands move apart with correct labels
    s.assign([hand('Left', 0.49), hand('Right', 0.51)]);
    let out = s.assign([hand('Right', 0.45), hand('Left', 0.55)]);
    for (let i = 0; i < 10; i++) out = s.assign([hand('Right', 0.4 - i * 0.01), hand('Left', 0.6 + i * 0.01)]);
    expect(out.find((h) => h.side === 'Right')!.lm[0]).toBeLessThan(0.5);
  });

  it('keeps at most two hands', () => {
    const s = new HandSideStabilizer();
    expect(s.assign([hand('Right', 0.1), hand('Left', 0.5), hand('Left', 0.9, 0.2)])).toHaveLength(2);
    expect(s.assign([])).toHaveLength(0);
  });
});

import { SideConvention } from '../src/core/handAssign';

describe('SideConvention', () => {
  const obs = (rx: number, lx: number) => [
    { side: 'Right' as const, score: 1, lm: [rx, 0.5, 0] },
    { side: 'Left' as const, score: 1, lm: [lx, 0.5, 0] },
  ];
  it('keeps labels when the right hand is on the image left', () => {
    const c = new SideConvention();
    for (let i = 0; i < 30; i++) c.observe(obs(0.3, 0.7));
    expect(c.word('Left')).toBe('left');
  });
  it('swaps words when labels are consistently mirrored', () => {
    const c = new SideConvention();
    for (let i = 0; i < 10; i++) c.observe(obs(0.7, 0.3));
    expect(c.swapped).toBe(false); // not enough evidence yet
    for (let i = 0; i < 20; i++) c.observe(obs(0.7, 0.3));
    expect(c.word('Left')).toBe('right');
  });
});
