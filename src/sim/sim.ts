/**
 * A simulated learner in front of a simulated camera, for the grading eval.
 *
 *  - `behaviourKeys`  what the learner does for one attempt at a step: the right motion or one
 *                     of the structural mistakes in WRONG_KINDS.
 *  - `SimLearner`     closed loop, like a person following the live coach: does the step, holds,
 *                     moves on when the coach moves on, retries when it does not.
 *  - `SimCamera`      renders the hands as MediaPipe would report them: jitter that grows towards
 *                     the fingertips and in depth, slow shape wobble, dropout bursts, the hidden
 *                     hand lost while the hands overlap, handedness flips, mis-tracked fingers,
 *                     hands leaving the frame, irregular frame timing.
 */
import { gaussian, renderHand, type HandPose, type Keyframe, type TwoHandPose } from '../core/fixture';
import type { RawHand } from '../core/handAssign';
import type { Side } from '../core/types';
import { stepSpan, type HandKey, type SkillScript, type StepSpan, type WrongKind } from './skills';

export type Rand = () => number;

export const uniform = (r: Rand, a: number, b: number): number => a + (b - a) * r();
export const pick = <T>(r: Rand, xs: readonly T[]): T => xs[Math.floor(r() * xs.length) % xs.length];
const clamp = (x: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, x));
const smooth = (u: number): number => u * u * (3 - 2 * u);

// ---------------------------------------------------------------- pose helpers

export function lerpHand(a: HandPose, b: HandPose, u: number): HandPose {
  const l = (x: number, y: number) => x + (y - x) * u;
  return {
    x: l(a.x, b.x),
    y: l(a.y, b.y),
    size: l(a.size, b.size),
    yaw: l(a.yaw, b.yaw),
    pitch: l(a.pitch, b.pitch),
    roll: l(a.roll, b.roll),
    curl: a.curl.map((c, i) => l(c, b.curl[i])) as HandPose['curl'],
    spread: l(a.spread, b.spread),
  };
}

export function lerpTwo(a: TwoHandPose, b: TwoHandPose, u: number): TwoHandPose {
  const one = (p: HandPose | null, q: HandPose | null) => (p && q ? lerpHand(p, q, u) : u < 0.5 ? p : q);
  return { L: one(a.L, b.L), R: one(a.R, b.R) };
}

const mapTwo = (p: TwoHandPose, f: (h: HandPose, k: HandKey) => HandPose): TwoHandPose => ({ L: p.L ? f(p.L, 'L') : null, R: p.R ? f(p.R, 'R') : null });

/**
 * Human pose error, the same scale as the fixture's `poseError` (x/y ±0.04, rotations ±0.25 rad,
 * curls ±0.15, spread ±0.3 per unit), with each draw clipped at 2σ so a "right" attempt never
 * drifts into a different technique.
 */
export function perturbHand(p: HandPose, r: Rand, amt: number): HandPose {
  if (!amt) return p;
  const g = () => clamp(gaussian(r), -2, 2) * amt;
  return {
    ...p,
    x: p.x + g() * 0.04,
    y: p.y + g() * 0.04,
    yaw: p.yaw + g() * 0.25,
    pitch: p.pitch + g() * 0.25,
    roll: p.roll + g() * 0.25,
    curl: p.curl.map((c) => clamp(c + g() * 0.15, 0, 1)) as HandPose['curl'],
    spread: Math.max(0, p.spread + g() * 0.3),
  };
}

const perturbTwo = (p: TwoHandPose, r: Rand, amt: number): TwoHandPose => mapTwo(p, (h) => perturbHand(h, r, amt));

// ---------------------------------------------------------------- behaviours

export interface AttemptKeys {
  /** pose the learner gets into before the attempt (they move there first if elsewhere) */
  from: TwoHandPose;
  keys: Keyframe[];
}

const OPEN: HandPose['curl'] = [0.05, 0.05, 0.05, 0.05, 0.05];
const totalDur = (ks: readonly Keyframe[]) => ks.reduce((s, k) => s + k.dur, 0);
const meanCurl = (p: HandPose | null) => (p ? p.curl.reduce((a, b) => a + b, 0) / 5 : -1);

