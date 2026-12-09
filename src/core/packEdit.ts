/**
 * Pure editing operations on a skill pack's steps. Every operation returns a new, re-indexed,
 * ordered list in which pose steps never overlap and always span at least MIN_FRAMES frames.
 */
import { DEFAULT_C50 } from './scoring';
import { DEFAULT_COACH } from './coachEngine';
import type { AngleCheck, SkillPack, Step } from './types';

export const MIN_FRAMES = 2;

const isPose = (s: Step) => !s.angle || s.end > s.start;

export function reindex(steps: readonly Step[]): Step[] {
  return steps.map((s, i) => ({ ...s, index: i }));
}

/** Neighbouring pose steps' limits for step i (angle steps without frames do not constrain). */
function limits(steps: readonly Step[], i: number, n: number): { lo: number; hi: number } {
  let lo = 0;
  let hi = n;
  for (let k = i - 1; k >= 0; k--)
    if (isPose(steps[k])) {
      lo = steps[k].end;
      break;
    }
  for (let k = i + 1; k < steps.length; k++)
    if (isPose(steps[k])) {
      hi = steps[k].start;
      break;
    }
  return { lo, hi };
}

/** Moves one edge of step i to `frame`, clamped between its neighbours and its other edge. */
export function moveBoundary(steps: readonly Step[], i: number, edge: 'start' | 'end', frame: number, nFrames: number): Step[] {
  const s = steps[i];
  if (!s || !isPose(s)) return reindex(steps);
  const { lo, hi } = limits(steps, i, nFrames);
  const f = Math.round(frame);
  const next = { ...s };
  if (edge === 'start') next.start = Math.max(lo, Math.min(s.end - MIN_FRAMES, f));
  else next.end = Math.min(hi, Math.max(s.start + MIN_FRAMES, f));
  return reindex(steps.map((x, k) => (k === i ? next : x)));
}

/** Splits pose step i at `frame` (both halves keep at least MIN_FRAMES). Returns the input when impossible. */
export function splitStep(steps: readonly Step[], i: number, frame: number): Step[] {
  const s = steps[i];
  const f = Math.round(frame);
  if (!s || !isPose(s) || f < s.start + MIN_FRAMES || f > s.end - MIN_FRAMES) return reindex(steps);
  const a: Step = { ...s, end: f };
  const b: Step = { ...s, index: 0, start: f, label: `${s.label} (b)`, tip: undefined };
  return reindex([...steps.slice(0, i), a, b, ...steps.slice(i + 1)]);
}

/** Merges step i with step i + 1 (pose steps only): the union keeps i's label, tip and tolerances. */
export function mergeNext(steps: readonly Step[], i: number): Step[] {
  const a = steps[i];
  const b = steps[i + 1];
  if (!a || !b || !isPose(a) || !isPose(b)) return reindex(steps);
  return reindex([...steps.slice(0, i), { ...a, end: b.end }, ...steps.slice(i + 2)]);
}

export function deleteStep(steps: readonly Step[], i: number): Step[] {
  return reindex(steps.filter((_, k) => k !== i));
}

/** Moves step i up or down. Only angle steps without frames can move freely; pose steps keep video order. */
export function moveStep(steps: readonly Step[], i: number, dir: -1 | 1): Step[] {
  const j = i + dir;
  if (j < 0 || j >= steps.length) return reindex(steps);
  const a = steps[i];
  const b = steps[j];
  if (isPose(a) && isPose(b)) return reindex(steps);
  const out = [...steps];
  out[i] = b;
  out[j] = a;
  return anchorAngleSteps(out);
}

/** Frame-less angle steps sit at the end of the step before them (keeps `start` monotone for the timeline). */
function anchorAngleSteps(steps: readonly Step[]): Step[] {
  let prev = 0;
  return reindex(
    steps.map((s) => {
      if (!isPose(s)) return { ...s, start: prev, end: prev };
      prev = s.end;
      return s;
    }),
  );
}

export function addAngleStep(steps: readonly Step[], check: AngleCheck = { target: 45, tol: 3, holdSec: 1.5 }, label?: string): Step[] {
  const at = steps.length ? steps[steps.length - 1].end : 0;
  return reindex([...steps, { index: steps.length, label: label ?? `Bend to ${check.target}°`, start: at, end: at, angle: { ...check } }]);
}

/** Turns a step into an angle check (keeping its frames for the timeline) or back into a pose step. */
export function setCheckKind(steps: readonly Step[], i: number, kind: 'pose' | 'angle'): Step[] {
  return reindex(
    steps.map((s, k) => {
      if (k !== i) return s;
      if (kind === 'angle') return { ...s, angle: s.angle ?? { target: 45, tol: 3, holdSec: 1.5 }, c50: undefined, pass: undefined };
      const { angle: _a, ...rest } = s;
      return rest;
    }),
  );
}

/** Problems that would stop a pack from coaching well (empty = fine). */
export function validateSteps(p: Pick<SkillPack, 'steps' | 'frames'>): string[] {
  const out: string[] = [];
  if (!p.steps.length) out.push('A pack needs at least one step.');
  let prevEnd = 0;
  p.steps.forEach((s, i) => {
    if (!s.label.trim()) out.push(`Step ${i + 1} has no name.`);
    if (s.angle) {
      if (s.angle.tol <= 0) out.push(`Step ${i + 1}: tolerance must be above 0°.`);
      return;
    }
    if (s.end - s.start < MIN_FRAMES) out.push(`Step ${i + 1} is shorter than ${MIN_FRAMES} frames.`);
    if (s.start < prevEnd) out.push(`Step ${i + 1} overlaps the step before it.`);
    if (s.end > p.frames.length) out.push(`Step ${i + 1} runs past the end of the recording.`);
    prevEnd = s.end;
    if (!p.frames.slice(s.start, s.end).some((f) => f.hands.length)) out.push(`Step ${i + 1} has no hands in it.`);
  });
  return out;
}

/** Plain-language name for a match tolerance (c50). */
export function toleranceWord(c50: number): string {
  if (c50 <= 0.2) return 'strict';
  if (c50 <= 0.27) return 'firm';
  if (c50 <= 0.35) return 'standard';
  if (c50 <= 0.45) return 'lenient';
  return 'very lenient';
}

export const DEFAULT_PASS = DEFAULT_COACH.minCompleteScore;
export { DEFAULT_C50 };
