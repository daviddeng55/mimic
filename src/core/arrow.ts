/**
 * Where to point on the stage when the coach speaks a tip.
 *
 * A spoken tip names a hand (and sometimes a finger). On the stage the same correction is an
 * arrow drawn from that part of the learner's hand to the same part of the ghost, so "bend your
 * left index more" points from the learner's index tip to where the ghost's index tip is. A
 * palm that is the wrong way round gets a turn arrow around the hand instead, and mistakes about
 * the whole movement (wrong way, not started, …) point from the hands to the ghost as a whole.
 *
 * Pure geometry in image-normalised coordinates (x, y ∈ 0..1, before any mirroring for display).
 */
import type { Diagnosis } from './tips';
import type { HandObs, Side } from './types';

export interface Arrow {
  kind: 'move' | 'turn';
  /** start and end (move), or centre and radius (turn), image-normalised */
  from: [number, number];
  to: [number, number];
  /** turn arrows: radius as a fraction of image height */
  radius?: number;
  /** short label drawn at the arrow head, e.g. "L INDEX" */
  label: string;
}

const TIPS = [4, 8, 12, 16, 20];
const PALM = [0, 5, 9, 13, 17];
const FINGER_WORD = ['THUMB', 'INDEX', 'MIDDLE', 'RING', 'PINKY'];

function mean(h: HandObs, idx: readonly number[]): [number, number] {
  let x = 0;
  let y = 0;
  for (const i of idx) {
    x += h.lm[i * 3];
    y += h.lm[i * 3 + 1];
  }
  return [x / idx.length, y / idx.length];
}

function handSize(h: HandObs): number {
  // wrist → middle knuckle, image-normalised (good enough for sizing an arrow)
  return Math.hypot(h.lm[9 * 3] - h.lm[0], h.lm[9 * 3 + 1] - h.lm[1]);
}

/** The side and finger a tip is about, from its fields or its key (posture tips encode them there). */
export function tipTarget(tip: Diagnosis): { side?: Side; finger?: number; turn: boolean; grip: boolean } {
  let side = tip.side;
  let finger = tip.finger;
  const k = tip.key;
  const m = /^(curl|grip|turn|raise|show)-(Left|Right)(?:-(\d))?/.exec(k);
  if (m) {
    side ??= m[2] as Side;
    if (m[1] === 'curl' && m[3] !== undefined) finger ??= Number(m[3]);
  }
  const turn = tip.mistake === 'palm-flipped' || k.startsWith('turn-');
  const grip = tip.mistake === 'hand-open' || k.startsWith('grip-');
  return { side, finger, turn, grip };
}

/**
 * The arrow for a tip, given the learner's hands and the ghost hands as drawn (same image
 * coordinates). Null when there is nothing to point at (no matching hand, or the learner is
 * already where the ghost is).
 */
export function tipArrow(tip: Diagnosis, learner: readonly HandObs[], ghost: readonly HandObs[], sideWord: (s: Side) => string = (s) => s): Arrow | null {
  const { side, finger, turn, grip } = tipTarget(tip);
  const L = side ? learner.find((h) => h.side === side) : undefined;
  const G = side ? ghost.find((h) => h.side === side) : undefined;
  const tag = side ? sideWord(side).slice(0, 1).toUpperCase() : '';
  if (side && L) {
    const size = Math.max(0.03, handSize(L));
    if (turn) return { kind: 'turn', from: mean(L, PALM), to: mean(L, PALM), radius: size * 0.9, label: `${tag} TURN OVER` };
    if (!G) return null;
    let a: [number, number];
    let b: [number, number];
    let label: string;
    if (finger !== undefined) {
      a = [L.lm[TIPS[finger] * 3], L.lm[TIPS[finger] * 3 + 1]];
      b = [G.lm[TIPS[finger] * 3], G.lm[TIPS[finger] * 3 + 1]];
      label = `${tag} ${FINGER_WORD[finger]}`;
    } else if (grip) {
      a = mean(L, TIPS.slice(1));
      b = mean(G, TIPS.slice(1));
      label = `${tag} GRIP`;
    } else {
      a = mean(L, PALM);
      b = mean(G, PALM);
      label = tip.mistake === 'hand-still' ? `${tag} MOVE` : `${tag} HAND`;
    }
    // too short to read: lengthen it along its own direction (it still points the right way)
    const d = Math.hypot(b[0] - a[0], b[1] - a[1]);
    if (d < 1e-4) return null;
    const min = size * 0.6;
    if (d < min) b = [a[0] + ((b[0] - a[0]) / d) * min, a[1] + ((b[1] - a[1]) / d) * min];
    return { kind: 'move', from: a, to: b, label };
  }
  // the whole movement: from the hands towards the ghost
  if (!learner.length || !ghost.length) return null;
  const c = (hs: readonly HandObs[]) => {
    const ps = hs.map((h) => mean(h, PALM));
    return [ps.reduce((s, p) => s + p[0], 0) / ps.length, ps.reduce((s, p) => s + p[1], 0) / ps.length] as [number, number];
  };
  const a = c(learner);
  const b = c(ghost);
  if (Math.hypot(b[0] - a[0], b[1] - a[1]) < 0.02) return null;
  return { kind: 'move', from: a, to: b, label: 'FOLLOW' };
}