/** The hand that changes most over the step (used by one-hand mistakes). */
export function busiestHand(skill: SkillScript, k: number): HandKey {
  if (skill.hands.length === 1) return skill.hands[0];
  const sp = stepSpan(skill, k);
  const travel = (key: HandKey) => {
    let s = 0;
    let prev = sp.start[key];
    for (const kf of sp.motion) {
      const p = kf.pose[key];
      if (p && prev) s += Math.hypot(p.x - prev.x, p.y - prev.y) / p.size + Math.abs(p.roll - prev.roll) + Math.abs(p.pitch - prev.pitch) + Math.abs(p.yaw - prev.yaw);
      prev = p;
    }
    return s;
  };
  return travel('R') >= travel('L') ? 'R' : 'L';
}

/** Noise-free keyframes for one attempt at step k. Null when the behaviour does not apply to this step. */
export function behaviourKeys(skill: SkillScript, k: number, kind: 'right' | WrongKind): AttemptKeys | null {
  const sp = stepSpan(skill, k);
  const n = skill.stepEnds.length;
  const dur = totalDur(sp.motion);
  const twoHanded = skill.hands.length === 2;
  switch (kind) {
    case 'right':
      return { from: sp.start, keys: sp.motion };
    case 'static':
      return { from: sp.start, keys: [{ dur, pose: sp.start, hold: true }] };
    case 'half': {
      if (sp.motion.length >= 2) {
        const m = Math.floor(sp.motion.length / 2);
        const done = sp.motion.slice(0, m);
        return { from: sp.start, keys: [...done, { dur: dur - totalDur(done), pose: done[m - 1].pose, hold: true }] };
      }
      const mid = lerpTwo(sp.start, sp.end, 0.5);
      return { from: sp.start, keys: [{ dur: dur / 2, pose: mid }, { dur: dur / 2, pose: mid, hold: true }] };
    }
    case 'mirror-roles': {
      if (!twoHanded || !sp.start.L || !sp.start.R) return null;
      const cx = (sp.start.L.x + sp.start.R.x) / 2;
      const mir = (p: TwoHandPose): TwoHandPose => ({ L: p.R ? { ...p.R, x: 2 * cx - p.R.x } : null, R: p.L ? { ...p.L, x: 2 * cx - p.L.x } : null });
      return { from: mir(sp.start), keys: sp.motion.map((kf) => ({ ...kf, pose: mir(kf.pose) })) };
    }
    case 'wrong-direction': {
      // every hand's displacement (position and wrist rotation) from the step start, reversed
      const rev = (p: TwoHandPose): TwoHandPose =>
        mapTwo(p, (h, key) => {
          const s = sp.start[key] ?? h;
          return { ...h, x: 2 * s.x - h.x, y: 2 * s.y - h.y, yaw: 2 * s.yaw - h.yaw, pitch: 2 * s.pitch - h.pitch, roll: 2 * s.roll - h.roll };
        });
      return { from: sp.start, keys: sp.motion.map((kf) => ({ ...kf, pose: rev(kf.pose) })) };
    }
    case 'skip': {
      // straight to where the next step ends, leaving this one out (playing the next step's
      // keyframes instead would pass through this step's end, since the next step starts there)
      if (k + 1 >= n) return null;
      const next = stepSpan(skill, k + 1);
      return { from: sp.start, keys: [{ dur: totalDur(next.motion), pose: next.end }] };
    }
    case 'repeat-prev': {
      if (k < 1) return null;
      const prev = stepSpan(skill, k - 1);
      return { from: prev.start, keys: prev.motion };
    }
    case 'open-hand': {
      // the hand that grips hardest during the step stays flat and open
      const key: HandKey = twoHanded ? (meanCurl(sp.end.L) > meanCurl(sp.end.R) ? 'L' : 'R') : skill.hands[0];
      const open = (p: TwoHandPose): TwoHandPose => ({ ...p, [key]: p[key] ? { ...p[key]!, curl: OPEN, spread: 1.4 } : null });
      return { from: open(sp.start), keys: sp.motion.map((kf) => ({ ...kf, pose: open(kf.pose) })) };
    }
    case 'flip-palm': {
      const key = busiestHand(skill, k);
      const flip = (p: TwoHandPose): TwoHandPose => ({ ...p, [key]: p[key] ? { ...p[key]!, yaw: p[key]!.yaw + Math.PI } : null });
      return { from: flip(sp.start), keys: sp.motion.map((kf) => ({ ...kf, pose: flip(kf.pose) })) };
    }
    case 'freeze-hand': {
      if (!twoHanded) return null;
      const key = busiestHand(skill, k);
      const frozen = sp.start[key];
      return { from: sp.start, keys: sp.motion.map((kf) => ({ ...kf, pose: { ...kf.pose, [key]: frozen } })) };
    }
    case 'wrong-finger': {
      // index ↔ pinky, middle ↔ ring
      const swap = (p: TwoHandPose): TwoHandPose => mapTwo(p, (h) => ({ ...h, curl: [h.curl[0], h.curl[4], h.curl[3], h.curl[2], h.curl[1]] }));
      return { from: sp.start, keys: sp.motion.map((kf) => ({ ...kf, pose: swap(kf.pose) })) };
    }
    case 'wave': {
      // open hands waving side to side near where the hands are
      const wave = (p: TwoHandPose, side: number): TwoHandPose =>
        mapTwo(p, (h, key) => ({ ...h, x: h.x + (key === 'R' ? -1 : 1) * 0.05 * side, y: h.y - 0.08, curl: OPEN, spread: 1.4, pitch: 0, yaw: 0, roll: 0.8 * side }));
      const n2 = Math.max(2, Math.round(dur / 0.55));
      const keys: Keyframe[] = [];
      for (let i = 0; i < n2; i++) keys.push({ dur: dur / n2, pose: wave(sp.start, i % 2 ? -1 : 1) });
      return { from: sp.start, keys };
    }
  }
}

