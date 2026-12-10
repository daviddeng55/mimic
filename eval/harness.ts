/**
 * Runs one eval attempt through the live grading path, closed loop.
 *
 * Exactly what the coach sheet does per camera frame (src/pages/coach.ts → process()):
 *   raw hands → HandTracking.process (confidence gate, side stabiliser, teleport gate, 1€ filter)
 *             → HandedCoach.push (auto handedness, bone retargeting from calibration)
 * The simulated learner watches the coach's current step and reacts like a person would.
 *
 * Verdict per step = the app's own definition (core/instructor.ts `stepFailed`): a step passes
 * when it completed and scored at least FAIL_BELOW.
 */
import { Calibrator, type Calibration } from '../src/core/calibration';
import { gaussian, mulberry32, renderHand, type HandPose } from '../src/core/fixture';
import { HandedCoach } from '../src/core/handedCoach';
import { CAM_STRESS, HANDED_OPTIONS, HUMAN_STRESS, VIEW } from './overrides';
import { FAIL_BELOW } from '../src/core/instructor';
import { retargetPack } from '../src/core/retarget';
import { HandTracking } from '../src/core/tracking';
import type { HandObs, SkillPack } from '../src/core/types';
import { SimCamera, SimLearner, type CameraSpec, type HumanSpec, type Rand, type StepPlan } from '../src/sim/sim';
import { skillById } from '../src/sim/skills';

export type Profile = 'clean' | 'mixed' | 'all-wrong';

export interface AttemptSpec {
  id: string;
  split: 'dev' | 'test' | 'holdout';
  skill: string;
  expert: string;
  profile: Profile;
  plan: StepPlan[];
  human: HumanSpec;
  cam: CameraSpec;
  /** left-hander: performs the mirror image */
  mirror: boolean;
  anatomy: { finger: number; thumb: number };
  /** ran the 3-second calibration first (expert retargeted to their bones) */
  calibrated: boolean;
  /** one-handed skills: the idle hand rests in view */
  restOther: boolean;
  seed: number;
}

export interface StepOutcome {
  index: number;
  kind: string;
  /** ground truth: the learner did this step right */
  right: boolean;
  /** grader: the step passed (completed and ≥ FAIL_BELOW) */
  pass: boolean;
  completed: boolean;
  score: number;
  attempts: number;
  /** seconds from the end of the learner's first attempt to the coach finishing the step */
  latency: number;
  /** live match % on the frame the step finished */
  liveAtEnd: number;
  /** the first mistake the coach named during this step (core/mistakes.ts), null if none */
  diag: string | null;
  /** every mistake tip spoken during the step, in order */
  diags: string[];
  /** every tip spoken during the step (named mistakes and generic "match the ghost" tips) */
  tips: number;
  /** template costs behind the first diagnosis */
  diagCosts?: Record<string, number>;
}

export interface AttemptOutcome {
  id: string;
  split: string;
  skill: string;
  expert: string;
  profile: Profile;
  mirror: boolean;
  calibrated: boolean;
  aspect: number;
  fps: number;
  handed: 'right' | 'left' | null;
  /** what auto handedness based its choice on */
  decision: import('../src/core/handedCoach').HandedDecision | null;
  /** the camera turn the coach learned (degrees) */
  view?: { roll: number; tilt: number };
  steps: StepOutcome[];
  repRight: boolean;
  repPass: boolean;
  simSec: number;
  /** hit the time cap before the coach finished */
  aborted: boolean;
}

const RESTING: HandPose = { x: 1.42, y: 0.86, size: 0.13, yaw: 0.2, pitch: 0.9, roll: 0.5, curl: [0.3, 0.4, 0.45, 0.5, 0.5], spread: 0.5 };

/** The 3-second calibration with open hands, as the coach's calibration panel runs it. */
export function simulateCalibration(spec: AttemptSpec, r: Rand): Calibration | null {
  const cal = new Calibrator();
  const aspect = spec.cam.aspect;
  const size = 0.13 * Math.min(1, spec.cam.scale) * 1.1;
  const sigma = spec.cam.noise;
  for (let i = 0; i <= 6 * 30; i++) {
    const t = i / 30;
    const hands: HandObs[] = (['Right', 'Left'] as const).map((side, j) => {
      const pose: HandPose = { x: aspect * (j ? 0.68 : 0.32), y: 0.6, size, yaw: 0, pitch: 0.05, roll: side === 'Right' ? 0.08 : -0.08, curl: [0.05, 0.05, 0.05, 0.05, 0.05], spread: 1.1, fingerScale: spec.anatomy.finger, thumbScale: spec.anatomy.thumb };
      const lm = renderHand(pose, side, aspect).map((v, k) => v + gaussian(r) * sigma * (k % 3 === 0 ? 1 / aspect : k % 3 === 2 ? 2 / aspect : 1));
      return { side, score: 0.95, lm };
    });
    cal.push({ t, hands }, aspect);
    if (cal.status().done) break;
  }
  return cal.result();
}

export interface TraceRow {
  t: number;
  /** what the simulated learner's body is doing (script coordinates) */
  pose: import('../src/core/fixture').TwoHandPose;
  coachStep: number;
  hands: number;
  live: number;
  progress: number;
  stepScore: number;
  fullCost: number;
  /** this frame's distance to the expert frame it is aligned to, and that frame (within the step) */
  local: number;
  stepFrame: number;
  events: string[];
}

