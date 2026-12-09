/**
 * Places the expert's hands over the learner's video ("ghost hands").
 *
 * The expert's two-hand configuration is moved and scaled as a whole so that its palm
 * centre / size matches the learner's. Using one transform for both hands keeps their
 * relative placement visible ("bring your hands closer" shows up as a gap between ghost and
 * learner), while the learner's own body size and distance to the camera do not matter.
 */
import { handsBySide, palmSize, toIsotropic } from './features';
import type { ExpertView, HandObs, Side } from './types';

export interface Anchor {
  cx: number;
  cy: number;
  /** mean palm size, iso units */
  s: number;
}

const PALM = [0, 5, 9, 13, 17];
const tmp = new Float64Array(63);

export function anchorOf(hands: readonly HandObs[], aspect: number, view: ExpertView, sides?: readonly Side[]): Anchor | null {
  const by = handsBySide(hands);
  let cx = 0;
  let cy = 0;
  let s = 0;
  let n = 0;
  for (const side of sides ?? (['Left', 'Right'] as const)) {
    const h = by[side];
    if (!h) continue;
    toIsotropic(h.lm, aspect, view, tmp);
    for (const i of PALM) {
      cx += tmp[i * 3] / PALM.length;
      cy += tmp[i * 3 + 1] / PALM.length;
    }
    s += palmSize(tmp);
    n++;
  }
  return n ? { cx: cx / n, cy: cy / n, s: s / n } : null;
}

export interface GhostInput {
  expert: readonly HandObs[];
  expertAspect: number;
  expertView: ExpertView;
  learner: readonly HandObs[];
  learnerAspect: number;
  /** optional externally smoothed learner anchor */
  learnerAnchor?: Anchor | null;
}

/** Sides present in both the expert and learner frames. */
export function sharedSides(a: readonly HandObs[], b: readonly HandObs[]): Side[] {
  const sa = new Set(a.map((h) => h.side));
  return (['Left', 'Right'] as const).filter((s) => sa.has(s) && b.some((h) => h.side === s));
}

/** Expert hands in the learner's image-normalised coordinates (un-mirrored). */
export function placeGhost(g: GhostInput): HandObs[] {
  const shared = sharedSides(g.expert, g.learner);
  const ea = anchorOf(g.expert, g.expertAspect, g.expertView, shared.length ? shared : undefined);
  if (!ea) return [];
  let ua = g.learnerAnchor ?? (shared.length ? anchorOf(g.learner, g.learnerAspect, 'facing', shared) : null);
  if (!ua) {
    // nobody in view: show the expert where they were in their own frame
    const xn = g.expertView === 'pov' ? 1 + ea.cx / g.expertAspect : ea.cx / g.expertAspect;
    ua = { cx: xn * g.learnerAspect, cy: ea.cy, s: ea.s };
  }
  const k = ua.s / ea.s;
  return g.expert.map((h) => {
    toIsotropic(h.lm, g.expertAspect, g.expertView, tmp);
    const lm = new Array<number>(63);
    for (let i = 0; i < 21; i++) {
      lm[i * 3] = (ua!.cx + (tmp[i * 3] - ea.cx) * k) / g.learnerAspect;
      lm[i * 3 + 1] = ua!.cy + (tmp[i * 3 + 1] - ea.cy) * k;
      lm[i * 3 + 2] = (tmp[i * 3 + 2] * k) / g.learnerAspect;
    }
    return { side: h.side, score: h.score, lm };
  });
}

/** Exponential smoothing of an anchor (keeps the ghost from jittering with the learner). */
export function smoothAnchor(prev: Anchor | null, next: Anchor | null, alpha = 0.25): Anchor | null {
  if (!next) return prev;
  if (!prev) return next;
  return { cx: prev.cx + alpha * (next.cx - prev.cx), cy: prev.cy + alpha * (next.cy - prev.cy), s: prev.s + alpha * (next.s - prev.s) };
}
