/**
 * What did the learner do wrong on this step?
 *
 * Grading says *whether* a step was right. A coach also has to say *what* was wrong, and how to
 * fix it. This module names the mistake by asking which **counterfactual** explains the
 * learner's attempt best. Each counterfactual is built from the expert's own frames for the
 * step, so it works for any skill learned from one video, with no training data:
 *
 *   right          the expert's step
 *   not-started    the step's start pose, held
 *   incomplete     the first half of the step, then held
 *   wrong-way      every hand's rotation and the hands' relative movement reversed
 *   ahead          straight to where the next step ends
 *   previous       the previous step again
 *   swapped-roles  the mirror image: the other hand leads
 *   hand-open      one hand flat and open throughout
 *   palm-flipped   one hand turned over (180° about the forearm)
 *   hand-still     one hand stays where it started, the other does its part
 *   wrong-fingers  index ↔ pinky and middle ↔ ring
 *
 * The learner's attempt (feature frames since the step began) is aligned to every template by
 * subsequence DTW: the template must be matched in full and end at the learner's current frame,
 * but may start anywhere (the learner may have wandered first). The cheapest template names the
 * mistake. Nothing close enough → `off-track` (doing something unrelated). The expert's own step
 * cheapest → `refine`: right movement, a detail is off, and the posture tip says which.
 */
import { FEAT_DIM, FINGERS, flexionAngles, frameDistance, HAND_DIM, OFF, OFF_INTER, OFF_MASK, POS_DIM } from './features';
import { StreamingDTW } from './dtw';
import { bestTip, type TipContext } from './tips';
import { N_LM, type Side } from './types';

export const MISTAKE_KINDS = [
  'not-started',
  'incomplete',
  'wrong-way',
  'ahead',
  'previous',
  'swapped-roles',
  'hand-open',
  'palm-flipped',
  'hand-still',
  'wrong-fingers',
  'off-track',
] as const;
export type MistakeKind = (typeof MISTAKE_KINDS)[number];

export interface Mistake {
  kind: MistakeKind | 'refine';
  /** the hand the tip is about (one-hand mistakes) */
  side?: Side;
  /** the finger the tip is about (wrong-fingers, some refine tips) */
  finger?: number;
  key: string;
  text: string;
  /** cost of the best template and the runner-up's margin over it (diagnostics) */
  cost: number;
  margin: number;
  /** every template's cost (diagnostics, eval traces) */
  costs: Record<string, number>;
}

export interface MistakeConfig {
  /** best template cost above which nothing explains the attempt: off-track */
  offTrack: number;
  /** "nearly, a detail is off" only while the right movement costs at most this */
  refineMax: number;
  /** the expert's own step wins if it is within this of the best mistake template */
  refineMargin: number;
  /** a hand counts as gripping (hand-open applies) if its mean flexion in the step is ≥ this (fraction of π) */
  gripMin: number;
  /** a hand counts as moving in the step (hand-still applies) if its pose changes by ≥ this */
  moveMin: number;
  /** learner frames kept for matching (subsampled from the attempt) */
  maxFrames: number;
  /** a movement template within this of "not started" wins the tie */
  tieMargin: number;
  /** above offTrack, a mistake still wins if it beats every other template by this much … */
  clearMargin: number;
  /** … and costs no more than this */
  offTrackHard: number;
  /**
   * "previous" needs movement late in the attempt: the second half of the window must stray from
   * the last frame by at least this fraction of the previous step's own range. Less, and the only
   * movement was the tail of the previous step: the learner has not started this one.
   */
  prevLateFrac: number;
  /**
   * The reversed step is named even when another template is nearly as cheap, if it explains the
   * attempt at most this well (cost) and at least `wrongWayGap` better than the step done right.
   */
  wrongWayMax: number;
  wrongWayGap: number;
}