/** Applies EVAL_CAM (camera stress) to a learner camera. */
function stressCam(c: CameraSpec): CameraSpec {
  const x = CAM_STRESS;
  if (!x) return c;
  return {
    ...c,
    fps: x.fps ?? c.fps,
    frameDrop: x.frameDrop ?? c.frameDrop,
    frameJitter: x.frameJitter ?? c.frameJitter,
    noise: c.noise * (x.noiseX ?? 1),
    dropout: c.dropout * (x.dropoutX ?? 1),
    wobble: c.wobble * (x.wobbleX ?? 1),
  };
}

export function runAttempt(spec: AttemptSpec, pack: SkillPack, trace?: (row: TraceRow) => void): AttemptOutcome {
  const rand = mulberry32(spec.seed);
  const skill = skillById(spec.skill);
  const cal = spec.calibrated ? simulateCalibration(spec, mulberry32(spec.seed ^ 0x5bd1e995)) : null;
  const coach = new HandedCoach(pack, { handedness: 'auto', prepare: (p) => retargetPack(p, cal?.bones), ...HANDED_OPTIONS });
  const tracking = new HandTracking();
  const learner = new SimLearner(skill, spec.plan, HUMAN_STRESS ? { ...spec.human, speed: spec.human.speed * (HUMAN_STRESS.speedX ?? 1) } : spec.human, rand);
  const rest = spec.restOther && skill.hands.length === 1 ? RESTING : null;
  const camera = new SimCamera(stressCam(VIEW ? { ...spec.cam, ...VIEW } : spec.cam), { mirror: spec.mirror, anatomy: spec.anatomy, rest }, mulberry32(spec.seed ^ 0x27d4eb2f));
  const finishedAt = spec.plan.map(() => NaN);
  const liveAt = spec.plan.map(() => NaN);
  const diags: string[][] = spec.plan.map(() => []);
  const tipN = spec.plan.map(() => 0);
  const diagCosts: (Record<string, number> | undefined)[] = spec.plan.map(() => undefined);
  const cap = 30 + spec.plan.length * 45;
  let t = 0;
  let prev = 0;
  while (coach.state !== 'done' && t < cap) {
    const pose = learner.step(t, t - prev, coach.step, false);
    prev = t;
    const tr = tracking.process(camera.capture(pose, t), t, spec.cam.aspect);
    const u = coach.push({ t, hands: tr.hands, jitter: tracking.jitter }, spec.cam.aspect);
    for (const ev of u.events) if (ev.type === 'tip' && ev.step < tipN.length) tipN[ev.step]++;
    for (const ev of u.events)
      if (ev.type === 'tip' && ev.tip.mistake) {
        if (!diags[ev.step]?.length) diagCosts[ev.step] = ev.tip.costs;
        diags[ev.step]?.push(ev.tip.mistake);
      } else if (ev.type === 'step-complete' || ev.type === 'step-timeout') {
        finishedAt[ev.result.index] = t;
        liveAt[ev.result.index] = u.live;
      }
    trace?.({
      t,
      pose,
      coachStep: u.step,
      hands: tr.hands.length,
      live: u.live,
      progress: u.progress,
      stepScore: u.stepScore,
      fullCost: u.dtw?.fullCost ?? NaN,
      local: u.dtw?.local ?? NaN,
      stepFrame: u.stepFrame,
      events: u.events.map((ev) => (ev.type === 'step-complete' || ev.type === 'step-timeout' ? `${ev.type}#${ev.result.index + 1}=${ev.result.score}` : ev.type === 'tip' ? `tip:${ev.tip.key}${ev.tip.mistake ? `(${ev.tip.mistake})` : ''}` : ev.type)),
    });
    t = camera.nextFrame(t);
  }
  const steps: StepOutcome[] = spec.plan.map((p, k) => {
    const r = coach.results.find((x) => x.index === k);
    const completed = !!r?.completed;
    const score = r?.score ?? 0;
    return {
      index: k,
      kind: p.kind,
      right: p.kind === 'right',
      pass: completed && score >= FAIL_BELOW,
      completed,
      score,
      attempts: learner.log.attempts[k],
      latency: finishedAt[k] - learner.log.firstDone[k],
      liveAtEnd: liveAt[k],
      diag: diags[k][0] ?? null,
      diags: diags[k],
      tips: tipN[k],
      diagCosts: diagCosts[k],
    };
  });
  return {
    id: spec.id,
    split: spec.split,
    skill: spec.skill,
    expert: spec.expert,
    profile: spec.profile,
    mirror: spec.mirror,
    calibrated: spec.calibrated,
    aspect: spec.cam.aspect,
    fps: spec.cam.fps,
    handed: coach.handed,
    decision: coach.decision,
    view: { roll: Math.round((coach.engine.view.roll * 1800) / Math.PI) / 10, tilt: Math.round((coach.engine.view.tilt * 1800) / Math.PI) / 10 },
    steps,
    repRight: steps.every((s) => s.right),
    repPass: steps.every((s) => s.pass),
    simSec: Math.round(t * 10) / 10,
    aborted: coach.state !== 'done',
  };
}