/** Largest single deviation, scaled so 1 = clearly a different pose (1 hand length, 34°, half a curl, …). */
export function poseGap(a: HandPose | null, b: HandPose | null): number {
  if (!a || !b) return a === b ? 0 : 10;
  const size = (a.size + b.size) / 2;
  const ang = (x: number) => Math.abs(Math.atan2(Math.sin(x), Math.cos(x))) / 0.6;
  let g = Math.max(Math.hypot(a.x - b.x, a.y - b.y) / size, ang(a.yaw - b.yaw), ang(a.pitch - b.pitch), ang(a.roll - b.roll), Math.abs(a.spread - b.spread) / 0.8);
  for (let i = 0; i < 5; i++) g = Math.max(g, Math.abs(a.curl[i] - b.curl[i]) / 0.5);
  return g;
}

export function twoGap(a: TwoHandPose, b: TwoHandPose): number {
  return Math.max(poseGap(a.L, b.L), poseGap(a.R, b.R));
}

/**
 * A mistake only counts as a ground-truth "wrong" step if it never comes clearly close to where
 * the step ends: neither where it ends up nor anywhere on the way (see closestApproach).
 */
export const WRONG_MIN_GAP = 1.5;

/**
 * The smallest gap between a step's end pose and the poses an attempt passes through: its final
 * pose, and every pose on its path (from the step's start, to the attempt's own start, then
 * through its keyframes, in straight lines as the learner moves) that is nearer the step's end
 * than the step's start. A live coach cannot know that a learner passing through the end pose
 * will move on, and one who does has, roughly, done the step; poses nearer the start are where
 * the step begins, not ends.
 */
export function closestApproach(sp: StepSpan, a: AttemptKeys): number {
  let best = twoGap(a.keys[a.keys.length - 1].pose, sp.end);
  let prev = sp.start;
  for (const p of [a.from, ...a.keys.map((kf) => kf.pose)]) {
    for (let i = 1; i <= 20; i++) {
      const q = lerpTwo(prev, p, i / 20);
      const g = twoGap(q, sp.end);
      if (g < best && g <= twoGap(q, sp.start)) best = g;
    }
    prev = p;
  }
  return best;
}

/**
 * Eval set v3: a mistake other than "static" must also, somewhere on its path, be clearly away from
 * standing still at the step's start. An open hand on "make a fist" (which starts open) or skipping
 * a step whose next end is next to this start looks the same as not starting: no coach can name it.
 */
export const WRONG_MIN_DEPART = 1;

