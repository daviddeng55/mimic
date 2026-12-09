/**
 * Bundled sample data: a small class of synthetic learners whose reps are produced by running
 * generated hand motion through the real coach (HandedCoach → CoachEngine), exactly like a
 * live session, so the instructor dashboard, replay and dataset export have something honest
 * to show before anyone has recorded a rep. Every rep and learner is flagged `sample`.
 */
import type { AngleSample } from './angle';
import { learnerFixture, type LearnerKind } from './fixture';
import { HandedCoach } from './handedCoach';
import { rodDemoAngle } from './rodScene';
import type { HandFrame, Rep, RepFrame, SkillPack } from './types';

export const REC_FPS = 15;

export interface SimOptions {
  aspect: number;
  learnerId: string;
  learnerName: string;
  createdAt: string;
  /** measured bend angle at time t (angle packs) */
  angleAt?: (t: number) => number | null;
  /** give up this long after the motion ends */
  padSec?: number;
}

/** Runs a performance through the coach and records it as the live coach would. */
export function simulateRep(pack: SkillPack, frames: readonly HandFrame[], o: SimOptions): Rep {
  const coach = new HandedCoach(pack, { handedness: 'auto' });
  const rec: RepFrame[] = [];
  let lastRec = -Infinity;
  const dt = 1 / 30;
  const t0 = frames[0]?.t ?? 0;
  const tEnd = (frames[frames.length - 1]?.t ?? 0) + (o.padSec ?? 75);
  let i = 0;
  for (let t = t0; t <= tEnd && coach.state !== 'done'; t += dt) {
    while (i < frames.length - 1 && frames[i + 1].t <= t + 1e-6) i++;
    const f = frames.length ? { t, hands: frames[i].hands } : { t, hands: [] };
    const a = o.angleAt?.(t);
    const sample: AngleSample | undefined = o.angleAt ? { value: a ?? null, confidence: a === null ? 0 : 0.9 } : undefined;
    const u = coach.push(f, o.aspect, sample);
    if (coach.state === 'active' && t - lastRec >= 1 / REC_FPS - 1e-3) {
      lastRec = t;
      const p = coach.pack;
      const st = p.steps[Math.min(u.step, p.steps.length - 1)];
      rec.push({
        t: Math.round((t - coach.repStartT) * 1000) / 1000,
        hands: f.hands.map((x) => ({ side: x.side, score: Math.round(x.score * 100) / 100, lm: x.lm.map((v) => Math.round(v * 1e4) / 1e4) })),
        s: u.step,
        e: st.end > st.start ? Math.min(st.end - 1, st.start + u.stepFrame) : undefined,
        a: u.angle && Number.isFinite(u.angle.value) ? Math.round(u.angle.value * 10) / 10 : undefined,
      });
    }
  }
  return {
    skillId: pack.id,
    skillName: pack.name,
    learnerId: o.learnerId,
    learnerName: o.learnerName,
    handed: coach.handed ?? undefined,
    createdAt: o.createdAt,
    durationSec: Math.round((coach.lastT - coach.repStartT) * 10) / 10,
    total: coach.total(),
    completed: coach.state === 'done',
    steps: coach.results.map((r) => ({ ...r, durationSec: Math.round(r.durationSec * 100) / 100 })),
    frames: rec,
    aspect: o.aspect,
    source: 'sample',
    sample: true,
  };
}

interface PoseRep {
  kind: LearnerKind;
  err?: number;
}

interface Plan {
  id: string;
  name: string;
  mirror?: boolean;
  knot: PoseRep[];
  rod?: ('good' | 'sloppy' | 'wrong')[];
}

/** The sample class. Ben keeps tying a granny knot (step 3 crosses the wrong way). */
export const SAMPLE_PLANS: Plan[] = [
  { id: 'sample-ana', name: 'Ana R.', knot: [{ kind: 'sloppy', err: 0.9 }, { kind: 'sloppy', err: 0.7 }, { kind: 'good', err: 0.5 }, { kind: 'good', err: 0.35 }, { kind: 'good', err: 0.25 }, { kind: 'good', err: 0.2 }], rod: ['sloppy', 'good'] },
  { id: 'sample-ben', name: 'Ben K.', knot: [{ kind: 'granny' }, { kind: 'granny' }, { kind: 'sloppy', err: 0.8 }, { kind: 'granny' }, { kind: 'good', err: 0.4 }] },
  { id: 'sample-chloe', name: 'Chloé M.', mirror: true, knot: [{ kind: 'good', err: 0.6 }, { kind: 'good', err: 0.45 }, { kind: 'good', err: 0.3 }, { kind: 'good', err: 0.2 }] },
  { id: 'sample-dev', name: 'Dev P.', knot: [{ kind: 'wrong' }, { kind: 'sloppy', err: 1 }, { kind: 'sloppy', err: 0.8 }, { kind: 'good', err: 0.4 }], rod: ['wrong', 'sloppy', 'good'] },
  { id: 'sample-eli', name: 'Eli S.', knot: [{ kind: 'good', err: 0.3 }, { kind: 'good', err: 0.25 }, { kind: 'good', err: 0.2 }] },
];

export interface SampleData {
  learners: { id: string; name: string; createdAt: string }[];
  reps: Rep[];
}

/**
 * Generates the sample class for the square-knot pack and (optionally) the rod pack.
 * `now` fixes the timestamps (reps are spread over the previous ~12 days).
 */
export function generateSampleData(knot: SkillPack, rod?: SkillPack, now = Date.now(), onProgress?: (done: number, total: number) => void): SampleData {
  const reps: Rep[] = [];
  const total = SAMPLE_PLANS.reduce((n, p) => n + p.knot.length + (rod ? (p.rod?.length ?? 0) : 0), 0);
  let n = 0;
  const day = 86_400_000;
  SAMPLE_PLANS.forEach((plan, li) => {
    const all = plan.knot.length + (rod ? (plan.rod?.length ?? 0) : 0);
    const at = (k: number) => new Date(now - 12 * day + li * 3_600_000 + (k / Math.max(1, all - 1)) * 11 * day).toISOString();
    let k = 0;
    plan.knot.forEach((r, j) => {
      const seed = 1000 + li * 50 + j;
      const extra = { ...(r.err !== undefined ? { poseError: r.err } : {}), ...(plan.mirror ? { mirror: true } : {}) };
      const frames = learnerFixture(r.kind, seed, extra).frames;
      reps.push(simulateRep(knot, frames, { aspect: 4 / 3, learnerId: plan.id, learnerName: plan.name, createdAt: at(k++) }));
      onProgress?.(++n, total);
    });
    if (rod)
      for (const kind of plan.rod ?? []) {
        const offset = (li % 3) * 0.7;
        reps.push(simulateRep(rod, [], { aspect: 4 / 3, learnerId: plan.id, learnerName: plan.name, createdAt: at(k++), angleAt: (t) => rodDemoAngle(kind, Math.max(0, t - offset)), padSec: 70 }));
        onProgress?.(++n, total);
      }
  });
  const learners = SAMPLE_PLANS.map((p) => ({ id: p.id, name: p.name, createdAt: new Date(now - 13 * day).toISOString() }));
  reps.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  return { learners, reps };
}
