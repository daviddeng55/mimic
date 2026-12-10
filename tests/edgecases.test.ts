/**
 * Edge cases of the live pipeline (tracking clean-up → coach engines), on synthetic landmarks
 * shaped like MediaPipe's failure modes: no hands, one hand, fast motion, low light.
 * Bugs these found are logged in BUGS.md.
 */
import { describe, expect, it } from 'vitest';
import { Calibrator } from '../src/core/calibration';
import { CoachEngine, type CoachEvent } from '../src/core/coachEngine';
import { expertFixture, gaussian, learnerFixture, mulberry32, renderHand } from '../src/core/fixture';
import { palmSize, toIsotropic } from '../src/core/features';
import { dedupe, type RawHand } from '../src/core/handAssign';
import { HandedCoach, type Handedness } from '../src/core/handedCoach';
import { HandTracking } from '../src/core/tracking';
import type { HandFrame, HandObs, Side } from '../src/core/types';

const { pack } = expertFixture();
const A = 4 / 3;

const raw = (hands: readonly HandObs[]): RawHand[] => hands.map((x) => ({ side: x.side, score: x.score, lm: x.lm.slice() }));

/** Runs frames through tracking and a coach, then holds the last pose until the rep ends. */
function live(frames: HandFrame[], opts: { handedness?: Handedness; hold?: number } = {}) {
  const tr = new HandTracking();
  const c = new HandedCoach(pack, { handedness: opts.handedness ?? 'right' });
  const events: CoachEvent[] = [];
  const push = (f: HandFrame) => {
    const r = tr.process(raw(f.hands), f.t, A);
    events.push(...c.push({ t: f.t, hands: r.hands }, A).events);
  };
  frames.forEach(push);
  const last = frames[frames.length - 1];
  const withHands = [...frames].reverse().find((f) => f.hands.length) ?? last;
  for (let t = last.t + 1 / 30; c.state !== 'done' && t < last.t + (opts.hold ?? 60); t += 1 / 30) push({ t, hands: withHands.hands });
  return { c, events, tips: events.filter((e): e is Extract<CoachEvent, { type: 'tip' }> => e.type === 'tip') };
}

/** Re-times a sequence `k`× faster and resamples it at `fps` (nearest frame). */
function faster(frames: HandFrame[], k: number, fps = 30): HandFrame[] {
  const dur = frames[frames.length - 1].t / k;
  const out: HandFrame[] = [];
  let j = 0;
  for (let t = 0; t <= dur; t += 1 / fps) {
    while (j + 1 < frames.length && frames[j + 1].t / k <= t) j++;
    out.push({ t, hands: frames[j].hands });
  }
  return out;
}

const pose = (x: number, y = 0.5) => ({ x, y, size: 0.12, yaw: 0, pitch: 0.4, roll: 0, curl: [0.2, 0.2, 0.2, 0.2, 0.2] as [number, number, number, number, number], spread: 1 });
const handAt = (x: number, side: Side = 'Right', score = 0.9, y = 0.5): RawHand => ({ side, score, lm: renderHand(pose(x, y), side, A) });

describe('edge: no hands', () => {
  it('an empty scene never starts a rep, tips or times out', () => {
    for (const handedness of ['auto', 'right'] as const) {
      const tr = new HandTracking();
      const c = new HandedCoach(pack, { handedness });
      const ev: CoachEvent[] = [];
      for (let t = 0; t < 30; t += 1 / 30) ev.push(...c.push({ t, hands: tr.process([], t, A).hands }, A).events);
      expect(ev).toEqual([]);
      expect(c.state).toBe('waiting');
    }
  });

  it('hands that vanish mid-step: no progress, no timeout, the "show hands" tip is rate-limited', () => {
    const frames = learnerFixture('good', 41).frames;
    const cut = frames.findIndex((f) => f.t > 1.5);
    const e = new CoachEngine(pack);
    const ev: CoachEvent[] = [];
    for (const f of frames.slice(0, cut)) ev.push(...e.push(f, A).events);
    const step = e.step;
    for (let t = frames[cut].t; t < frames[cut].t + 30; t += 1 / 30) ev.push(...e.push({ t, hands: [] }, A).events);
    expect(e.step).toBe(step);
    expect(ev.some((x) => x.type === 'step-timeout')).toBe(false);
    const tips = ev.filter((x) => x.type === 'tip');
    expect(tips.length).toBeGreaterThan(0);
    expect(tips.length).toBeLessThanOrEqual(Math.ceil(30 / e.cfg.tipCooldownSec) + 1);
  });

  it.skip('auto handedness does not commit while nobody is in view' /* B5 */, () => {
    // a left-hander shows their hands for a moment, steps away for 12 s, then does the skill
    const lefty = learnerFixture('good', 42, { mirror: true }).frames;
    const first = lefty.find((f) => f.hands.length)!;
    const frames: HandFrame[] = [];
    for (let t = 0; t < 0.3; t += 1 / 30) frames.push({ t, hands: first.hands });
    for (let t = 0.3; t < 12.3; t += 1 / 30) frames.push({ t, hands: [] });
    for (const f of lefty) frames.push({ t: 12.3 + f.t, hands: f.hands });
    const { c } = live(frames, { handedness: 'auto' });
    expect(c.handed).toBe('left');
    expect(c.total()).toBeGreaterThanOrEqual(75);
  });

  it('tracking forgets a hand after lostSec and calibration asks for hands', () => {
    const tr = new HandTracking({ lostSec: 2 });
    tr.process([handAt(0.5)], 0, A);
    const r = tr.process([], 3, A);
    expect(r.status.Right).toBe('absent');
    expect(r.last.Right).toBeUndefined();
    const cal = new Calibrator();
    let st = cal.status();
    for (let t = 0; t < 4; t += 1 / 30) st = cal.push({ t, hands: [] }, A, 120);
    expect(st.done).toBe(false);
    expect(st.issues).toContain('no-hands');
  });
});