/** The largest gap between the step's start pose and the poses an attempt passes through. */
export function departure(sp: StepSpan, a: AttemptKeys): number {
  let m = 0;
  let prev = sp.start;
  for (const p of [a.from, ...a.keys.map((kf) => kf.pose)]) {
    for (let i = 1; i <= 20; i++) m = Math.max(m, twoGap(lerpTwo(prev, p, i / 20), sp.start));
    prev = p;
  }
  return m;
}

export function wrongApplies(skill: SkillScript, k: number, kind: WrongKind): boolean {
  if (!skill.wrongKinds.includes(kind)) return false;
  const a = behaviourKeys(skill, k, kind);
  if (!a) return false;
  const sp = stepSpan(skill, k);
  if (kind !== 'static' && departure(sp, a) < WRONG_MIN_DEPART) return false;
  return closestApproach(sp, a) >= WRONG_MIN_GAP;
}

// ---------------------------------------------------------------- motion player

interface Segment {
  to: TwoHandPose;
  dur: number;
}

/** Plays queued pose segments with smoothstep easing (like the fixture's renderer). */
export class MotionPlayer {
  pose: TwoHandPose;
  private queue: Segment[] = [];
  private from: TwoHandPose;
  private elapsed = 0;

  constructor(start: TwoHandPose) {
    this.pose = start;
    this.from = start;
  }

  get idle(): boolean {
    return this.queue.length === 0;
  }

  push(...segs: Segment[]): void {
    if (this.idle) {
      this.from = this.pose;
      this.elapsed = 0;
    }
    this.queue.push(...segs.filter((s) => s.dur > 0));
  }

  advance(dt: number): TwoHandPose {
    let left = dt;
    while (this.queue.length && left > 0) {
      const seg = this.queue[0];
      const remain = seg.dur - this.elapsed;
      if (left < remain) {
        this.elapsed += left;
        this.pose = lerpTwo(this.from, seg.to, smooth(this.elapsed / seg.dur));
        return this.pose;
      }
      left -= remain;
      this.pose = seg.to;
      this.from = seg.to;
      this.elapsed = 0;
      this.queue.shift();
    }
    return this.pose;
  }
}

// ---------------------------------------------------------------- learner

export interface StepPlan {
  kind: 'right' | WrongKind;
}

export interface HumanSpec {
  /** duration multiplier: 1 = the expert's pace, 2 = twice as slow */
  speed: number;
  /** ± per-keyframe duration jitter (fraction) */
  warp: number;
  /** human pose error (fixture units; ≤ 0.5 stays the same technique) */
  poseError: number;
  /** probability of a mid-step pause per attempt */
  hesitate: number;
  /** seconds held before retrying a step the coach has not accepted */
  patience: number;
  /** seconds before starting the next step once the coach moves on */
  reaction: number;
  /** seconds between the hands coming into view and starting step 1 */
  preroll: number;
}

export interface LearnerLog {
  /** attempts made per step */
  attempts: number[];
  /** time the first attempt's motion ended, per step */
  firstDone: number[];
}

/**
 * Follows the coach like a person would: does the current step, holds the end pose, moves on
 * when the coach moves on, and retries (same technique, fresh noise) when it does not.
 */
export class SimLearner {
  readonly player: MotionPlayer;
  readonly log: LearnerLog;
  private k = 0;
  private state: 'preroll' | 'doing' | 'waiting' = 'preroll';
  private since = 0;
  private advancedAt = -1;
  private persistent: (Keyframe[] | null)[];

  constructor(
    readonly skill: SkillScript,
    readonly plan: StepPlan[],
    readonly human: HumanSpec,
    private readonly rand: Rand,
  ) {
    const start = skill.keys[0].pose;
    // hands come up into view from below the frame
    const below = mapTwo(start, (h) => ({ ...h, y: h.y + 0.75 }));
    this.player = new MotionPlayer(below);
    this.player.push({ to: perturbTwo(start, rand, human.poseError), dur: 0.8 }, { to: perturbTwo(start, rand, human.poseError * 0.5), dur: human.preroll });
    this.persistent = plan.map(() => null);
    this.log = { attempts: plan.map(() => 0), firstDone: plan.map(() => NaN) };
  }

  get pose(): TwoHandPose {
    return this.player.pose;
  }

