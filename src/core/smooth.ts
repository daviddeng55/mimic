/**
 * Offline clean-up of an extracted landmark sequence:
 *  - fillGaps: a hand that disappears for a few frames (occluded by the rope or the other
 *    hand) is linearly interpolated instead of counting as "missing";
 *  - smoothFrames: zero-phase centred average per landmark, which removes MediaPipe jitter
 *    without the lag a causal filter would add.
 */
import type { HandFrame, HandObs, Side } from './types';

function sideOf(f: HandFrame, s: Side): HandObs | undefined {
  return f.hands.find((h) => h.side === s);
}

export function fillGaps(frames: readonly HandFrame[], maxGap = 3): HandFrame[] {
  const out = frames.map((f) => ({ t: f.t, hands: f.hands.map((h) => ({ ...h, lm: h.lm.slice() })) }));
  for (const s of ['Left', 'Right'] as const) {
    let last = -1;
    for (let i = 0; i < out.length; i++) {
      if (!sideOf(out[i], s)) continue;
      const gap = i - last - 1;
      if (last >= 0 && gap > 0 && gap <= maxGap) {
        const a = sideOf(out[last], s)!;
        const b = sideOf(out[i], s)!;
        for (let k = last + 1; k < i; k++) {
          const u = (k - last) / (i - last);
          out[k].hands.push({ side: s, score: Math.min(a.score, b.score) * 0.9, lm: a.lm.map((v, j) => v + (b.lm[j] - v) * u) });
        }
      }
      last = i;
    }
  }
  return out;
}

export function smoothFrames(frames: readonly HandFrame[], radius = 1): HandFrame[] {
  if (radius <= 0) return frames.map((f) => ({ t: f.t, hands: f.hands.map((h) => ({ ...h, lm: h.lm.slice() })) }));
  return frames.map((f, i) => ({
    t: f.t,
    hands: f.hands.map((h) => {
      const acc = new Array<number>(h.lm.length).fill(0);
      let n = 0;
      for (let k = Math.max(0, i - radius); k <= Math.min(frames.length - 1, i + radius); k++) {
        const o = sideOf(frames[k], h.side);
        if (!o) continue;
        for (let j = 0; j < acc.length; j++) acc[j] += o.lm[j];
        n++;
      }
      return { ...h, lm: acc.map((v) => v / n) };
    }),
  }));
}
