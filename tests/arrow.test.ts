import { describe, expect, it } from 'vitest';
import { tipArrow, tipTarget } from '../src/core/arrow';
import { expertFixture } from '../src/core/fixture';
import type { HandObs } from '../src/core/types';

const frame = expertFixture().pack.frames.find((f) => f.hands.length === 2)!;
const learner: HandObs[] = frame.hands.map((h) => ({ ...h, lm: [...h.lm] }));
/** the ghost: the same hands, with the left index fingertip moved right and down */
const ghost: HandObs[] = frame.hands.map((h) => {
  const lm = [...h.lm];
  if (h.side === 'Left') {
    lm[8 * 3] += 0.05;
    lm[8 * 3 + 1] += 0.03;
  }
  return { ...h, lm };
});

describe('correction arrow', () => {
  it('reads side and finger from posture tip keys', () => {
    expect(tipTarget({ key: 'curl-Left-1-more', text: '', severity: 2 })).toMatchObject({ side: 'Left', finger: 1 });
    expect(tipTarget({ key: 'turn-Right', text: '', severity: 2 })).toMatchObject({ side: 'Right', turn: true });
    expect(tipTarget({ key: 'grip-Left-close', text: '', severity: 2 })).toMatchObject({ side: 'Left', grip: true });
  });

  it('points from the learner fingertip to the ghost fingertip', () => {
    const a = tipArrow({ key: 'curl-Left-1-more', text: 'Bend your left index more.', severity: 2 }, learner, ghost)!;
    expect(a.kind).toBe('move');
    const L = learner.find((h) => h.side === 'Left')!;
    expect(a.from[0]).toBeCloseTo(L.lm[24], 6);
    expect(a.from[1]).toBeCloseTo(L.lm[25], 6);
    // towards the ghost's tip (+x, +y)
    expect(a.to[0]).toBeGreaterThan(a.from[0]);
    expect(a.to[1]).toBeGreaterThan(a.from[1]);
    expect(a.label).toBe('L INDEX');
  });

  it('turns a flipped palm and names the hand in the learner’s words', () => {
    const a = tipArrow({ key: 'palm-flipped:Right', text: '', severity: 2, mistake: 'palm-flipped', side: 'Right' }, learner, ghost, (s) => (s === 'Right' ? 'left' : 'right'))!;
    expect(a.kind).toBe('turn');
    expect(a.label).toBe('L TURN OVER');
    expect(a.radius).toBeGreaterThan(0);
  });

  it('a short correction still gets a readable arrow in the right direction', () => {
    const near = learner.map((h) => ({ ...h, lm: h.lm.map((v, i) => (i % 3 === 0 ? v + 0.001 : v)) }));
    const a = tipArrow({ key: 'x', text: '', severity: 2, mistake: 'hand-still', side: 'Right' }, learner, near)!;
    expect(a.to[0] - a.from[0]).toBeGreaterThan(0.01);
    expect(Math.abs(a.to[1] - a.from[1])).toBeLessThan(1e-6);
  });

  it('no hands, no arrow', () => {
    expect(tipArrow({ key: 'curl-Left-1-more', text: '', severity: 2 }, [], ghost)).toBeNull();
    expect(tipArrow({ key: 'off-track', text: '', severity: 2, mistake: 'off-track' }, learner, learner)).toBeNull();
  });
});