  /** The learner took the coach's tip: from the next attempt on, step k is done right. */
  correct(k: number): void {
    if (!this.plan[k] || this.plan[k].kind === 'right') return;
    this.plan[k] = { kind: 'right' };
    this.persistent[k] = null;
  }

  /** Advance the body by dt seconds, given what the coach shows: the current step and whether the rep is over. */
  step(t: number, dt: number, coachStep: number, coachDone: boolean): TwoHandPose {
    if (!coachDone) this.decide(t, coachStep);
    return this.player.advance(dt);
  }

  private decide(t: number, coachStep: number): void {
    if (!this.player.idle) return;
    if (this.state === 'preroll') {
      this.startAttempt(t, 0);
      return;
    }
    if (this.state === 'doing') {
      if (!(this.log.firstDone[this.k] >= 0)) this.log.firstDone[this.k] = t;
      this.state = 'waiting';
      this.since = t;
    }
    // waiting: the coach moved on → next step after a reaction delay; otherwise retry after a while
    if (coachStep > this.k) {
      if (this.advancedAt < 0) this.advancedAt = t;
      if (t - this.advancedAt >= this.human.reaction) {
        this.advancedAt = -1;
        this.startAttempt(t, Math.min(coachStep, this.plan.length - 1));
      }
      return;
    }
    if (t - this.since >= this.human.patience) this.startAttempt(t, this.k);
  }

  private attemptKeys(k: number): AttemptKeys {
    const kind = this.plan[k].kind;
    const base = behaviourKeys(this.skill, k, kind) ?? behaviourKeys(this.skill, k, 'static')!;
    const pe = this.human.poseError;
    // a learner's own way of doing a step is consistent across retries, plus fresh noise each time
    let keys = this.persistent[k];
    if (!keys) {
      keys = base.keys.map((kf) => ({ ...kf, pose: kf.hold ? kf.pose : perturbTwo(kf.pose, this.rand, pe) }));
      // a held pose stays where the previous keyframe ended
      for (let i = 0; i < keys.length; i++) if (keys[i].hold && i > 0) keys[i] = { ...keys[i], pose: keys[i - 1].pose };
      this.persistent[k] = keys;
    }
    keys = keys.map((kf) => ({ ...kf, pose: perturbTwo(kf.pose, this.rand, pe * 0.3) }));
    for (let i = 0; i < keys.length; i++) if (keys[i].hold && i > 0) keys[i] = { ...keys[i], pose: keys[i - 1].pose };
    return { from: perturbTwo(base.from, this.rand, pe * 0.5), keys };
  }

  private startAttempt(t: number, k: number): void {
    const retry = k === this.k && this.state !== 'preroll';
    this.k = k;
    this.state = 'doing';
    this.log.attempts[k]++;
    const a = this.attemptKeys(k);
    const h = this.human;
    const segs: Segment[] = [];
    const far = twoGap(this.player.pose, a.from) > 0.3;
    if (retry && this.plan[k].kind === 'static') {
      // someone who does not know the step just keeps standing there
      segs.push({ to: this.player.pose, dur: totalDur(a.keys) * h.speed });
    } else {
      if (retry || far) segs.push({ to: a.from, dur: (retry ? 0.8 : 0.6) * h.speed }, { to: a.from, dur: 0.3 });
      const pauseAt = this.rand() < h.hesitate ? Math.floor(this.rand() * a.keys.length) : -1;
      a.keys.forEach((kf, i) => {
        segs.push({ to: kf.pose, dur: Math.max(0.05, kf.dur * h.speed * (1 + h.warp * (2 * this.rand() - 1))) });
        if (i === pauseAt) segs.push({ to: kf.pose, dur: uniform(this.rand, 0.4, 1.2) });
      });
    }
    this.player.push(...segs);
    void t;
  }
}

// ---------------------------------------------------------------- camera

