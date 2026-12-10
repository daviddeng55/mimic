/**
 * Skills used by the grading eval (see EVAL.md).
 *
 * Each skill is a keyframe script in the fixture's hand model. Convention (same as
 * `squareKnotScript`): keys[0] is the start pose, keys[1] holds it, and every step is a run of
 * motion keyframes ending at `stepEnds[k]`, followed by exactly one hold keyframe.
 *
 * Expert packs are built the way the extractor builds a real one: landmarks with MediaPipe-like
 * noise sampled at 15 fps → gap fill → smoothing → pause segmentation.
 */
import { renderScript, squareKnotScript, SQUARE_KNOT_LABELS, type HandPose, type Keyframe, type TwoHandPose } from '../core/fixture';
import { segmentByPauses } from '../core/segment';
import { compactFrames } from '../core/skillpack';
import { fillGaps, smoothFrames } from '../core/smooth';
import type { SkillPack, Step } from '../core/types';

export type HandKey = 'L' | 'R';
export type Curl = HandPose['curl'];

/** Ways a learner gets a step wrong. Every kind is a structural technique error, not sloppiness. */
export const WRONG_KINDS = [
  'static', // does not perform the step (holds the start pose)
  'half', // stops partway through the step
  'mirror-roles', // the other hand leads (mirror image of the step): e.g. left over right instead of right over left
  'wrong-direction', // moves the opposite way
  'skip', // does the next step's motion instead
  'repeat-prev', // repeats the previous step's motion
  'open-hand', // one hand stays flat and open where it should grip
  'flip-palm', // one hand turned the wrong way round
  'freeze-hand', // one hand does its part, the other never moves
  'wrong-finger', // the wrong fingers (hand signs)
  'wave', // something unrelated: open hands waving
] as const;
export type WrongKind = (typeof WRONG_KINDS)[number];

export interface SkillScript {
  id: string;
  name: string;
  keys: Keyframe[];
  stepEnds: number[];
  labels: string[];
  hands: HandKey[];
  wrongKinds: readonly WrongKind[];
}

export interface StepSpan {
  /** first motion keyframe */
  first: number;
  /** last motion keyframe */
  last: number;
  start: TwoHandPose;
  end: TwoHandPose;
  motion: Keyframe[];
}

export function stepSpan(s: SkillScript, k: number): StepSpan {
  const first = k === 0 ? 2 : s.stepEnds[k - 1] + 2;
  const last = s.stepEnds[k];
  return { first, last, start: s.keys[first - 1].pose, end: s.keys[last].pose, motion: s.keys.slice(first, last + 1) };
}

// ---------------------------------------------------------------- pose-space distance (model-independent)

/**
 * How different two hand poses are, in the hand model's own parameters (not the grader's
 * features): 1 ≈ one hand length of travel, or ~29° of rotation, or a total curl change of 1
 * (two fingers half-way), or a spread change of 1.
 */
export function poseDiff(a: HandPose | null, b: HandPose | null): number {
  if (!a || !b) return a === b ? 0 : 10;
  const size = (a.size + b.size) / 2;
  const pos = Math.hypot(a.x - b.x, a.y - b.y) / size;
  const rot = (Math.abs(a.yaw - b.yaw) + Math.abs(a.pitch - b.pitch) + Math.abs(wrapAngle(a.roll - b.roll))) / 0.5;
  let curl = 0;
  for (let i = 0; i < 5; i++) curl += Math.abs(a.curl[i] - b.curl[i]);
  return pos + rot + curl + Math.abs(a.spread - b.spread);
}

function wrapAngle(x: number): number {
  return Math.atan2(Math.sin(x), Math.cos(x));
}

/** Largest per-hand difference between two two-hand poses. */
export function twoPoseDiff(a: TwoHandPose, b: TwoHandPose): number {
  return Math.max(poseDiff(a.L, b.L), poseDiff(a.R, b.R));
}

// ---------------------------------------------------------------- skills

const OPEN: Curl = [0.05, 0.05, 0.05, 0.05, 0.05];
const PINCH: Curl = [0.45, 0.5, 0.7, 0.75, 0.8];
const GRIP: Curl = [0.6, 0.75, 0.85, 0.9, 0.9];
const FIST: Curl = [0.75, 0.95, 1, 1, 1];

