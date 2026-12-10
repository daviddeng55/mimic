/**
 * Never grade on bad tracking: frames where a hand the step needs is missing (beyond the short
 * hold) or detected with low confidence are not matched, scored or diagnosed.
 */
import { describe, expect, it } from 'vitest';
import { CoachEngine } from '../src/core/coachEngine';
import { expertFixture, learnerFixture } from '../src/core/fixture';
import type { HandFrame } from '../src/core/types';

const pack = expertFixture().pack;
/** learnerFixture renders at 4:3 */
const ASPECT = 4 / 3;

function run(frames: HandFrame[], aspect: number) {
  const e = new CoachEngine(pack);
  const ups = frames.map((f) => e.push(f, aspect));
  return { e, ups };
}

describe('grading gate', () => {
  const seq = learnerFixture('good', 5);
  const frames = seq.frames;

  it('a good rep is graded throughout and completes', () => {
    const { e, ups } = run(frames, ASPECT);
    expect(e.state).toBe('done');
    expect(ups.filter((u) => u.graded === false).length).toBe(0);
  });

  it('frames with a needed hand missing are not graded, and the step does not advance on them', () => {
    // from 1 s in, the left hand vanishes for 2 s
    const t0 = frames.find((f) => f.hands.length === 2)!.t + 1;
    const cut = frames.map((f) => (f.t >= t0 && f.t < t0 + 2 ? { ...f, hands: f.hands.filter((h) => h.side !== 'Left') } : f));
    const e = new CoachEngine(pack);
    let ungraded = 0;
    let stepDuring = -1;
    let advanced = false;
    for (const f of cut) {
      const u = e.push(f, ASPECT);
      const inGap = f.t >= t0 + 0.5 && f.t < t0 + 2;
      if (inGap) {
        if (u.graded === false) ungraded++;
        if (stepDuring < 0) stepDuring = u.step;
        else if (u.step !== stepDuring) advanced = true;
        expect(u.events.some((ev) => ev.type === 'step-complete')).toBe(false);
        expect(Number.isNaN(u.live)).toBe(true);
      }
    }
    expect(ungraded).toBeGreaterThan(20);
    expect(advanced).toBe(false);
  });

  it('low-confidence detections are not graded', () => {
    const low = frames.map((f) => ({ ...f, hands: f.hands.map((h) => ({ ...h, score: 0.4 })) }));
    const { e, ups } = run(low.slice(0, 120), ASPECT);
    expect(e.results.length).toBe(0);
    expect(ups.slice(10).every((u) => u.graded === false || u.events.some((ev) => ev.type === 'rep-start'))).toBe(true);
  });
});