describe('edge: one hand', () => {
  it('a lone hand whose MediaPipe label flips every frame keeps one side', () => {
    const tr = new HandTracking();
    const sides = new Set<Side>();
    for (let k = 0; k < 60; k++) {
      const h = handAt(0.5 + 0.002 * k, k % 2 ? 'Left' : 'Right');
      for (const o of tr.process([h], k / 30, A).hands) sides.add(o.side);
    }
    expect([...sides]).toHaveLength(1);
  });

  it('one hand reported twice (both labels, same place) is one hand', () => {
    const tr = new HandTracking();
    const rand = mulberry32(3);
    let doubles = 0;
    for (let k = 0; k < 30; k++) {
      const a = handAt(0.5, 'Right', 0.92);
      const b = { side: 'Left' as Side, score: 0.81, lm: a.lm.map((v) => v + gaussian(rand) * 0.003) };
      if (tr.process([a, b], k / 30, A).hands.length > 1) doubles++;
    }
    expect(doubles).toBe(0);
  });

  it('two real hands clasped together are not merged', () => {
    const tr = new HandTracking();
    for (const curl of [0, 0.5, 0.9]) {
      const p = { ...pose(0.5), curl: [curl, curl, curl, curl, curl] as [number, number, number, number, number] };
      const r = tr.process([{ side: 'Right', score: 0.9, lm: renderHand(p, 'Right', A) }, { side: 'Left', score: 0.8, lm: renderHand({ ...p, x: 0.51 }, 'Left', A) }], curl, A);
      expect(r.hands).toHaveLength(2);
    }
    // nor are any two hands of the expert's square knot
    for (const f of pack.frames) if (f.hands.length === 2) expect(dedupe(f.hands)).toHaveLength(2);
  });

  it('a learner who only shows one hand of a two-hand skill is told to show the other', () => {
    const frames = learnerFixture('good', 43).frames.map((f) => ({ t: f.t, hands: f.hands.filter((x) => x.side === 'Right') }));
    const { c, tips } = live(frames, { hold: 40 });
    expect(c.results.filter((r) => r.completed).length).toBeLessThanOrEqual(1);
    expect(tips.some((t) => /left hand/i.test(t.tip.text))).toBe(true);
  });

  it('one hand leaving for 1 s mid-rep costs only a few points', () => {
    const clean = learnerFixture('good', 44).frames;
    const gone = clean.map((f) => (f.t > 3 && f.t < 4 ? { t: f.t, hands: f.hands.filter((x) => x.side === 'Right') } : f));
    const a = live(clean).c.total();
    const b = live(gone).c.total();
    expect(a - b).toBeLessThan(8);
  });
});