export function squareKnotSkill(): SkillScript {
  const { keys, stepEnds } = squareKnotScript();
  return {
    id: 'square-knot',
    name: 'Square knot',
    keys,
    stepEnds,
    labels: SQUARE_KNOT_LABELS,
    hands: ['L', 'R'],
    wrongKinds: ['static', 'half', 'mirror-roles', 'wrong-direction', 'skip', 'repeat-prev', 'open-hand', 'flip-palm', 'freeze-hand', 'wave'],
  };
}

/** One-handed finger sequence: fist, point, V, thumbs up, open with the palm turned away. */
export function handSignsSkill(): SkillScript {
  const POINT: Curl = [0.85, 0.04, 1, 1, 1];
  const VEE: Curl = [0.85, 0.04, 0.04, 1, 1];
  const THUMB: Curl = [0.02, 1, 1, 1, 1];
  const sign = (o: Partial<HandPose> = {}): TwoHandPose => ({ R: { x: 0.8, y: 0.6, size: 0.15, yaw: 0, pitch: 0.15, roll: 0.1, curl: OPEN, spread: 1, ...o }, L: null });
  const hold = (pose: TwoHandPose): Keyframe => ({ dur: 0.9, pose, hold: true });
  const k1 = sign({ curl: FIST, spread: 0.5 });
  const k2 = sign({ curl: POINT, spread: 0.5, roll: 0.3 });
  const k3 = sign({ curl: VEE, spread: 1.4, roll: 0.2 });
  const k4 = sign({ curl: THUMB, spread: 0.5, roll: 1.45 });
  const k5 = sign({ curl: OPEN, spread: 1.1, roll: 0.1, yaw: 2.2 });
  const keys: Keyframe[] = [
    { dur: 0, pose: sign() },
    { dur: 1, pose: sign(), hold: true },
    { dur: 0.45, pose: sign({ curl: [0.4, 0.5, 0.55, 0.55, 0.6], spread: 0.8 }) },
    { dur: 0.45, pose: k1 },
    hold(k1),
    { dur: 0.4, pose: sign({ curl: [0.8, 0.5, 1, 1, 1], spread: 0.5, roll: 0.2 }) },
    { dur: 0.45, pose: k2 },
    hold(k2),
    { dur: 0.4, pose: sign({ curl: [0.85, 0.04, 0.5, 1, 1], spread: 0.8, roll: 0.25 }) },
    { dur: 0.45, pose: k3 },
    hold(k3),
    { dur: 0.5, pose: sign({ curl: [0.4, 0.6, 0.6, 1, 1], spread: 0.8, roll: 0.8 }) },
    { dur: 0.55, pose: k4 },
    hold(k4),
    { dur: 0.55, pose: sign({ curl: [0.2, 0.5, 0.5, 0.5, 0.5], roll: 0.8, yaw: 0.8 }) },
    { dur: 0.6, pose: k5 },
    hold(k5),
  ];
  return {
    id: 'hand-signs',
    name: 'Hand signs (one hand)',
    keys,
    stepEnds: [3, 6, 9, 12, 15],
    labels: ['Make a fist', 'Point with your index finger', 'Add the middle finger (V)', 'Thumbs up', 'Open and turn the palm away'],
    hands: ['R'],
    wrongKinds: ['static', 'half', 'wrong-direction', 'skip', 'repeat-prev', 'open-hand', 'flip-palm', 'wrong-finger', 'wave'],
  };
}

/**
 * Two hands: the left holds a cord end still while the right wraps it around a post in four
 * quarter turns, then both pull it tight. Steps differ mostly in where the right hand is
 * relative to the left (the inter-hand term) and in its wrist turn.
 */