export interface CameraSpec {
  aspect: number;
  fps: number;
  /** ± fraction of the frame interval */
  frameJitter: number;
  /** probability that a frame is dropped */
  frameDrop: number;
  /** body scale (1 = the script's framing) and offset (image heights) */
  scale: number;
  offset: [number, number];
  /** landmark jitter σ at the wrist (image heights) */
  noise: number;
  /** jitter multiplier at the fingertips */
  tipGain: number;
  /** jitter multiplier for depth */
  zGain: number;
  /** slow shape wobble amplitude (curl units; wrist angles get half as many radians) */
  wobble: number;
  /** per frame per hand: probability a dropout burst starts */
  dropout: number;
  /** longest dropout burst (frames) */
  burst: number;
  /** per frame: probability the hidden hand is lost while the hands overlap */
  overlapLoss: number;
  /** per frame: probability of a 1–3 frame handedness flip */
  labelFlip: number;
  /** per frame per hand: probability a finger is mis-tracked for 2–6 frames */
  glitch: number;
  /** camera roll (rad, in the image plane), tilt (rad, about the image's horizontal axis) and yaw (rad, about its vertical axis) */
  roll?: number;
  tilt?: number;
  yaw?: number;
}

interface HandNoiseState {
  drop: number;
  glitchLeft: number;
  glitchFinger: number;
  glitchCurl: number;
  phase: number[];
  freq: number[];
}

/** A camera turned about the frame centre: roll in the image plane, tilt about the horizontal axis, then yaw about the vertical (orthographic). */
export function viewRotate(lm: Float32Array | number[], aspect: number, roll: number, tilt: number, yaw = 0): void {
  const cy = Math.cos(yaw);
  const sy = Math.sin(yaw);
  const cr = Math.cos(roll);
  const sr = Math.sin(roll);
  const ct = Math.cos(tilt);
  const st = Math.sin(tilt);
  const cx = aspect / 2;
  for (let i = 0; i < lm.length; i += 3) {
    let x = lm[i] * aspect - cx;
    let y = lm[i + 1] - 0.5;
    let z = lm[i + 2] * aspect;
    [x, y] = [x * cr - y * sr, x * sr + y * cr];
    [y, z] = [y * ct - z * st, y * st + z * ct];
    [x, z] = [x * cy + z * sy, -x * sy + z * cy];
    lm[i] = (x + cx) / aspect;
    lm[i + 1] = y + 0.5;
    lm[i + 2] = z / aspect;
  }
}

export class SimCamera {
  private st: Record<HandKey, HandNoiseState>;
  private flipLeft = 0;
  private sameLeft = 0;
  private hidden: HandKey = 'L';
  private overlapping = false;

  constructor(
    readonly cam: CameraSpec,
    readonly opts: { mirror: boolean; anatomy: { finger: number; thumb: number }; rest?: HandPose | null },
    private readonly rand: Rand,
  ) {
    const mk = (): HandNoiseState => ({
      drop: 0,
      glitchLeft: 0,
      glitchFinger: 0,
      glitchCurl: 0,
      phase: Array.from({ length: 8 }, () => rand() * Math.PI * 2),
      freq: Array.from({ length: 8 }, () => uniform(rand, 0.3, 1.5)),
    });
    this.st = { L: mk(), R: mk() };
  }

  /** Where the script's pose lands in this camera's frame. */
  private place(p: HandPose): HandPose {
    const { scale, offset, aspect } = this.cam;
    const srcCx = 16 / 9 / 2;
    return { ...p, x: aspect / 2 + (p.x - srcCx) * scale + offset[0], y: 0.5 + (p.y - 0.5) * scale + offset[1], size: p.size * scale, fingerScale: this.opts.anatomy.finger, thumbScale: this.opts.anatomy.thumb };
  }

  private wobble(p: HandPose, s: HandNoiseState, t: number): HandPose {
    const w = this.cam.wobble;
    if (!w) return p;
    const osc = (i: number) => Math.sin(2 * Math.PI * s.freq[i] * t + s.phase[i]);
    return {
      ...p,
      curl: p.curl.map((c, i) => clamp(c + w * osc(i), 0, 1)) as HandPose['curl'],
      yaw: p.yaw + 0.5 * w * osc(5),
      pitch: p.pitch + 0.5 * w * osc(6),
      roll: p.roll + 0.5 * w * osc(7),
    };
  }