export const DEFAULT_MISTAKE: MistakeConfig = {
  offTrack: 0.4,
  refineMax: 0.3,
  refineMargin: 0.02,
  gripMin: 0.18,
  moveMin: 0.35,
  maxFrames: 48,
  tieMargin: 0.02,
  clearMargin: 0.15,
  offTrackHard: 0.65,
  prevLateFrac: 0.3,
  wrongWayMax: 0.6,
  wrongWayGap: 0.25,
};

// ---------------------------------------------------------------- hand geometry in feature space

/** Joints 0..20 of one hand (wrist at the origin, palm units) from a feature vector. */
function joints(f: Float32Array, side: Side): Float64Array {
  const j = new Float64Array(N_LM * 3);
  const o = OFF[side];
  for (let i = 1; i < N_LM; i++) {
    j[i * 3] = f[o + (i - 1) * 3];
    j[i * 3 + 1] = f[o + (i - 1) * 3 + 1];
    j[i * 3 + 2] = f[o + (i - 1) * 3 + 2];
  }
  return j;
}

const angScratch = new Float64Array(15);
/** Writes joints back into the feature vector and recomputes the flexion angles. */
function setJoints(f: Float32Array, side: Side, j: Float64Array): void {
  const o = OFF[side];
  for (let i = 1; i < N_LM; i++) {
    f[o + (i - 1) * 3] = j[i * 3];
    f[o + (i - 1) * 3 + 1] = j[i * 3 + 1];
    f[o + (i - 1) * 3 + 2] = j[i * 3 + 2];
  }
  flexionAngles(j, angScratch);
  for (let k = 0; k < 15; k++) f[o + POS_DIM + k] = angScratch[k] / Math.PI;
}

const present = (f: Float32Array, side: Side) => f[OFF_MASK + (side === 'Left' ? 0 : 1)] > 0.5;

type V3 = [number, number, number];
const sub = (a: V3, b: V3): V3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const dot = (a: V3, b: V3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: V3, b: V3): V3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const norm = (a: V3): V3 => {
  const l = Math.hypot(a[0], a[1], a[2]) || 1;
  return [a[0] / l, a[1] / l, a[2] / l];
};
const pt = (j: Float64Array, i: number): V3 => [j[i * 3], j[i * 3 + 1], j[i * 3 + 2]];

/** Orthonormal palm frame (rows): across the knuckles, towards the middle knuckle, palm normal. */
function palmFrame(j: Float64Array): [V3, V3, V3] {
  const x = norm(sub(pt(j, 5), pt(j, 17)));
  const m = pt(j, 9);
  const y = norm(sub(m, [x[0] * dot(m, x), x[1] * dot(m, x), x[2] * dot(m, x)]));
  const z = cross(x, y);
  return [x, y, z];
}

/** Applies a 3×3 matrix (rows) to every joint. */
function rotate(j: Float64Array, r: [V3, V3, V3]): Float64Array {
  const out = new Float64Array(j.length);
  for (let i = 0; i < N_LM; i++) {
    const v = pt(j, i);
    out[i * 3] = dot(r[0], v);
    out[i * 3 + 1] = dot(r[1], v);
    out[i * 3 + 2] = dot(r[2], v);
  }
  return out;
}

/** Rows of Aᵀ·B for frames given as rows (A, B orthonormal): the rotation taking frame A to frame B is Bᵀ·A. */
function relRot(a: [V3, V3, V3], b: [V3, V3, V3]): [V3, V3, V3] {
  // R = Bᵀ A  (R maps a vector expressed in world coords from pose A to pose B)
  const r: [V3, V3, V3] = [
    [0, 0, 0],
    [0, 0, 0],
    [0, 0, 0],
  ];
  for (let i = 0; i < 3; i++)
    for (let k = 0; k < 3; k++) r[i][k] = b[0][i] * a[0][k] + b[1][i] * a[1][k] + b[2][i] * a[2][k];
  return r;
}