export function wrapSkill(): SkillScript {
  const C = [0.84, 0.58];
  const R = 0.17;
  const holdL: HandPose = { x: 1.26, y: 0.6, size: 0.13, yaw: 0, pitch: 0.5, roll: 0.35, curl: GRIP, spread: 0.6 };
  const around = (deg: number, o: Partial<HandPose> = {}): HandPose => {
    const th = (deg * Math.PI) / 180;
    return { x: C[0] + R * Math.cos(th), y: C[1] - R * Math.sin(th), size: 0.13, yaw: 0.3 * Math.sin(th), pitch: 0.5 + 0.35 * Math.sin(th), roll: 0.2 + 0.6 * Math.cos(th), curl: PINCH, spread: 0.6, ...o };
  };
  const w = (deg: number): TwoHandPose => ({ R: around(deg), L: holdL });
  const hold = (pose: TwoHandPose): Keyframe => ({ dur: 0.8, pose, hold: true });
  const pull1: TwoHandPose = { R: around(540, { x: 0.58, curl: GRIP }), L: { ...holdL, curl: FIST } };
  const pull2: TwoHandPose = { R: around(540, { x: 0.44, curl: FIST, roll: -0.2 }), L: { ...holdL, x: 1.36, curl: FIST } };
  const keys: Keyframe[] = [
    { dur: 0, pose: w(180) },
    { dur: 1, pose: w(180), hold: true },
    { dur: 0.5, pose: w(225) },
    { dur: 0.5, pose: w(270) },
    hold(w(270)),
    { dur: 0.5, pose: w(315) },
    { dur: 0.5, pose: w(360) },
    hold(w(360)),
    { dur: 0.5, pose: w(405) },
    { dur: 0.5, pose: w(450) },
    hold(w(450)),
    { dur: 0.5, pose: w(495) },
    { dur: 0.5, pose: w(540) },
    hold(w(540)),
    { dur: 0.5, pose: pull1 },
    { dur: 0.5, pose: pull2 },
    hold(pull2),
  ];
  return {
    id: 'wrap',
    name: 'Wrap a cord round a post',
    keys,
    stepEnds: [3, 6, 9, 12, 15],
    labels: ['Under the post', 'Round the far side', 'Over the top', 'Back to the start', 'Pull it tight'],
    hands: ['L', 'R'],
    wrongKinds: ['static', 'half', 'mirror-roles', 'wrong-direction', 'skip', 'repeat-prev', 'open-hand', 'flip-palm', 'wave'],
  };
}

/**
 * Held out: never used to tune anything. Two hands fold a cloth: grip the near corners, lift
 * them together, fold over (wrists turn), let go and press flat, smooth outwards.
 */
export function foldSkill(): SkillScript {
  const hand = (side: 'L' | 'R', o: Partial<HandPose> = {}): HandPose => ({ x: side === 'L' ? 1.3 : 0.5, y: 0.66, size: 0.14, yaw: 0, pitch: 1.0, roll: side === 'L' ? -0.2 : 0.2, curl: OPEN, spread: 1, ...o });
  const both = (l: Partial<HandPose>, r: Partial<HandPose>): TwoHandPose => ({ L: hand('L', l), R: hand('R', r) });
  const hold = (pose: TwoHandPose): Keyframe => ({ dur: 0.8, pose, hold: true });
  const start = both({}, {});
  const k1 = both({ curl: PINCH, spread: 0.6 }, { curl: PINCH, spread: 0.6 });
  const k2 = both({ x: 1.08, y: 0.46, curl: PINCH, spread: 0.6, pitch: 0.6 }, { x: 0.72, y: 0.46, curl: PINCH, spread: 0.6, pitch: 0.6 });
  const k3 = both({ x: 1.05, y: 0.6, curl: PINCH, spread: 0.6, pitch: 0.2, roll: -1.0 }, { x: 0.75, y: 0.6, curl: PINCH, spread: 0.6, pitch: 0.2, roll: 1.0 });
  const k4 = both({ x: 1.05, y: 0.64, pitch: 1.1, roll: -0.2 }, { x: 0.75, y: 0.64, pitch: 1.1, roll: 0.2 });
  const k5 = both({ x: 1.34, y: 0.64, pitch: 1.1, roll: -0.3, spread: 1.3 }, { x: 0.46, y: 0.64, pitch: 1.1, roll: 0.3, spread: 1.3 });
  const mid = (a: TwoHandPose, b: TwoHandPose): TwoHandPose => {
    const m = (p: HandPose, q: HandPose): HandPose => ({ ...q, x: (p.x + q.x) / 2, y: (p.y + q.y) / 2, pitch: (p.pitch + q.pitch) / 2, roll: (p.roll + q.roll) / 2, yaw: (p.yaw + q.yaw) / 2, spread: (p.spread + q.spread) / 2, curl: p.curl.map((c, i) => (c + q.curl[i]) / 2) as HandPose['curl'] });
    return { L: m(a.L!, b.L!), R: m(a.R!, b.R!) };
  };
  const keys: Keyframe[] = [
    { dur: 0, pose: start },
    { dur: 1, pose: start, hold: true },
    { dur: 0.45, pose: mid(start, k1) },
    { dur: 0.45, pose: k1 },
    hold(k1),
    { dur: 0.5, pose: mid(k1, k2) },
    { dur: 0.5, pose: k2 },
    hold(k2),
    { dur: 0.5, pose: mid(k2, k3) },
    { dur: 0.5, pose: k3 },
    hold(k3),
    { dur: 0.45, pose: mid(k3, k4) },
    { dur: 0.45, pose: k4 },
    hold(k4),
    { dur: 0.5, pose: mid(k4, k5) },
    { dur: 0.5, pose: k5 },
    hold(k5),
  ];
  return {
    id: 'fold',
    name: 'Fold a cloth (held out)',
    keys,
    stepEnds: [3, 6, 9, 12, 15],
    labels: ['Pinch both near corners', 'Lift them together', 'Fold over', 'Let go and press flat', 'Smooth outwards'],
    hands: ['L', 'R'],
    wrongKinds: ['static', 'half', 'wrong-direction', 'skip', 'repeat-prev', 'open-hand', 'flip-palm', 'freeze-hand', 'wave'],
  };
}

