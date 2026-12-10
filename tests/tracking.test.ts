/**
 * v2 tracking quality: invariance to hand size, camera distance, anatomy and handedness;
 * occlusion handling; the live tracking pipeline; calibration. All on synthetic landmarks.
 */
import { describe, expect, it } from 'vitest';
import { Calibrator, calibrationNotes } from '../src/core/calibration';
import { CoachEngine } from '../src/core/coachEngine';
import { expertFixture, learnerFixture, renderHand, renderScript, squareKnotScript, mulberry32, gaussian, type HandPose } from '../src/core/fixture';
import { HandedCoach } from '../src/core/handedCoach';
import { boneRatios, retargetLandmarks, retargetPack } from '../src/core/retarget';
import { HandTracking } from '../src/core/tracking';
import type { HandFrame, HandObs, SkillPack } from '../src/core/types';

const { pack } = expertFixture();

interface Coachish {
  push(f: HandFrame, aspect: number): { events: unknown[] };
  state: string;
  total(): number;
}

function finish(e: Coachish, frames: HandFrame[], aspect = 4 / 3): void {
  frames.forEach((f) => e.push(f, aspect));
  const last = frames[frames.length - 1];
  for (let t = last.t; e.state !== 'done' && t < last.t + 75; t += 1 / 30) e.push({ t, hands: last.hands }, aspect);
}

function score(frames: HandFrame[], p: SkillPack = pack, aspect = 4 / 3): number {
  const e = new CoachEngine(p);
  finish(e, frames, aspect);
  return e.total();
}

describe('T1: hand size and camera distance', () => {
  it('scores the same performance alike at 0.6×–1.6× scale', () => {
    // tracking noise proportional to the hand's size in the image: pure geometry
    const scores = [0.6, 0.85, 1.15, 1.6].map((scale) => score(learnerFixture('good', 21, { scale, noise: 0.003 * scale }).frames));
    for (const s of scores) expect(s).toBeGreaterThanOrEqual(80);
    expect(Math.max(...scores) - Math.min(...scores)).toBeLessThanOrEqual(5);
  });

  it('a small hand with fixed pixel noise loses a few points, not the rep', () => {
    // fixed noise is relatively larger on a small (far-away) hand: measured, not hidden
    const far = score(learnerFixture('good', 21, { scale: 0.6, noise: 0.003 }).frames);
    const near = score(learnerFixture('good', 21, { scale: 1.6, noise: 0.003 }).frames);
    expect(far).toBeGreaterThanOrEqual(85);
    expect(near - far).toBeLessThanOrEqual(10);
  });

  it('does not care about the camera aspect or where the learner stands', () => {
    const a = score(learnerFixture('good', 22, { aspect: 4 / 3, offset: [0.12, -0.06] }).frames, pack, 4 / 3);
    const b = score(learnerFixture('good', 22, { aspect: 16 / 9, offset: [-0.1, 0.05] }).frames, pack, 16 / 9);
    expect(a).toBeGreaterThanOrEqual(80);
    expect(b).toBeGreaterThanOrEqual(80);
    expect(Math.abs(a - b)).toBeLessThanOrEqual(5);
  });
});

describe('T2: anatomy (bone retargeting)', () => {
  const pose: HandPose = { x: 0.8, y: 0.5, size: 0.14, yaw: 0.3, pitch: 0.6, roll: 0.2, curl: [0.3, 0.5, 0.6, 0.7, 0.8], spread: 1 };

  it('retargeting reproduces the target bone ratios and keeps directions', () => {
    const src = renderHand(pose, 'Right', 16 / 9);
    const long = renderHand({ ...pose, fingerScale: 1.25, thumbScale: 1.1 }, 'Right', 16 / 9);
    const target = boneRatios(long, 16 / 9);
    const out = retargetLandmarks(src, 16 / 9, target);
    const got = boneRatios(out, 16 / 9);
    // palm size is re-derived after retargeting, so compare ratios of ratios
    const k = got[8] / target[8];
    got.forEach((g, i) => expect(g / k).toBeCloseTo(target[i], 2));
    // pose unchanged: the result is the long-fingered hand in the same pose
    let err = 0;
    for (let i = 0; i < 63; i++) err = Math.max(err, Math.abs(out[i] - long[i]));
    expect(err).toBeLessThan(0.02);
  });

  it('a long-fingered learner scores higher with retargeting, and passes', () => {
    const anatomy = { finger: 1.3, thumb: 1.2 };
    const learner = learnerFixture('good', 23, { anatomy }).frames;
    const plain = score(learner);
    // calibration-style ratios from an open hand of the same anatomy
    const open = renderHand({ x: 0.5, y: 0.5, size: 0.15, yaw: 0, pitch: 0, roll: 0, curl: [0, 0, 0, 0, 0], spread: 1, fingerScale: 1.3, thumbScale: 1.2 }, 'Right', 4 / 3);
    const r = boneRatios(open, 4 / 3);
    const retargeted = score(learner, retargetPack(pack, { Left: r, Right: r }));
    expect(retargeted).toBeGreaterThan(plain);
    expect(retargeted).toBeGreaterThanOrEqual(80);
  });
});