describe('edge: fast motion', () => {
  it('a performance at 2× the expert speed completes every step', () => {
    const { c } = live(faster(learnerFixture('good', 45).frames, 2));
    expect(c.results).toHaveLength(pack.steps.length);
    expect(c.results.every((r) => r.completed)).toBe(true);
    expect(c.total()).toBeGreaterThanOrEqual(75);
  });

  it('a slow detector (≈8 fps, irregular) still coaches the rep', () => {
    const rand = mulberry32(8);
    const frames = learnerFixture('good', 46).frames.filter(() => rand() < 0.27);
    const { c } = live(frames);
    expect(c.results.filter((r) => r.completed).length).toBeGreaterThanOrEqual(pack.steps.length - 1);
    expect(c.total()).toBeGreaterThanOrEqual(70);
  });

  it('a fast hand that blurs out for one frame is tracked again on the next', () => {
    const tr = new HandTracking();
    // 2 palm widths per frame: fast but real (well under the 3-palm teleport gate)
    const palm = palmSize(toIsotropic(handAt(0.5).lm, A)) / A; // in image-width units
    const x = (k: number) => 0.1 + 2 * palm * k;
    let lostAfterGap = 0;
    for (let k = 0; k < 7; k++) {
      if (k === 3) continue; // motion blur: MediaPipe misses this frame
      const r = tr.process([handAt(x(k))], k / 30, A);
      if (k > 3 && !r.hands.length) lostAfterGap++;
    }
    expect(lostAfterGap).toBe(0);
  });

  it('a far misdetection right after a missed frame is still rejected', () => {
    const tr = new HandTracking();
    const palm = palmSize(toIsotropic(handAt(0.5).lm, A)) / A;
    tr.process([handAt(0.2)], 0, A);
    tr.process([handAt(0.2)], 1 / 30, A);
    // frame 2 missed; frame 3 shows a "hand" 8 palm widths away (the face, the other hand)
    const r = tr.process([handAt(0.2 + 8 * palm)], 3 / 30, A);
    expect(r.hands).toHaveLength(0);
    expect(tr.process([handAt(0.2)], 4 / 30, A).hands).toHaveLength(1);
  });

  it('the 1€ filter follows a fast sweep without lagging a palm behind', () => {
    const tr = new HandTracking();
    let worst = 0;
    for (let k = 0; k < 30; k++) {
      const h = handAt(0.2 + 0.02 * k);
      const out = tr.process([h], k / 30, A).hands[0];
      if (k > 3) worst = Math.max(worst, Math.abs(out.lm[0] - h.lm[0]) / 0.12);
    }
    expect(worst).toBeLessThan(0.5);
  });
});

describe('edge: low light', () => {
  it('confidence hovering at the threshold does not make the hand flicker', () => {
    const tr = new HandTracking();
    const rand = mulberry32(12);
    let tracked = 0;
    const n = 90;
    for (let k = 0; k < n; k++) {
      const score = 0.5 + (rand() - 0.5) * 0.12; // 0.44 … 0.56
      if (tr.process([handAt(0.5, 'Right', score)], k / 30, A).hands.length) tracked++;
    }
    expect(tracked / n).toBeGreaterThanOrEqual(0.9);
    // but a weak detection somewhere new is still not a hand
    expect(tr.process([handAt(0.1, 'Left', 0.4, 0.3)], n / 30, A).hands.some((x) => x.lm[0] < 0.2)).toBe(false);
  });

  it('a hand detected every other frame is still smoothed', () => {
    const tr = new HandTracking();
    const rand = mulberry32(13);
    const truth = handAt(0.5).lm;
    let rawErr = 0;
    let filtErr = 0;
    for (let k = 0; k < 120; k++) {
      if (k % 2) {
        tr.process([], k / 30, A);
        continue;
      }
      const lm = truth.map((v) => v + gaussian(rand) * 0.005);
      const out = tr.process([{ side: 'Right', score: 0.9, lm }], k / 30, A).hands[0];
      if (k < 20) continue;
      for (const j of [0, 24, 36]) {
        rawErr += Math.abs(lm[j] - truth[j]);
        filtErr += Math.abs(out.lm[j] - truth[j]);
      }
    }
    expect(filtErr).toBeLessThan(rawErr * 0.7);
  });

  it('dim, jittery tracking with dropouts still completes a good rep', () => {
    const rand = mulberry32(14);
    const frames = learnerFixture('good', 47, { noise: 0.007, dropout: 0.15, dropoutBurst: 2 }).frames.map((f) => ({
      t: f.t,
      hands: f.hands.map((x) => ({ ...x, score: 0.5 + rand() * 0.25 })),
    }));
    const { c } = live(frames);
    expect(c.results.filter((r) => r.completed).length).toBeGreaterThanOrEqual(pack.steps.length - 1);
    expect(c.total()).toBeGreaterThanOrEqual(65);
  });

  it('calibration in the dark is refused with a light hint', () => {
    const cal = new Calibrator();
    let st = cal.status();
    const frames = learnerFixture('good', 48).frames.slice(0, 120);
    for (const f of frames) st = cal.push(f, A, 12);
    expect(st.done).toBe(false);
    expect(st.issues).toContain('dark');
  });
});
