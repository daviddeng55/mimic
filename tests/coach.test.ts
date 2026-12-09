import { describe, expect, it } from 'vitest';
import { CoachEngine, type CoachEvent } from '../src/core/coachEngine';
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
});