const transpose = (r: [V3, V3, V3]): [V3, V3, V3] => [
  [r[0][0], r[1][0], r[2][0]],
  [r[0][1], r[1][1], r[2][1]],
  [r[0][2], r[1][2], r[2][2]],
];

const CHAINS = [
  [0, 1, 2, 3, 4],
  [0, 5, 6, 7, 8],
  [0, 9, 10, 11, 12],
  [0, 13, 14, 15, 16],
  [0, 17, 18, 19, 20],
];

/** The same hand with every finger straight (bone lengths kept). */
function openHand(j: Float64Array): Float64Array {
  const out = Float64Array.from(j);
  for (const ch of CHAINS) {
    // straight along the first bone (wrist → knuckle; thumb: CMC → MCP)
    const base = ch[0] === 0 && ch[1] === 1 ? 1 : 0;
    const dir = norm(sub(pt(j, ch[base + 1]), pt(j, ch[base])));
    for (let k = base + 2; k < ch.length; k++) {
      const len = Math.hypot(...sub(pt(j, ch[k]), pt(j, ch[k - 1])));
      const p = pt(out, ch[k - 1]);
      out[ch[k] * 3] = p[0] + dir[0] * len;
      out[ch[k] * 3 + 1] = p[1] + dir[1] * len;
      out[ch[k] * 3 + 2] = p[2] + dir[2] * len;
    }
  }
  return out;
}

/** The hand turned over: 180° about the wrist → middle-knuckle axis. */
function flipHand(j: Float64Array): Float64Array {
  const k = norm(pt(j, 9));
  const out = new Float64Array(j.length);
  for (let i = 0; i < N_LM; i++) {
    const v = pt(j, i);
    const d = 2 * dot(v, k);
    out[i * 3] = d * k[0] - v[0];
    out[i * 3 + 1] = d * k[1] - v[1];
    out[i * 3 + 2] = d * k[2] - v[2];
  }
  return out;
}

/** Index ↔ pinky and middle ↔ ring: each finger bends the way its partner does. */
function swapFingers(j: Float64Array): Float64Array {
  const out = Float64Array.from(j);
  const pairs: [number, number][] = [
    [1, 4],
    [4, 1],
    [2, 3],
    [3, 2],
  ];
  for (const [f, g] of pairs) {
    const cf = CHAINS[f];
    const cg = CHAINS[g];
    const mf = pt(j, cf[1]);
    const mg = pt(j, cg[1]);
    for (let k = 2; k < 5; k++) {
      const d = sub(pt(j, cg[k]), mg);
      out[cf[k] * 3] = mf[0] + d[0];
      out[cf[k] * 3 + 1] = mf[1] + d[1];
      out[cf[k] * 3 + 2] = mf[2] + d[2];
    }
  }
  return out;
}

/** Mirror image (the other hand leads): hands swap and x flips. */
export function mirrorFeatures(f: Float32Array): Float32Array {
  const m = new Float32Array(FEAT_DIM);
  for (let s = 0; s < 2; s++) {
    const from = s * HAND_DIM;
    const to = (1 - s) * HAND_DIM;
    for (let i = 0; i < POS_DIM; i += 3) {
      m[to + i] = -f[from + i];
      m[to + i + 1] = f[from + i + 1];
      m[to + i + 2] = f[from + i + 2];
    }
    for (let k = 0; k < 15; k++) m[to + POS_DIM + k] = f[from + POS_DIM + k];
  }
  m[OFF_INTER] = f[OFF_INTER];
  m[OFF_INTER + 1] = -f[OFF_INTER + 1];
  m[OFF_INTER + 2] = -f[OFF_INTER + 2];
  m[OFF_MASK] = f[OFF_MASK + 1];
  m[OFF_MASK + 1] = f[OFF_MASK];
  return m;
}

const mapHand = (f: Float32Array, side: Side, fn: (j: Float64Array) => Float64Array): Float32Array => {
  if (!present(f, side)) return f;
  const g = Float32Array.from(f);
  setJoints(g, side, fn(joints(f, side)));
  return g;
};