/** The last skill (fold) is held out: it has experts only in the holdout split. */
export const SKILLS: readonly SkillScript[] = [squareKnotSkill(), handSignsSkill(), wrapSkill(), foldSkill()];

export function skillById(id: string): SkillScript {
  const s = SKILLS.find((x) => x.id === id);
  if (!s) throw new Error(`unknown skill ${id}`);
  return s;
}

// ---------------------------------------------------------------- expert packs

export interface ExpertSpec {
  id: string;
  skill: string;
  seed: number;
  /** expert anatomy */
  finger?: number;
  thumb?: number;
  /** landmark noise of the expert video (image heights) */
  noise?: number;
  /** use the shipped demo pack (square knot only) */
  shipped?: boolean;
}

/**
 * Builds an expert pack like the extractor: 15 fps landmarks with tracking noise, gaps filled,
 * smoothed, split at pauses. Falls back to the script's true step boundaries (padded like the
 * segmenter) when segmentation does not find the right number of steps.
 */
export function buildExpertPack(spec: ExpertSpec, shippedDemo?: () => SkillPack): { pack: SkillPack; segmented: boolean } {
  if (spec.shipped) {
    if (!shippedDemo) throw new Error('shipped pack needs the demo pack');
    return { pack: shippedDemo(), segmented: false };
  }
  const skill = skillById(spec.skill);
  const fps = 15;
  const aspect = 16 / 9;
  const seq = renderScript(skill.keys, {
    fps,
    aspect,
    seed: spec.seed,
    noise: spec.noise ?? 0.0025,
    tremor: 0.0008,
    poseError: 0.1,
    timeWarp: 0.1,
    anatomy: { finger: spec.finger ?? 1, thumb: spec.thumb ?? 1 },
  });
  const frames = smoothFrames(fillGaps(seq.frames, Math.round(fps * 0.2)), 1);
  const seg = segmentByPauses(frames, { fps, aspect, view: 'facing' });
  let segmented = seg.steps.length === skill.stepEnds.length;
  let bounds = seg.steps.map((s) => ({ start: s.start, end: s.end }));
  if (!segmented) {
    // the script's own boundaries, padded like the segmenter does
    const pad = Math.round(0.15 * fps);
    bounds = skill.stepEnds.map((endKey, k) => {
      const t0 = seq.keyTimes[stepSpan(skill, k).first - 1];
      const t1 = seq.keyTimes[endKey];
      return { start: Math.max(0, Math.round(t0 * fps) - pad), end: Math.min(frames.length, Math.round(t1 * fps) + pad) };
    });
    segmented = false;
  }
  const steps: Step[] = bounds.map((b, i) => ({ index: i, label: skill.labels[i], start: b.start, end: b.end }));
  const pack: SkillPack = {
    format: 'mimic.skillpack',
    version: 2,
    id: `eval-${spec.id}`,
    name: `${skill.name} (eval expert ${spec.id})`,
    description: 'Synthetic expert for the grading eval.',
    createdAt: new Date(0).toISOString(),
    source: { fileName: 'synthetic', durationSec: seq.duration, width: 1280, height: 720, view: 'facing', synthetic: true },
    fps,
    frames: compactFrames(frames),
    steps,
  };
  return { pack, segmented };
}
