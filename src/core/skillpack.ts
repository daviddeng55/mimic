import { SQUARE_KNOT_LABELS, SQUARE_KNOT_TIPS } from './fixture';
import type { HandFrame, SkillPack, Step } from './types';
import type { Segment } from './segment';

export function uid(prefix = 'pack'): string {
  const r = Math.random().toString(36).slice(2, 8);
  return `${prefix}-${Date.now().toString(36)}-${r}`;
}

/** Default labels: square-knot names when there are exactly five steps. */
export function defaultLabel(i: number, count: number): { label: string; tip?: string } {
  if (count === SQUARE_KNOT_LABELS.length) return { label: SQUARE_KNOT_LABELS[i], tip: SQUARE_KNOT_TIPS[i] };
  return { label: `Step ${i + 1}` };
}

export function stepsFromSegments(segs: readonly Segment[], keep?: readonly Step[]): Step[] {
  return segs.map((s, i) => {
    const prev = keep?.[i];
    const d = defaultLabel(i, segs.length);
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

/** Validates untrusted JSON and returns a well-formed SkillPack (throws PackError otherwise). */
export function parsePack(json: unknown): SkillPack {
  const p = json as Partial<SkillPack>;
  if (!p || typeof p !== 'object') throw new PackError('Not a JSON object.');
  if (p.format !== 'mimic.skillpack') throw new PackError('Not a Mimic skill pack (missing format: "mimic.skillpack").');
  if (p.version !== 1) throw new PackError(`Unsupported skill pack version ${String(p.version)}.`);
  if (!Array.isArray(p.frames) || p.frames.length < 2) throw new PackError('Skill pack has no frames.');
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
  const steps: Step[] = (Array.isArray(p.steps) ? p.steps : [])
    .filter((s) => s && isNum(s.start) && isNum(s.end))
    .map((s) => ({ ...s, start: Math.max(0, Math.floor(s.start)), end: Math.min(n, Math.floor(s.end)) }))
    .filter((s) => s.end - s.start >= 2)
    .sort((a, b) => a.start - b.start)
    .map((s, i) => ({ index: i, start: s.start, end: s.end, label: typeof s.label === 'string' && s.label ? s.label : `Step ${i + 1}`, tip: typeof s.tip === 'string' ? s.tip : undefined }));
  if (!steps.length) throw new PackError('Skill pack has no steps.');
  const src = (p.source ?? {}) as Partial<SkillPack['source']>;
  return {
    format: 'mimic.skillpack',
    version: 1,
    id: typeof p.id === 'string' && p.id ? p.id : uid(),
    name: typeof p.name === 'string' && p.name ? p.name : 'Untitled skill',
    description: typeof p.description === 'string' ? p.description : '',
    createdAt: typeof p.createdAt === 'string' ? p.createdAt : new Date().toISOString(),
    source: {
      fileName: typeof src.fileName === 'string' ? src.fileName : 'unknown',
      durationSec: isNum(src.durationSec) ? src.durationSec : frames[n - 1].t,
      width: isNum(src.width) && src.width > 0 ? src.width : 1280,
      height: isNum(src.height) && src.height > 0 ? src.height : 720,
      view: src.view === 'pov' ? 'pov' : 'facing',
      synthetic: !!src.synthetic,
    },
    fps: p.fps,
    frames,
    steps,
    scoring: p.scoring && isNum(p.scoring.c50) && p.scoring.c50 > 0 ? { c50: p.scoring.c50 } : undefined,
  };
}

export function packAspect(p: SkillPack): number {
  return p.source.width / p.source.height;
}

export function stepFrames(p: SkillPack, i: number): HandFrame[] {
  const s = p.steps[i];
  return p.frames.slice(s.start, s.end);
}

export function stepDuration(p: SkillPack, i: number): number {
  const s = p.steps[i];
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