function lerpFeat(a: Float32Array, b: Float32Array, u: number): Float32Array {
  const out = new Float32Array(FEAT_DIM);
  for (let i = 0; i < FEAT_DIM; i++) out[i] = a[i] + (b[i] - a[i]) * u;
  out[OFF_MASK] = u < 0.5 ? a[OFF_MASK] : b[OFF_MASK];
  out[OFF_MASK + 1] = u < 0.5 ? a[OFF_MASK + 1] : b[OFF_MASK + 1];
  return out;
}

/** How much one hand's pose changes over a step (rotation in radians + flexion + relative travel). */
function handChange(step: readonly Float32Array[], side: Side): number {
  const a = step[0];
  let best = 0;
  if (!present(a, side)) return 0;
  const fa = palmFrame(joints(a, side));
  for (const b of step) {
    if (!present(b, side)) continue;
    const r = relRot(fa, palmFrame(joints(b, side)));
    const ang = Math.acos(Math.max(-1, Math.min(1, (r[0][0] + r[1][1] + r[2][2] - 1) / 2)));
    let flex = 0;
    for (let k = 0; k < 15; k++) flex += Math.abs(b[OFF[side] + POS_DIM + k] - a[OFF[side] + POS_DIM + k]);
    best = Math.max(best, ang + (flex / 15) * 4);
  }
  return best;
}

function meanFlex(step: readonly Float32Array[], side: Side): number {
  let s = 0;
  let n = 0;
  for (const f of step) {
    if (!present(f, side)) continue;
    for (let k = 3; k < 15; k++) s += f[OFF[side] + POS_DIM + k];
    n += 12;
  }
  return n ? s / n : 0;
}

// ---------------------------------------------------------------- templates

export interface Template {
  /** template id: a mistake kind, optionally with a side ("hand-open:Left") */
  id: string;
  kind: MistakeKind | 'right';
  side?: Side;
  frames: Float32Array[];
}

/** Every counterfactual for one step, from the expert's features (prev / next steps may be empty). */
export function buildTemplates(
  step: readonly Float32Array[],
  prev: readonly Float32Array[] | null,
  next: readonly Float32Array[] | null,
  cfg: MistakeConfig = DEFAULT_MISTAKE,
): Template[] {
  if (!step.length) return [];
  const out: Template[] = [];
  const n = step.length;
  const s0 = step[0];
  const sides = (['Left', 'Right'] as const).filter((s) => step.some((f) => present(f, s)));
  const twoHanded = sides.length === 2;
  out.push({ id: 'right', kind: 'right', frames: [...step] });
  out.push({ id: 'not-started', kind: 'not-started', frames: [s0, s0, s0] });
  if (n >= 4) out.push({ id: 'incomplete', kind: 'incomplete', frames: step.slice(0, Math.ceil(n / 2)) });

  // wrong way: each hand turns the other way from where it started, and the hands' relative
  // movement reverses; finger shapes follow the expert
  const frames0 = new Map(sides.map((s) => [s, present(s0, s) ? palmFrame(joints(s0, s)) : null]));
  out.push({
    id: 'wrong-way',
    kind: 'wrong-way',
    frames: step.map((f) => {
      const g = Float32Array.from(f);
      for (const s of sides) {
        const f0 = frames0.get(s);
        if (!f0 || !present(f, s)) continue;
        const j = joints(f, s);
        const r = relRot(f0, palmFrame(j));
        const back = transpose(r);
        setJoints(g, s, rotate(rotate(j, back), back));
      }
      for (let k = 0; k < 3; k++) g[OFF_INTER + k] = 2 * s0[OFF_INTER + k] - f[OFF_INTER + k];
      return g;
    }),
  });

  if (next && next.length) {
    const end = next[next.length - 1];
    out.push({ id: 'ahead', kind: 'ahead', frames: [0, 0.25, 0.5, 0.75, 1].map((u) => lerpFeat(s0, end, u)) });
  }
  if (prev && prev.length) out.push({ id: 'previous', kind: 'previous', frames: [...prev] });
  if (twoHanded) out.push({ id: 'swapped-roles', kind: 'swapped-roles', frames: step.map(mirrorFeatures) });

  for (const s of sides) {
    if (meanFlex(step, s) >= cfg.gripMin) out.push({ id: `hand-open:${s}`, kind: 'hand-open', side: s, frames: step.map((f) => mapHand(f, s, openHand)) });
    out.push({ id: `palm-flipped:${s}`, kind: 'palm-flipped', side: s, frames: step.map((f) => mapHand(f, s, flipHand)) });
    if (twoHanded && present(s0, s) && handChange(step, s) >= cfg.moveMin) {
      out.push({
        id: `hand-still:${s}`,
        kind: 'hand-still',
        side: s,
        frames: step.map((f) => {
          const g = Float32Array.from(f);
          const o = OFF[s];
          for (let k = 0; k < HAND_DIM; k++) g[o + k] = s0[o + k];
          // only one hand moves: half the relative movement
          for (let k = 0; k < 3; k++) g[OFF_INTER + k] = (s0[OFF_INTER + k] + f[OFF_INTER + k]) / 2;
          return g;
        }),
      });
    }
  }
  out.push({ id: 'wrong-fingers', kind: 'wrong-fingers', frames: step.map((f) => sides.reduce((g, s) => mapHand(g, s, swapFingers), f)) });

  // drop templates indistinguishable from the expert's own step (e.g. swapping fingers on a fist)
  const right = out[0].frames;
  return out.filter((t, i) => i === 0 || meanFrameGap(t.frames, right) > 0.08);
}

