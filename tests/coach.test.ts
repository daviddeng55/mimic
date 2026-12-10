import { describe, expect, it } from 'vitest';
import { CoachEngine, type CoachConfig, type CoachEvent } from '../src/core/coachEngine';
import { expertFixture, learnerFixture, renderScript, squareKnotScript } from '../src/core/fixture';
import type { HandFrame } from '../src/core/types';

const { pack } = expertFixture();

function run(frames: HandFrame[], aspect = 4 / 3, holdSec = 15) {
  const e = new CoachEngine(pack);
  const events: CoachEvent[] = [];
  let ghostOk = true;
  const feed = (f: HandFrame) => {
    const u = e.push(f, aspect);
    events.push(...u.events);
    const s = pack.steps[u.step];
    if (u.ghostFrame < s.start || u.ghostFrame >= s.end) ghostOk = false;
  };
  frames.forEach(feed);
  // the learner then holds still until the engine finishes or times out
  const last = frames[frames.length - 1];
  for (let t = last.t; e.state !== 'done' && t < last.t + holdSec * 5; t += 1 / 30) feed({ t, hands: last.hands });
  return { e, events, ghostOk };
}

describe('S4: CoachEngine', () => {
  for (const seed of [1, 2, 3]) {
    it(`a correct performance completes every step with high scores (seed ${seed})`, () => {
      const { e, events, ghostOk } = run(learnerFixture('good', seed).frames);
      expect(e.state).toBe('done');
      expect(e.results).toHaveLength(pack.steps.length);
      expect(e.results.every((r) => r.completed)).toBe(true);
      expect(Math.min(...e.results.map((r) => r.score))).toBeGreaterThanOrEqual(70);
      expect(e.total()).toBeGreaterThanOrEqual(80);
      expect(events.filter((x) => x.type === 'rep-complete')).toHaveLength(1);
      expect(events[0].type).toBe('rep-start');
      expect(ghostOk).toBe(true);
    });
  }

  it('steps finish in order and in roughly the right places', () => {
    const l = learnerFixture('good', 4);
    const { e } = run(l.frames);
    const { stepEnds } = squareKnotScript();
    let acc = 0;
    e.results.forEach((r, i) => {
      acc += r.durationSec;
      // the step completes near the time the learner reaches that step's final keyframe
      const truth = l.keyTimes[stepEnds[i]] - (l.frames.find((f) => f.hands.length)?.t ?? 0);
      expect(Math.abs(acc + 0.1 - truth)).toBeLessThan(1.5);
    });
  });

  it('a wrong motion scores low and does not complete steps', () => {
    const { e } = run(learnerFixture('wrong', 1).frames, 4 / 3, 80);
    expect(e.total()).toBeLessThanOrEqual(40);
    expect(e.results.filter((r) => r.completed).length).toBeLessThanOrEqual(1);
  });

  it('a sloppy performance scores lower than a good one', () => {
    const good = run(learnerFixture('good', 5).frames).e.total();
    const sloppy = run(learnerFixture('sloppy', 5).frames, 4 / 3, 80).e.total();
    expect(sloppy).toBeLessThan(good);
  });

  it('the granny-knot steps (3–4) score below the correct ones', () => {
    const good = run(learnerFixture('good', 6).frames).e.results;
    const granny = run(learnerFixture('granny', 6).frames, 4 / 3, 80).e.results;
    const s = (rs: typeof good, i: number) => rs.find((r) => r.index === i)?.score ?? 0;
    expect(s(granny, 2) + s(granny, 3)).toBeLessThan(s(good, 2) + s(good, 3) - 20);
  });

  it('waits for hands before starting the rep', () => {
    const e = new CoachEngine(pack);
    for (let i = 0; i < 30; i++) expect(e.push({ t: i / 30, hands: [] }, 4 / 3).events).toEqual([]);
    expect(e.state).toBe('waiting');
  });

  it('skip records an incomplete step and advances; reset starts over', () => {
    const e = new CoachEngine(pack);
    const ev = e.skip();
    expect(ev[0].type).toBe('step-timeout');
    expect(e.step).toBe(1);
    expect(e.results[0].completed).toBe(false);
    e.reset();
    expect(e.step).toBe(0);
    expect(e.results).toHaveLength(0);
    expect(e.state).toBe('waiting');
  });

  it('offers a spoken-style tip when the learner keeps one hand open', () => {
    const { keys } = squareKnotScript();
    const OPEN = [0, 0, 0, 0, 0] as [number, number, number, number, number];
    const bad = keys.map((k) => ({ ...k, pose: { ...k.pose, L: k.pose.L ? { ...k.pose.L, curl: OPEN, spread: 1.4 } : null } }));
    const frames = renderScript(bad, { fps: 30, aspect: 4 / 3, seed: 2, noise: 0.002 }).frames;
    const { events } = run(frames, 4 / 3, 20);
    const tips = events.filter((x): x is Extract<CoachEvent, { type: 'tip' }> => x.type === 'tip');
    expect(tips.length).toBeGreaterThan(0);
    expect(tips.some((t) => /left/.test(t.tip.text) && /(Close|Bend)/.test(t.tip.text))).toBe(true);
  });

  it('is robust to hands dropping out for a few frames (occlusion)', () => {
    const clean = run(learnerFixture('good', 3).frames).e.total();
    const dropped = run(learnerFixture('good', 3, { dropout: 0.2 }).frames).e.total();
    expect(Math.abs(clean - dropped)).toBeLessThan(3);
  });

  it('does not time a step out while the learner is out of view', () => {
    const e = new CoachEngine(pack);
    const first = learnerFixture('good', 1).frames[0];
    for (let i = 0; i < 10; i++) e.push({ t: i / 30, hands: first.hands }, 4 / 3);
    expect(e.state).toBe('active');
    for (let t = 0.4; t < 60; t += 1 / 30) e.push({ t, hands: [] }, 4 / 3);
    expect(e.results).toHaveLength(0);
    expect(e.step).toBe(0);
  });

  it('times out a step after enough in-view time without progress', () => {
    const e = new CoachEngine(pack);
    const wrong = learnerFixture('wrong', 1).frames;
    let ev: CoachEvent[] = [];
    for (let i = 0; i < 30 * 14; i++) ev = ev.concat(e.push({ t: i / 30, hands: wrong[i % 60].hands }, 4 / 3).events);
    expect(ev.some((x) => x.type === 'step-timeout')).toBe(true);
  });

  it('heading for the next step instead of this one does not complete this one', () => {
    // From step 1's start the learner goes straight to step 2's first pose and holds it. No
    // frame of step 1 explains that pose better than step 1's last, so progress alone says
    // "at the end", and the mean cost along the path is diluted by the good start; the step
    // must also end on a pose that matches its end.
    const { keys } = squareKnotScript();
    const skip = [keys[0], keys[1], keys[5], { ...keys[5], dur: 3, hold: true }];
    const completes = (cfg: Partial<CoachConfig>, seed: number) => {
      const e = new CoachEngine(pack, cfg);
      const ev: CoachEvent[] = [];
      const opts = { fps: 30, aspect: 4 / 3, seed, noise: 0.003, poseError: 0.25, timeWarp: 0.35, offset: [0.05, 0.04] as [number, number], scale: 1.15 };
      for (const f of renderScript(skip, opts).frames) ev.push(...e.push(f, 4 / 3).events);
      return ev.some((x) => x.type === 'step-complete');
    };
    const seeds = [1, 2, 3, 4, 5];
    expect(seeds.some((s) => completes({ endScore: 0 }, s))).toBe(true); // without the end-pose check
    expect(seeds.some((s) => completes({}, s))).toBe(false);
  });

  it('a learner who just holds the start pose never completes a step', () => {
    const e = new CoachEngine(pack);
    const first = learnerFixture('good', 2).frames[0];
    const ev: CoachEvent[] = [];
    for (let t = 0; t < 20; t += 1 / 30) ev.push(...e.push({ t, hands: first.hands }, 4 / 3).events);
    expect(ev.some((x) => x.type === 'step-complete')).toBe(false);
  });
});

