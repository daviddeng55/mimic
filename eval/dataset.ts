/**
 * The eval set: deterministic, seeded samples of (skill, expert, learner, camera, step plan).
 *
 * Two splits with the same distribution but different seeds and different expert recordings:
 * `dev` is used while changing the grader, `test` is held out and only reported.
 */
import { mulberry32 } from '../src/core/fixture';
import type { AttemptSpec, Profile } from './harness';
import { pick, uniform, wrongApplies, type CameraSpec, type HumanSpec, type Rand, type StepPlan } from '../src/sim/sim';
import { SKILLS, WRONG_KINDS, type ExpertSpec, type SkillScript, type WrongKind } from '../src/sim/skills';

/** dev: tuning · test: checked, not tuned on · holdout: a skill nothing was ever tuned on */
export type Split = 'dev' | 'test' | 'holdout';

export const EXPERTS: Record<Split, ExpertSpec[]> = {
  dev: [
    { id: 'knot-shipped', skill: 'square-knot', seed: 7, shipped: true },
    { id: 'knot-b', skill: 'square-knot', seed: 41, finger: 1.06 },
    { id: 'signs-a', skill: 'hand-signs', seed: 43 },
    { id: 'signs-b', skill: 'hand-signs', seed: 47, finger: 0.95, thumb: 1.05 },
    { id: 'wrap-a', skill: 'wrap', seed: 53 },
    { id: 'wrap-b', skill: 'wrap', seed: 59, finger: 1.05 },
  ],
  test: [
    { id: 'knot-c', skill: 'square-knot', seed: 61, finger: 0.95 },
    { id: 'knot-d', skill: 'square-knot', seed: 67, thumb: 1.06, noise: 0.003 },
    { id: 'signs-c', skill: 'hand-signs', seed: 71, finger: 1.06 },
    { id: 'signs-d', skill: 'hand-signs', seed: 73, noise: 0.003 },
    { id: 'wrap-c', skill: 'wrap', seed: 79, finger: 0.95 },
    { id: 'wrap-d', skill: 'wrap', seed: 83, noise: 0.003 },
  ],
  holdout: [
    { id: 'fold-a', skill: 'fold', seed: 89 },
    { id: 'fold-b', skill: 'fold', seed: 97, finger: 1.05, noise: 0.003 },
  ],
};

/** Camera frames: aspect, the pixel height MediaPipe sees, and how far back people stand. */
const FRAMINGS = [
  { aspect: 4 / 3, height: 480, scale: [0.7, 1.35], w: 4 },
  { aspect: 16 / 9, height: 720, scale: [0.7, 1.35], w: 3 },
  { aspect: 3 / 4, height: 960, scale: [0.45, 0.58], w: 1 },
  { aspect: 9 / 16, height: 1280, scale: [0.36, 0.44], w: 1 },
] as const;

const FPS = [30, 30, 30, 30, 30, 30, 24, 24, 20, 20, 15, 15] as const;

function weighted<T extends { w: number }>(r: Rand, xs: readonly T[]): T {
  const total = xs.reduce((s, x) => s + x.w, 0);
  let u = r() * total;
  for (const x of xs) if ((u -= x.w) < 0) return x;
  return xs[xs.length - 1];
}

export function sampleCamera(r: Rand): CameraSpec {
  const f = weighted(r, FRAMINGS);
  const scale = uniform(r, f.scale[0], f.scale[1]);
  return {
    aspect: f.aspect,
    fps: pick(r, FPS),
    frameJitter: uniform(r, 0, 0.25),
    frameDrop: uniform(r, 0, 0.05),
    scale,
    offset: [uniform(r, -0.08, 0.08) * f.aspect * (1.4 - scale) * 0.6, uniform(r, -0.05, 0.07)],
    // MediaPipe's landmark jitter scales with the hand's size in the image, plus a pixel floor
    noise: 0.13 * scale * uniform(r, 0.012, 0.035) + 0.7 / f.height,
    tipGain: uniform(r, 1.2, 2.2),
    zGain: uniform(r, 1.5, 3),
    wobble: uniform(r, 0.01, 0.05),
    dropout: uniform(r, 0, 0.03),
    burst: 2 + Math.floor(r() * 7),
    overlapLoss: uniform(r, 0.1, 0.5),
    labelFlip: uniform(r, 0, 0.008),
    glitch: uniform(r, 0, 0.008),
  };
}

export function sampleHuman(r: Rand): HumanSpec {
  return {
    speed: Math.exp(uniform(r, Math.log(0.75), Math.log(2))),
    warp: uniform(r, 0.1, 0.35),
    poseError: uniform(r, 0, 0.5),
    hesitate: 0.15,
    patience: uniform(r, 1.2, 3),
    reaction: uniform(r, 0.2, 0.8),
    preroll: uniform(r, 0.3, 2),
  };
}

/**
 * Wrong behaviours that apply to step k. A mirror-image first step is left out: in auto
 * handedness it is exactly what a left-hander doing it right looks like, so no grader can call it.
 */
export function applicableWrong(skill: SkillScript, k: number): WrongKind[] {
  return WRONG_KINDS.filter((kind) => !(kind === 'mirror-roles' && k === 0) && wrongApplies(skill, k, kind));
}

export function samplePlan(r: Rand, skill: SkillScript): { profile: Profile; plan: StepPlan[] } {
  const n = skill.stepEnds.length;
  const u = r();
  const profile: Profile = u < 0.35 ? 'clean' : u < 0.75 ? 'mixed' : 'all-wrong';
  const plan: StepPlan[] = Array.from({ length: n }, () => ({ kind: 'right' }));
  const wrongAt = (k: number, prefer?: WrongKind) => {
    // exactly one draw whatever applies, so a change to which mistakes apply to one step does
    // not reshuffle every rep after it
    const x = r();
    const opts = applicableWrong(skill, k);
    if (!opts.length) return;
    plan[k] = { kind: prefer && opts.includes(prefer) ? prefer : opts[Math.floor(x * opts.length)] };
  };
  if (profile === 'mixed') {
    const m = 1 + Math.floor(r() * 3);
    const idx = Array.from({ length: n }, (_, i) => i).sort(() => r() - 0.5).slice(0, m);
    for (const k of idx) wrongAt(k);
  } else if (profile === 'all-wrong') {
    const one = r() < 0.5 ? pick(r, skill.wrongKinds) : undefined;
    for (let k = 0; k < n; k++) wrongAt(k, one);
  }
  return { profile, plan };
}

export function buildEvalSet(split: Split, perSkill = 80): AttemptSpec[] {
  const r = mulberry32(split === 'dev' ? 1001 : split === 'test' ? 2002 : 3003);
  const out: AttemptSpec[] = [];
  for (const skill of SKILLS) {
    const experts = EXPERTS[split].filter((e) => e.skill === skill.id);
    if (!experts.length) continue; // a skill this split does not cover (the holdout skill, in dev/test)
    for (let i = 0; i < perSkill; i++) {
      const { profile, plan } = samplePlan(r, skill);
      out.push({
        id: `${split}-${skill.id}-${String(i).padStart(3, '0')}`,
        split,
        skill: skill.id,
        expert: experts[i % experts.length].id,
        profile,
        plan,
        human: sampleHuman(r),
        cam: sampleCamera(r),
        mirror: r() < 0.15,
        anatomy: { finger: uniform(r, 0.88, 1.15), thumb: uniform(r, 0.88, 1.15) },
        calibrated: r() < 0.5,
        restOther: r() < 0.4,
        seed: Math.floor(r() * 2 ** 31),
      });
    }
  }
  return out;
}
