import { describe, expect, it } from 'vitest';
import { frameFeatures } from '../src/core/features';
import { renderHand, type HandPose } from '../src/core/fixture';
import { bestTip, diagnose } from '../src/core/tips';
import type { HandFrame } from '../src/core/types';

const A = 16 / 9;
const pose = (o: Partial<HandPose> = {}): HandPose => ({ x: 0.7, y: 0.5, size: 0.12, yaw: 0, pitch: 0.4, roll: 0.2, curl: [0.4, 0.5, 0.6, 0.6, 0.7], spread: 1, ...o });
const scene = (r: Partial<HandPose>, l: Partial<HandPose>, drop?: 'Left' | 'Right'): Float32Array => {
  const f: HandFrame = {
    t: 0,
    hands: [
      { side: 'Right' as const, score: 1, lm: renderHand(pose({ x: 0.7, ...r }), 'Right', A) },
      { side: 'Left' as const, score: 1, lm: renderHand(pose({ x: 1.1, ...l }), 'Left', A) },
    ].filter((h) => h.side !== drop),
  };
  return frameFeatures(f, { aspect: A });
};

describe('tips', () => {
  const expert = scene({}, {});

  it('says nothing when the poses match', () => {
    expect(bestTip(scene({}, {}), expert)).toBeNull();
  });

  it('asks to show a missing hand', () => {
    expect(bestTip(scene({}, {}, 'Left'), expert)!.text).toBe('Keep your left hand in view.');
  });

  it('asks to close a hand that is open', () => {
    const t = bestTip(scene({}, { curl: [0, 0, 0, 0, 0] }), expert)!;
    expect(t.text).toBe('Close your left hand more.');
  });

  it('asks to open a fist', () => {
    expect(bestTip(scene({ curl: [1, 1, 1, 1, 1] }, {}), expert)!.text).toBe('Open your right hand a little.');
  });

  it('names a single finger', () => {
    const t = bestTip(scene({ curl: [0.4, 0.5, 0.6, 0.6, 0.0] }, {}), expert)!;
    expect(t.text).toBe('Bend your right pinky more.');
  });

  it('asks to bring hands closer or further apart', () => {
    expect(bestTip(scene({ x: 0.3 }, { x: 1.5 }), expert)!.text).toBe('Bring your hands closer together.');
    expect(bestTip(scene({ x: 0.85 }, { x: 0.95 }), scene({ x: 0.3 }, { x: 1.5 }))!.text).toBe('Move your hands further apart.');
  });

  it('asks to raise the lower hand', () => {
    const t = diagnose(scene({ y: 0.75 }, {}), expert).find((d) => d.key.startsWith('raise'))!;
    expect(t.text).toBe('Raise your right hand a bit.');
  });

  it('notices a turned wrist', () => {
    const t = diagnose(scene({ yaw: 1.6 }, {}), expert);
    expect(t.some((d) => d.key === 'turn-Right')).toBe(true);
  });

  it('uses the supplied side words (mirrored labels)', () => {
    const t = bestTip(scene({}, {}, 'Left'), expert, { sideWord: (s) => (s === 'Left' ? 'right' : 'left') })!;
    expect(t.text).toBe('Keep your right hand in view.');
  });

  it('avoids repeating the previous tip when an alternative is close', () => {
    // both hands equally far off, in opposite directions
    const user = scene({ curl: [0.4, 0.85, 0.95, 0.95, 1] }, { curl: [0.4, 0.15, 0.25, 0.25, 0.35] });
    const all = diagnose(user, expert).filter((d) => d.key.startsWith('grip'));
    expect(all).toHaveLength(2);
    const first = bestTip(user, expert)!;
    const second = bestTip(user, expert, {}, first.key)!;
    expect(second.key).not.toBe(first.key);
  });
});