describe('T3: handedness', () => {
  it('auto mode recognises a mirror-image (left-handed) performance', () => {
    const c = new HandedCoach(pack, { handedness: 'auto' });
    finish(c, learnerFixture('good', 24, { mirror: true }).frames);
    expect(c.handed).toBe('left');
    expect(c.total()).toBeGreaterThanOrEqual(80);
  });

  it('auto mode keeps a right-handed performance as recorded', () => {
    const c = new HandedCoach(pack, { handedness: 'auto' });
    finish(c, learnerFixture('good', 25).frames);
    expect(c.handed).toBe('right');
    expect(c.total()).toBeGreaterThanOrEqual(80);
  });

  for (const mirror of [false, true])
    it(`a failed first step does not decide the hand; the next good step does (${mirror ? 'left' : 'right'}-handed)`, () => {
      // the learner just holds the start pose until step 1 times out, then does steps 2–5
      const { keys } = squareKnotScript();
      const late = [{ ...keys[0] }, { ...keys[1], dur: 14 }, { dur: 0.6, pose: keys[3].pose }, { ...keys[4], dur: 1 }, ...keys.slice(5)];
      const frames = renderScript(late, { fps: 30, aspect: 4 / 3, seed: 31, noise: 0.003, poseError: 0.2, timeWarp: 0.2, offset: [0.05, 0.04], scale: 1.15, mirror });
      const c = new HandedCoach(pack, { handedness: 'auto' });
      let atStep2: string | null = 'unset';
      for (const f of frames.frames) {
        const u = c.push(f, 4 / 3);
        if (u.events.some((e) => e.type === 'step-timeout' && e.result.index === 0)) atStep2 = c.handed;
      }
      finish(c, [frames.frames[frames.frames.length - 1]]);
      expect(atStep2).toBe(null);
      expect(c.handed).toBe(mirror ? 'left' : 'right');
      expect(c.decision?.step).toBe(1);
      expect(c.results.slice(1).every((r) => r.completed && r.score >= 70)).toBe(true);
    });

  it('forcing the wrong hand costs points (the auto choice matters)', () => {
    const frames = learnerFixture('good', 26, { mirror: true }).frames;
    const forcedRight = new HandedCoach(pack, { handedness: 'right' });
    finish(forcedRight, frames);
    const auto = new HandedCoach(pack, { handedness: 'auto' });
    finish(auto, frames);
    expect(auto.total() - forcedRight.total()).toBeGreaterThanOrEqual(20);
  });
});

describe('T4: occlusion', () => {
  it('15 % single-hand dropout in bursts costs < 5 points', () => {
    const clean = score(learnerFixture('good', 27).frames);
    const dropped = score(learnerFixture('good', 27, { dropout: 0.15, dropoutBurst: 4 }).frames);
    expect(clean - dropped).toBeLessThan(5);
  });

  it('a 3 s total loss neither advances nor times out the step', () => {
    const frames = learnerFixture('good', 28).frames;
    const e = new CoachEngine(pack, { timeoutMinSec: 2, timeoutFactor: 0.1 });
    const cut = frames.findIndex((f) => f.t > 2.2);
    for (const f of frames.slice(0, cut)) e.push(f, 4 / 3);
    const step = e.step;
    const results = e.results.length;
    const t0 = frames[cut].t;
    for (let t = t0; t < t0 + 3; t += 1 / 30) e.push({ t, hands: [] }, 4 / 3);
    expect(e.step).toBe(step);
    expect(e.results.length).toBe(results);
    expect(e.state).toBe('active');
  });
});

describe('tracking pipeline', () => {
  const hand = (x: number, score = 0.9, side: 'Left' | 'Right' = 'Right'): HandObs => ({
    side,
    score,
    lm: renderHand({ x, y: 0.5, size: 0.12, yaw: 0, pitch: 0.4, roll: 0, curl: [0.2, 0.2, 0.2, 0.2, 0.2], spread: 1 }, side, 4 / 3),
  });

  it('drops low-confidence detections', () => {
    const tr = new HandTracking();
    const r = tr.process([hand(0.6, 0.3)], 0, 4 / 3);
    expect(r.hands).toHaveLength(0);
    expect(r.rejected).toBe(1);
  });

  it('rejects a one-frame teleport but accepts a confirmed move', () => {
    const tr = new HandTracking();
    tr.process([hand(0.5)], 0, 4 / 3);
    tr.process([hand(0.51)], 1 / 30, 4 / 3);
    const glitch = tr.process([hand(1.2)], 2 / 30, 4 / 3);
    expect(glitch.hands).toHaveLength(0);
    expect(glitch.status.Right).toBe('held');
    const back = tr.process([hand(0.52)], 3 / 30, 4 / 3);
    expect(back.hands).toHaveLength(1);
    // a real jump that persists is accepted on the second frame
    tr.process([hand(1.2)], 4 / 30, 4 / 3);
    const ok = tr.process([hand(1.21)], 5 / 30, 4 / 3);
    expect(ok.hands).toHaveLength(1);
    expect(ok.hands[0].lm[0]).toBeGreaterThan(0.85);
  });

  it('reports tracked → held → lost → absent', () => {
    const tr = new HandTracking({ holdSec: 0.4, lostSec: 2 });
    expect(tr.process([hand(0.5)], 0, 4 / 3).status.Right).toBe('tracked');
    expect(tr.process([], 0.3, 4 / 3).status.Right).toBe('held');
    const lost = tr.process([], 1.0, 4 / 3);
    expect(lost.status.Right).toBe('lost');
    expect(lost.last.Right).toBeDefined();
    expect(tr.process([], 2.5, 4 / 3).status.Right).toBe('absent');
  });

  it('smooths jitter on a still hand', () => {
    const tr = new HandTracking();
    const rand = mulberry32(5);
    const truth = hand(0.5).lm;
    let rawErr = 0;
    let filtErr = 0;
    for (let k = 0; k < 90; k++) {
      const lm = truth.map((v) => v + gaussian(rand) * 0.004);
      const out = tr.process([{ side: 'Right', score: 0.9, lm }], k / 30, 4 / 3);
      if (k < 10) continue;
      rawErr += Math.abs(lm[24] - truth[24]);
      filtErr += Math.abs(out.hands[0].lm[24] - truth[24]);
    }
    expect(filtErr).toBeLessThan(rawErr * 0.6);
  });
});

