/**
 * The "mistakes" demo learner, closed loop through the real tracking + coach: each planned
 * mistake is named by the coach, the learner takes the tip, and the rep ends with every step
 * passed.
 */
import { describe, expect, it } from 'vitest';
import { expertFixture } from '../src/core/fixture';
import { HandedCoach } from '../src/core/handedCoach';
import { FAIL_BELOW } from '../src/core/instructor';
import { compactFrames } from '../src/core/skillpack';
import { HandTracking } from '../src/core/tracking';
import { DemoLearner } from '../src/sim/demoLearner';
import { EXPECTED } from '../eval/report';

const p = expertFixture().pack;
const pack = { ...p, frames: compactFrames(p.frames) };

describe('mistakes demo learner', () => {
  for (const seed of [3, 17, 101]) {
    it(`names each planned mistake, then the learner gets it right (seed ${seed})`, () => {
      const dl = new DemoLearner(seed);
      const planned = dl.plan.map((x) => x.kind);
      expect(planned.filter((k) => k !== 'right').length).toBeGreaterThanOrEqual(2);
      const coach = new HandedCoach(pack, { handedness: 'auto' });
      const tracking = new HandTracking();
      const named: (string | undefined)[] = planned.map(() => undefined);
      let t = 0;
      while (coach.state !== 'done' && t < 120) {
        const tr = tracking.process(dl.frame(t, coach.step, false), t, dl.camera.cam.aspect);
        const u = coach.push({ t, hands: tr.hands }, dl.camera.cam.aspect);
        for (const ev of u.events)
          if (ev.type === 'tip' && ev.tip.mistake && ev.tip.mistake !== 'refine') {
            named[ev.step] ??= ev.tip.mistake;
            dl.heard(ev.step);
          }
        t = dl.camera.nextFrame(t);
      }
      expect(coach.state).toBe('done');
      planned.forEach((k, i) => {
        if (k === 'right') expect(named[i]).toBeUndefined();
        else expect(named[i]).toBe(EXPECTED[k]);
      });
      // after taking the tips, every step passed
      for (const r of coach.results) expect(r.completed && r.score >= FAIL_BELOW).toBe(true);
      expect(t).toBeLessThan(60);
    });
  }
});