/** Mean distance between two sequences sampled at the same relative times. */
function meanFrameGap(a: readonly Float32Array[], b: readonly Float32Array[]): number {
  const n = 8;
  let s = 0;
  for (let i = 0; i < n; i++) {
    const u = i / (n - 1);
    s += frameDistance(a[Math.round(u * (a.length - 1))], b[Math.round(u * (b.length - 1))]);
  }
  return s / n;
}

// ---------------------------------------------------------------- matching

/** Cost of explaining the learner's frames by a template ending at the last learner frame. */
export function templateCost(learner: readonly Float32Array[], tpl: readonly Float32Array[]): number {
  const dtw = new StreamingDTW(tpl, frameDistance);
  let st = null;
  for (let i = 0; i < learner.length; i++) st = dtw.push(learner[i], i);
  return st ? st.fullCost : Infinity;
}

/** Evenly subsampled copy (keeps the last frame). */
function subsample<T>(xs: readonly T[], max: number): T[] {
  if (xs.length <= max) return [...xs];
  const out: T[] = [];
  for (let i = 0; i < max; i++) out.push(xs[Math.round((i * (xs.length - 1)) / (max - 1))]);
  return out;
}

export interface DiagnoseInput {
  /** learner feature frames of this attempt, oldest first */
  learner: readonly Float32Array[];
  templates: readonly Template[];
  /** the step's expert frames (for refine tips and the finger called out) */
  expert: readonly Float32Array[];
  /** step label, for the tip */
  label: string;
  ctx?: TipContext;
  cfg?: MistakeConfig;
  /** the learner never held still during the attempt (diagnosed on the long timer): not "not started" */
  moving?: boolean;
}

/** How far the frames stray from where they start (max feature distance from the first frame). */
export function excursion(frames: readonly Float32Array[]): number {
  if (!frames.length) return 0;
  const a = frames[0];
  let m = 0;
  for (const f of frames) m = Math.max(m, frameDistance(a, f));
  return m;
}