describe('T5: calibration', () => {
  const OPEN: HandPose['curl'] = [0.05, 0.05, 0.05, 0.05, 0.05];
  function openFrames(opts: { fingers?: number; size?: number; swap?: boolean; move?: number; oneHand?: boolean; noise?: number; secs?: number } = {}): HandFrame[] {
    const rand = mulberry32(9);
    const frames: HandFrame[] = [];
    const n = Math.round((opts.secs ?? 3.2) * 30);
    for (let k = 0; k < n; k++) {
      const t = k / 30;
      const dx = (opts.move ?? 0) * Math.sin(t * 6);
      const mk = (side: 'Left' | 'Right', x: number): HandObs => {
        const lm = renderHand({ x: x + dx, y: 0.62, size: opts.size ?? 0.14, yaw: 0, pitch: 0, roll: 0, curl: OPEN, spread: 1, fingerScale: opts.fingers ?? 1 }, side, 4 / 3);
        return { side, score: 0.95, lm: lm.map((v) => v + gaussian(rand) * (opts.noise ?? 0.0015)) };
      };
      // facing the camera: the right hand is on the image's left
      let hands = [mk('Right', 0.45), mk('Left', 0.88)];
      if (opts.swap) hands = hands.map((x) => ({ ...x, side: x.side === 'Left' ? 'Right' : 'Left' }));
      if (opts.oneHand) hands = hands.slice(0, 1);
      frames.push({ t, hands });
    }
    return frames;
  }
  function calibrate(frames: HandFrame[], brightness?: number) {
    const c = new Calibrator();
    let st = c.status();
    for (const f of frames) st = c.push(f, 4 / 3, brightness);
    return { c, st, res: c.result() };
  }

  it('recovers hand size and bone ratios within 5 %', () => {
    const { st, res } = calibrate(openFrames({ fingers: 1.2, size: 0.14 }));
    expect(st.done).toBe(true);
    expect(res).not.toBeNull();
    const truthLm = renderHand({ x: 0.45, y: 0.62, size: 0.14, yaw: 0, pitch: 0, roll: 0, curl: OPEN, spread: 1, fingerScale: 1.2 }, 'Right', 4 / 3);
    const truth = boneRatios(truthLm, 4 / 3);
    res!.bones.Right!.forEach((v, i) => expect(Math.abs(v - truth[i]) / truth[i]).toBeLessThan(0.05));
    // palm size from the noise-free hand
    const c2 = new Calibrator();
    for (const f of openFrames({ size: 0.14, noise: 0 })) c2.push(f, 4 / 3);
    const exact = c2.result()!.handSize;
    expect(Math.abs(res!.handSize - exact) / exact).toBeLessThan(0.05);
    expect(res!.swapped).toBe(false);
    expect(res!.jitter).toBeGreaterThan(0);
    expect(res!.jitter).toBeLessThan(0.05);
  });

  it('flags mirrored labels', () => {
    expect(calibrate(openFrames({ swap: true })).res!.swapped).toBe(true);
  });

  it('refuses moving hands, one hand, darkness, and bad framing', () => {
    const moving = calibrate(openFrames({ move: 0.1 }));
    expect(moving.st.done).toBe(false);
    expect(moving.st.issues).toContain('moving');
    const one = calibrate(openFrames({ oneHand: true }));
    expect(one.st.done).toBe(false);
    expect(one.st.issues).toContain('one-hand');
    expect(calibrate(openFrames(), 20).st.issues).toContain('dark');
    expect(calibrate(openFrames({ size: 0.03 })).st.issues).toContain('too-far');
  });

  it('noisy tracking is called out', () => {
    const { res } = calibrate(openFrames({ noise: 0.007 }));
    expect(res).not.toBeNull();
    expect(calibrationNotes(res!).notes.some((n) => /jittery/.test(n))).toBe(true);
  });
});
