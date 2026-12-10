import { SQUARE_KNOT_LABELS, SQUARE_KNOT_TIPS } from './fixture';
import type { AngleCheck, HandFrame, SkillPack, Step } from './types';
import type { Segment } from './segment';

export function uid(prefix = 'pack'): string {
  const r = Math.random().toString(36).slice(2, 8);
  return `${prefix}-${Date.now().toString(36)}-${r}`;
}

/**
 * Default labels: "Step n", or the square-knot names for the synthetic square-knot sample when
 * it splits into its five steps (a real tutorial never gets them: five is also the default count).
 */
export function defaultLabel(i: number, count: number, squareKnot = false): { label: string; tip?: string } {
  if (squareKnot && count === SQUARE_KNOT_LABELS.length) return { label: SQUARE_KNOT_LABELS[i], tip: SQUARE_KNOT_TIPS[i] };
  return { label: `Step ${i + 1}` };
}

/**
 * Steps for new segments. `keep` carries the author's labels and tips over to a re-split with the
 * same number of steps.
 */
export function stepsFromSegments(segs: readonly Segment[], keep?: readonly Step[], opts: { squareKnot?: boolean } = {}): Step[] {
  return segs.map((s, i) => {
    const prev = keep?.[i];
    const d = defaultLabel(i, segs.length, opts.squareKnot);
    return { index: i, start: s.start, end: s.end, label: prev?.label ?? d.label, tip: prev?.tip ?? d.tip };
  });
}

function round(x: number, k = 1e4): number {
  return Math.round(x * k) / k;
}

/** Rounds landmarks to 4 decimals (≈0.1 px at 1280 px) to keep the JSON small. */
export function compactFrames(frames: readonly HandFrame[]): HandFrame[] {
  return frames.map((f) => ({
    t: round(f.t, 1e3),
    hands: f.hands.map((h) => ({ side: h.side, score: round(h.score, 100), lm: h.lm.map((v) => round(v)) })),
  }));
}

export class PackError extends Error {}

function isNum(x: unknown): x is number {
  return typeof x === 'number' && Number.isFinite(x);
}

function clamp(x: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, x));
}

/** Validates an angle check; returns undefined if absent or malformed. */
function parseAngle(a: unknown): AngleCheck | undefined {
  const x = a as Partial<AngleCheck> | undefined;
  if (!x || typeof x !== 'object' || !isNum(x.target)) return undefined;
  return {
    target: clamp(x.target, 0, 150),
    tol: isNum(x.tol) && x.tol > 0 ? clamp(x.tol, 0.5, 45) : 3,
    holdSec: isNum(x.holdSec) && x.holdSec >= 0 ? clamp(x.holdSec, 0, 30) : 1.5,
  };
}

/**
 * Validates untrusted JSON and returns a well-formed SkillPack (throws PackError otherwise).
 * Reads format v1 (pose steps) and v2 (adds angle steps and per-step tolerances); always returns v2.
 */