export function diagnoseAttempt(inp: DiagnoseInput): Mistake | null {
  const cfg = inp.cfg ?? DEFAULT_MISTAKE;
  if (!inp.learner.length || !inp.templates.length) return null;
  const learner = subsample(inp.learner, cfg.maxFrames);
  const costs: Record<string, number> = {};
  let best: Template | null = null;
  let bestC = Infinity;
  let second = Infinity;
  let rightC = Infinity;
  for (const t of inp.templates) {
    const c = templateCost(learner, t.frames);
    costs[t.id] = Math.round(c * 1000) / 1000;
    if (t.kind === 'right') {
      rightC = c;
      continue;
    }
    // someone who kept moving for the whole attempt has started; holding the start pose only
    // matches the moments they pass back through it
    if (inp.moving && t.kind === 'not-started') continue;
    if (c < bestC) {
      second = bestC;
      bestC = c;
      best = t;
    } else if (c < second) second = c;
  }
  const prevT = inp.templates.find((t) => t.kind === 'previous');
  const lx = excursion(learner);
  const px = prevT ? excursion(prevT.frames) : 0;
  costs['@lx'] = Math.round(lx * 1000) / 1000;
  costs['@px'] = Math.round(px * 1000) / 1000;
  const lastF = learner[learner.length - 1];
  let late = 0;
  for (let i = Math.floor(learner.length / 2); i < learner.length; i++) late = Math.max(late, frameDistance(learner[i], lastF));
  costs['@late'] = Math.round(late * 1000) / 1000;
  const rightT = inp.templates.find((t) => t.kind === 'right');
  const rx = rightT ? excursion(rightT.frames) : 0;
  costs['@rx'] = Math.round(rx * 1000) / 1000;
  // holding the start pose and ending there after a movement look alike at the end: when they
  // are nearly as cheap, the template that also explains the movement wins
  const stillLate = !!prevT && late < cfg.prevLateFrac * px;
  if (best?.kind === 'previous' && stillLate) {
    const ns = inp.templates.find((t) => t.kind === 'not-started');
    if (ns && !inp.moving) {
      best = ns;
      bestC = costs[ns.id];
      second = costs[prevT.id];
    }
  } else if (best?.kind === 'not-started' && !stillLate) {
    let alt: Template | null = null;
    let altC = Infinity;
    for (const t of inp.templates) {
      if (t.kind === 'right' || t.kind === 'not-started') continue;
      const c = costs[t.id];
      if (c < altC) {
        altC = c;
        alt = t;
      }
    }
    if (alt && alt.kind === 'previous' && altC - bestC <= cfg.tieMargin) {
      second = bestC;
      bestC = altC;
      best = alt;
    }
  }
  const word = inp.ctx?.sideWord ?? ((s: Side) => s.toLowerCase());
  const last = inp.learner[inp.learner.length - 1];
  const margin = Number.isFinite(second) ? second - bestC : 1;
  // nothing explains the attempt well, and no mistake explains it clearly better than the others
  const reversed = best?.kind === 'wrong-way' && bestC <= cfg.wrongWayMax && rightC - bestC >= cfg.wrongWayGap;
  const clear = reversed || (best && bestC <= cfg.offTrackHard && margin >= cfg.clearMargin && bestC + cfg.clearMargin <= rightC);
  if (Math.min(bestC, rightC) > cfg.offTrack && !clear) {
    return { kind: 'off-track', key: 'off-track', text: `That's not this step. Watch the ghost do "${inp.label}", then copy it.`, cost: Math.min(bestC, rightC), margin, costs };
  }
  // "nearly" needs the right movement to explain the attempt well; one that only just fits, with
  // no mistake fitting clearly better, is not this step at all
  if (best && rightC <= bestC + cfg.refineMargin && rightC > cfg.refineMax && !clear) {
    return { kind: 'off-track', key: 'off-track', text: `That's not this step. Watch the ghost do "${inp.label}", then copy it.`, cost: rightC, margin, costs };
  }
  if (!best || rightC <= bestC + cfg.refineMargin) {
    // the right movement explains it best: a detail is off
    const tip = bestTip(last, nearestExpert(last, inp.expert), inp.ctx);
    return {
      kind: 'refine',
      key: tip?.key ?? 'refine',
      text: tip?.text ?? `Nearly: match the ghost's end pose for "${inp.label}".`,
      cost: rightC,
      margin: bestC - rightC,
      costs,
    };
  }
  const side = best.side;
  const sw = side ? word(side) : '';
  const m: Mistake = { kind: best.kind as MistakeKind, side, key: best.id, text: '', cost: bestC, margin, costs };
  switch (best.kind) {
    case 'not-started':
      m.text = `Start the move: ${inp.label}. Follow the ghost.`;
      break;
    case 'incomplete':
      m.text = 'Keep going: finish the move all the way to the ghost’s end pose.';
      break;
    case 'wrong-way':
      m.text = 'Other way: turn and move the opposite direction, like the ghost.';
      break;
    case 'ahead':
      m.text = `That’s the next step. First: ${inp.label}.`;
      break;
    case 'previous':
      m.text = `That’s the step before again. Now: ${inp.label}.`;
      break;
    case 'swapped-roles': {
      const lead = leadHand(inp.expert);
      m.side = lead;
      m.text = lead ? `Swap roles: your ${word(lead)} hand leads this step.` : 'Swap roles: the other hand leads this step.';
      break;
    }
    case 'hand-open':
      m.text = `Close your ${sw} hand: grip like the ghost.`;
      break;
    case 'palm-flipped':
      m.text = `Turn your ${sw} hand over: palm the other way.`;
      break;
    case 'hand-still':
      m.text = `Move your ${sw} hand too: follow the ghost with it.`;
      break;
    case 'wrong-fingers': {
      const ex = nearestExpert(last, inp.expert);
      const pick = worstFinger(last, ex);
      if (pick) {
        m.side = pick.side;
        m.finger = pick.finger;
        m.text = pick.more ? `Wrong fingers: bend your ${word(pick.side)} ${FINGERS[pick.finger]}, like the ghost.` : `Wrong fingers: straighten your ${word(pick.side)} ${FINGERS[pick.finger]}, like the ghost.`;
      } else m.text = 'Wrong fingers: copy which fingers the ghost bends.';
      break;
    }
  }
  return m;
}