  capture(pose: TwoHandPose, t: number): RawHand[] {
    const r = this.rand;
    const c = this.cam;
    const placed: Partial<Record<HandKey, HandPose>> = {};
    const body: TwoHandPose = { L: pose.L ?? this.opts.rest ?? null, R: pose.R };
    for (const key of ['L', 'R'] as const) {
      const p = body[key];
      if (!p) continue;
      const s = this.st[key];
      let q = this.wobble(p, s, t);
      if (s.glitchLeft > 0) {
        s.glitchLeft--;
        const curl = q.curl.slice() as HandPose['curl'];
        curl[s.glitchFinger] = s.glitchCurl;
        q = { ...q, curl };
      } else if (r() < c.glitch) {
        s.glitchLeft = 2 + Math.floor(r() * 5);
        s.glitchFinger = Math.floor(r() * 5);
        s.glitchCurl = r();
      }
      placed[key] = this.place(q);
    }
    // overlap: the hands' palms closer than about a hand length → one hides the other
    const both = placed.L && placed.R;
    const ov = both ? Math.hypot(placed.L!.x - placed.R!.x, placed.L!.y - placed.R!.y) < 1.1 * Math.max(placed.L!.size, placed.R!.size) : false;
    if (ov && !this.overlapping) this.hidden = r() < 0.5 ? 'L' : 'R';
    this.overlapping = ov;

    const out: RawHand[] = [];
    for (const key of ['L', 'R'] as const) {
      const p = placed[key];
      if (!p) continue;
      const s = this.st[key];
      const side: Side = key === 'L' ? 'Left' : 'Right';
      // dropouts: random bursts, and the hidden hand while the hands overlap
      if (s.drop > 0) {
        s.drop--;
        continue;
      }
      if (r() < c.dropout) {
        s.drop = Math.floor(r() * c.burst);
        continue;
      }
      if (ov && key === this.hidden && r() < c.overlapLoss) {
        s.drop = Math.floor(r() * 4);
        continue;
      }
      const lm = renderHand(p, side, c.aspect);
      if (c.roll || c.tilt || c.yaw) viewRotate(lm, c.aspect, c.roll ?? 0, c.tilt ?? 0, c.yaw ?? 0);
      let outside = 0;
      for (let i = 0; i < 21; i++) {
        const j = i === 0 ? 0 : ((i - 1) % 4) / 3;
        const gain = (1 + (c.tipGain - 1) * j) * c.noise;
        lm[i * 3] += (gaussian(r) * gain) / c.aspect;
        lm[i * 3 + 1] += gaussian(r) * gain;
        lm[i * 3 + 2] += (gaussian(r) * gain * c.zGain) / c.aspect;
        if (lm[i * 3] < -0.02 || lm[i * 3] > 1.02 || lm[i * 3 + 1] < -0.02 || lm[i * 3 + 1] > 1.02) outside++;
      }
      if (outside > 8) continue; // mostly out of frame: not detected
      const score = ov && key === this.hidden ? uniform(r, 0.4, 0.85) : clamp(0.92 + 0.03 * gaussian(r), 0.5, 0.99);
      out.push({ side, score, lm });
    }
    // handedness flips (more likely while the hands overlap), and both hands given one label
    if (this.flipLeft > 0) this.flipLeft--;
    else if (r() < c.labelFlip * (ov ? 3 : 1)) this.flipLeft = 1 + Math.floor(r() * 3);
    if (this.sameLeft > 0) this.sameLeft--;
    else if (ov && r() < c.labelFlip * 2) this.sameLeft = 1 + Math.floor(r() * 3);
    if (this.flipLeft > 0) for (const h of out) h.side = h.side === 'Left' ? 'Right' : 'Left';
    if (this.sameLeft > 0 && out.length === 2) out[1].side = out[0].side;
    // a left-hander does the mirror image (as recorded by the camera: labels swap and x flips)
    if (this.opts.mirror) for (const h of out) {
      h.side = h.side === 'Left' ? 'Right' : 'Left';
      for (let i = 0; i < 21; i++) h.lm[i * 3] = 1 - h.lm[i * 3];
    }
    return out;
  }

  /** Time of the next frame after `t`. */
  nextFrame(t: number): number {
    const dt = 1 / this.cam.fps;
    let next = t + dt * (1 + this.cam.frameJitter * (2 * this.rand() - 1));
    while (this.rand() < this.cam.frameDrop) next += dt;
    return next;
  }
}
