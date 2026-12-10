/**
 * Turns the gap between the learner's recent pose and the expert's aligned pose into one
 * short, actionable sentence. Every candidate gets a severity (1 = just noticeable); the
 * largest wins.
 */
import { FINGERS, OFF, OFF_INTER, OFF_MASK, POS_DIM } from './features';
import type { Side } from './types';

export interface Diagnosis {
  /** stable id, used to avoid repeating the same tip back-to-back */
  key: string;
  text: string;
  severity: number;
  /** set when the tip names a mistake in the attempt (core/mistakes.ts) */
  mistake?: import('./mistakes').MistakeKind | 'refine';
  /** the hand (and finger) the tip is about, for the arrow on the ghost */
  side?: Side;
  finger?: number;
  /** template costs behind a mistake tip (diagnostics) */
  costs?: Record<string, number>;
}

export interface TipContext {
  /** How to name a side to the learner (MediaPipe labels can be mirrored; the coach calibrates this). */
  sideWord?: (s: Side) => string;
}

const THRESH = {
  curl: 0.1, // fraction of π per joint (18°)
  inter: 0.9, // palm lengths
  height: 0.7, // palm lengths
  turn: 0.6, // radians (~35°)
};

function fingerCurl(f: Float32Array, side: Side, finger: number): number {
  const o = OFF[side] + POS_DIM + finger * 3;
  return (f[o] + f[o + 1] + f[o + 2]) / 3;
}

function palmNormal(f: Float32Array, side: Side): [number, number, number] {
  const o = OFF[side];
  // features hold joints 1..20 relative to the wrist: index MCP (5) is slot 4, pinky MCP (17) slot 16
  const a = [f[o + 4 * 3], f[o + 4 * 3 + 1], f[o + 4 * 3 + 2]];
  const b = [f[o + 16 * 3], f[o + 16 * 3 + 1], f[o + 16 * 3 + 2]];
  const n: [number, number, number] = [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
  const l = Math.hypot(...n) || 1;
  return [n[0] / l, n[1] / l, n[2] / l];
}

export function diagnose(user: Float32Array, expert: Float32Array, ctx: TipContext = {}): Diagnosis[] {
  const word = ctx.sideWord ?? ((s: Side) => s.toLowerCase());
  const out: Diagnosis[] = [];
  const present = (f: Float32Array, s: Side) => f[OFF_MASK + (s === 'Left' ? 0 : 1)] >= 0.5;

  for (const side of ['Left', 'Right'] as const) {
    const ue = present(user, side);
    const ee = present(expert, side);
    if (ee && !ue) out.push({ key: `show-${side}`, text: `Keep your ${word(side)} hand in view.`, severity: 3 });
    if (!ue || !ee) continue;

    const diffs = FINGERS.map((_, i) => fingerCurl(user, side, i) - fingerCurl(expert, side, i));
    const fingersOnly = diffs.slice(1);
    const more = fingersOnly.filter((d) => d < -THRESH.curl).length;
    const less = fingersOnly.filter((d) => d > THRESH.curl).length;
    if (more >= 3 || less >= 3) {
      const mean = fingersOnly.reduce((a, b) => a + Math.abs(b), 0) / 4;
      out.push({
        key: `grip-${side}-${more >= 3 ? 'close' : 'open'}`,
        text: more >= 3 ? `Close your ${word(side)} hand more.` : `Open your ${word(side)} hand a little.`,
        severity: mean / THRESH.curl + 0.25, // a whole-hand fix beats a single finger
      });
    } else {
      let k = 0;
      for (let i = 1; i < diffs.length; i++) if (Math.abs(diffs[i]) > Math.abs(diffs[k])) k = i;
      const d = diffs[k];
      if (Math.abs(d) > THRESH.curl) {
        out.push({
          key: `curl-${side}-${k}-${d < 0 ? 'more' : 'less'}`,
          text: d < 0 ? `Bend your ${word(side)} ${FINGERS[k]} more.` : `Straighten your ${word(side)} ${FINGERS[k]}.`,
          severity: Math.abs(d) / THRESH.curl,
        });
      }
    }

    const nu = palmNormal(user, side);
    const ne = palmNormal(expert, side);
    const ang = Math.acos(Math.max(-1, Math.min(1, nu[0] * ne[0] + nu[1] * ne[1] + nu[2] * ne[2])));
    if (ang > THRESH.turn) out.push({ key: `turn-${side}`, text: `Turn your ${word(side)} wrist to match the ghost.`, severity: (ang / THRESH.turn) * 0.9 });
  }

  if (present(user, 'Left') && present(user, 'Right') && present(expert, 'Left') && present(expert, 'Right')) {
    const du = Math.hypot(user[OFF_INTER], user[OFF_INTER + 1]);
    const de = Math.hypot(expert[OFF_INTER], expert[OFF_INTER + 1]);
    const d = du - de;
    if (Math.abs(d) > THRESH.inter) {
      out.push({ key: d > 0 ? 'closer' : 'apart', text: d > 0 ? 'Bring your hands closer together.' : 'Move your hands further apart.', severity: Math.abs(d) / THRESH.inter });
    }
    // inter = Right − Left; image y grows downward, so a larger y means the right hand is lower
    const dy = user[OFF_INTER + 1] - expert[OFF_INTER + 1];
    if (Math.abs(dy) > THRESH.height) {
      const raise: Side = dy > 0 ? 'Right' : 'Left';
      out.push({ key: `raise-${raise}`, text: `Raise your ${word(raise)} hand a bit.`, severity: Math.abs(dy) / THRESH.height });
    }
  }
  return out.sort((a, b) => b.severity - a.severity);
}

/** Best tip, or null when nothing specific stands out (severity < 1). */
export function bestTip(user: Float32Array, expert: Float32Array, ctx: TipContext = {}, avoidKey?: string): Diagnosis | null {
  const all = diagnose(user, expert, ctx).filter((d) => d.severity >= 1);
  if (!all.length) return null;
  // don't nag with the exact same sentence twice in a row if there's a near-equal alternative
  if (all[0].key === avoidKey && all[1] && all[1].severity > all[0].severity * 0.8) return all[1];
  return all[0];
}