/** Expert frame of the step closest to the learner's pose. */
function nearestExpert(f: Float32Array, expert: readonly Float32Array[]): Float32Array {
  let best = expert[expert.length - 1];
  let bc = Infinity;
  for (const e of expert) {
    const c = frameDistance(f, e);
    if (c < bc) {
      bc = c;
      best = e;
    }
  }
  return best;
}

/** The finger (not the thumb) whose curl is furthest from the expert's, with the hand it is on. */
function worstFinger(u: Float32Array, e: Float32Array): { side: Side; finger: number; more: boolean } | null {
  let best: { side: Side; finger: number; more: boolean } | null = null;
  let bd = 0;
  for (const s of ['Left', 'Right'] as const) {
    if (!present(u, s) || !present(e, s)) continue;
    for (let f = 1; f < 5; f++) {
      let d = 0;
      for (let k = 0; k < 3; k++) d += u[OFF[s] + POS_DIM + f * 3 + k] - e[OFF[s] + POS_DIM + f * 3 + k];
      if (Math.abs(d) > bd) {
        bd = Math.abs(d);
        best = { side: s, finger: f, more: d < 0 };
      }
    }
  }
  return best;
}

/** The hand that changes most over the step. */
export function leadHand(step: readonly Float32Array[]): Side | undefined {
  if (!step.length) return undefined;
  const l = handChange(step, 'Left');
  const r = handChange(step, 'Right');
  if (!l && !r) return undefined;
  return r >= l ? 'Right' : 'Left';
}