import { mirrorFrames, mirrorPack } from '../src/core/skillpack';

describe('left-handed mode (mirrored expert)', () => {
  it('mirroring twice is the identity', () => {
    const f = pack.frames.slice(0, 5);
    expect(mirrorFrames(mirrorFrames(f))).toEqual(f.map((x) => ({ t: x.t, hands: x.hands.map((h) => ({ ...h, lm: h.lm.map((v, j) => (j % 3 === 0 ? 1 - (1 - v) : v)) })) })));
  });

  it('a mirror-image performance scores high only against the mirrored pack', () => {
    const lefty = mirrorFrames(learnerFixture('good', 7).frames);
    const feed = (p: typeof pack) => {
      const e = new CoachEngine(p);
      lefty.forEach((f) => e.push(f, 4 / 3));
      const last = lefty[lefty.length - 1];
      for (let t = last.t; e.state !== 'done' && t < last.t + 80; t += 1 / 30) e.push({ t, hands: last.hands }, 4 / 3);
      return e.total();
    };
    const mirrored = feed(mirrorPack(pack));
    const plain = feed(pack);
    expect(mirrored).toBeGreaterThanOrEqual(80);
    expect(plain).toBeLessThan(mirrored - 25);
  });
});

describe('expert occlusion', () => {
  it('a good learner is not penalised for hands the expert video lost', () => {
    // knock the left hand out of the expert recording for 1 s out of every 3 s
    const occluded = { ...pack, frames: pack.frames.map((f) => (f.t % 3 < 1 ? { ...f, hands: f.hands.filter((h) => h.side !== 'Left') } : f)) };
    const lf = learnerFixture('good', 8).frames;
    const score = (p: typeof pack) => {
      const e = new CoachEngine(p);
      lf.forEach((f) => e.push(f, 4 / 3));
      const last = lf[lf.length - 1];
      for (let t = last.t; e.state !== 'done' && t < last.t + 60; t += 1 / 30) e.push({ t, hands: last.hands }, 4 / 3);
      return e.total();
    };
    expect(score(occluded)).toBeGreaterThan(score(pack) - 5);
  });
});