export function parsePack(json: unknown): SkillPack {
  const p = json as Partial<SkillPack>;
  if (!p || typeof p !== 'object') throw new PackError('Not a JSON object.');
  if (p.format !== 'mimic.skillpack') throw new PackError('Not a Mimic skill pack (missing format: "mimic.skillpack").');
  if (p.version !== 1 && p.version !== 2) throw new PackError(`Unsupported skill pack version ${String(p.version)}.`);
  if (!Array.isArray(p.frames)) throw new PackError('Skill pack has no frames.');
  if (!isNum(p.fps) || p.fps <= 0) throw new PackError('Skill pack has no valid fps.');
  const frames: HandFrame[] = p.frames.map((f, i) => {
    if (!f || !isNum(f.t) || !Array.isArray(f.hands)) throw new PackError(`Frame ${i} is malformed.`);
    return {
      t: f.t,
      hands: f.hands
        .filter((h) => h && (h.side === 'Left' || h.side === 'Right') && Array.isArray(h.lm) && h.lm.length === 63 && h.lm.every(isNum))
        .map((h) => ({ side: h.side, score: isNum(h.score) ? h.score : 1, lm: h.lm })),
    };
  });
  const n = frames.length;
  const rawSteps = Array.isArray(p.steps) ? p.steps : [];
  if (n < 2 && rawSteps.some((s) => s && !parseAngle(s.angle))) throw new PackError('Skill pack has no frames.');
  const parsed = rawSteps
    .filter((s) => s && typeof s === 'object')
    .map((s) => {
      const angle = parseAngle(s.angle);
      const start = isNum(s.start) ? clamp(Math.floor(s.start), 0, n) : 0;
      const end = isNum(s.end) ? clamp(Math.floor(s.end), start, n) : start;
      return { s, angle, start, end };
    })
    // pose steps need expert motion; angle steps may have none
    .filter((x) => x.angle || x.end - x.start >= 2);
  // keep the author's order, unless pose steps are out of video order (then sort by start)
  const poseStarts = parsed.filter((x) => x.end > x.start).map((x) => x.start);
  if (poseStarts.some((v, i) => i > 0 && v < poseStarts[i - 1])) parsed.sort((a, b) => a.start - b.start);
  const steps: Step[] = parsed
    .map(({ s, angle, start, end }, i) => {
      const st: Step = { index: i, start, end, label: typeof s.label === 'string' && s.label.trim() ? s.label.trim() : `Step ${i + 1}`, tip: typeof s.tip === 'string' && s.tip.trim() ? s.tip.trim() : undefined };
      if (angle) st.angle = angle;
      if (isNum(s.c50) && s.c50 > 0) st.c50 = clamp(s.c50, 0.05, 2);
      if (isNum(s.pass)) st.pass = clamp(s.pass, 0, 100);
      return st;
    });
  if (!steps.length) throw new PackError('Skill pack has no steps.');
  if (n < 2 && steps.some((s) => !s.angle)) throw new PackError('Skill pack has no frames.');
  const src = (p.source ?? {}) as Partial<SkillPack['source']>;
  return {
    format: 'mimic.skillpack',
    version: 2,
    id: typeof p.id === 'string' && p.id ? p.id : uid(),
    name: typeof p.name === 'string' && p.name ? p.name : 'Untitled skill',
    description: typeof p.description === 'string' ? p.description : '',
    createdAt: typeof p.createdAt === 'string' ? p.createdAt : new Date().toISOString(),
    source: {
      fileName: typeof src.fileName === 'string' ? src.fileName : 'unknown',
      durationSec: isNum(src.durationSec) ? src.durationSec : n ? frames[n - 1].t : 0,
      width: isNum(src.width) && src.width > 0 ? src.width : 1280,
      height: isNum(src.height) && src.height > 0 ? src.height : 720,
      view: src.view === 'pov' ? 'pov' : 'facing',
      synthetic: !!src.synthetic,
      cuts: Array.isArray(src.cuts) ? [...new Set(src.cuts.filter((c) => isNum(c) && c > 0 && c < n).map((c) => Math.floor(c)))].sort((a, b) => a - b) : undefined,
      mediaId: typeof src.mediaId === 'string' && /^[\w-]{1,80}$/.test(src.mediaId) ? src.mediaId : undefined,
    },
    fps: p.fps,
    frames,
    steps,
    scoring: p.scoring && isNum(p.scoring.c50) && p.scoring.c50 > 0 ? { c50: p.scoring.c50 } : undefined,
  };
}

/** True when the pack has angle steps (needs the rod detector). */
export function hasAngleSteps(p: SkillPack): boolean {
  return p.steps.some((s) => !!s.angle);
}

export function packAspect(p: SkillPack): number {
  return p.source.width / p.source.height;
}

export function stepFrames(p: SkillPack, i: number): HandFrame[] {
  const s = p.steps[i];
  return p.frames.slice(s.start, s.end);
}

/** Expert duration of a step (s). Angle steps have no expert motion: their nominal time is the hold plus 2 s. */
export function stepDuration(p: SkillPack, i: number): number {
  const s = p.steps[i];
  if (s.angle && s.end <= s.start) return s.angle.holdSec + 2;
  return Math.max(1 / p.fps, (s.end - s.start) / p.fps);
}

/**
 * Mirror image of a recording: left and right hands swap roles and x flips. A left-handed
 * learner performs the mirror image of a right-handed expert (a mirrored square knot is
 * still a square knot), so the coach can match against this instead.
 */
export function mirrorFrames(frames: readonly HandFrame[]): HandFrame[] {
  return frames.map((f) => ({
    t: f.t,
    hands: f.hands.map((h) => ({
      side: h.side === 'Left' ? ('Right' as const) : ('Left' as const),
      score: h.score,
      lm: h.lm.map((v, j) => (j % 3 === 0 ? 1 - v : v)),
    })),
  }));
}

export function mirrorPack(p: SkillPack): SkillPack {
  return { ...p, frames: mirrorFrames(p.frames), steps: p.steps.map((s) => ({ ...s })) };
}
