/**
 * The "mistakes" demo learner: a simulated person in front of a simulated webcam who makes one
 * real technique mistake on most steps of the shipped square-knot demo, waits for the coach to
 * name it, then gets it right. It shows, without a camera, what the live coach is for.
 *
 * Closed loop, like the eval (src/sim/sim.ts): the learner watches which step the coach is on.
 */
import { mulberry32, type TwoHandPose } from '../core/fixture';
import type { RawHand } from '../core/handAssign';
import { SimCamera, SimLearner, wrongApplies, type StepPlan } from './sim';
import { skillById, type WrongKind } from './skills';

/** Mistakes the demo shows, in order of preference per step (the first that applies to the step). */
const SHOWCASE: WrongKind[][] = [[], ['open-hand', 'flip-palm'], ['flip-palm', 'wrong-direction'], ['half', 'open-hand'], []];

export class DemoLearner {
  readonly learner: SimLearner;
  readonly camera: SimCamera;
  readonly plan: StepPlan[];
  private prev = 0;

  constructor(seed: number) {
    const skill = skillById('square-knot');
    const n = skill.stepEnds.length;
    this.plan = Array.from({ length: n }, (_, k) => ({ kind: (SHOWCASE[k] ?? []).find((w) => wrongApplies(skill, k, w)) ?? 'right' }));
    const rand = mulberry32(seed);
    this.learner = new SimLearner(skill, this.plan, { speed: 1.15, warp: 0.15, poseError: 0.2, hesitate: 0, patience: 2.6, reaction: 0.5, preroll: 0.8 }, rand);
    this.camera = new SimCamera(
      {
        aspect: 4 / 3,
        fps: 30,
        frameJitter: 0.05,
        frameDrop: 0,
        scale: 1.25,
        offset: [0, 0.04],
        noise: 0.003,
        tipGain: 1.5,
        zGain: 2,
        wobble: 0.015,
        dropout: 0,
        burst: 2,
        overlapLoss: 0.05,
        labelFlip: 0,
        glitch: 0,
      },
      { mirror: false, anatomy: { finger: 1, thumb: 1 } },
      mulberry32(seed ^ 0x9e3779b9),
    );
  }

  /** The planned mistake for step k ('right' if none). */
  mistakeAt(k: number): string {
    return this.plan[k]?.kind ?? 'right';
  }

  /** Raw detections at time t (s), given the coach's current step. */
  frame(t: number, coachStep: number, done: boolean): RawHand[] {
    const pose: TwoHandPose = this.learner.step(t, Math.max(0, t - this.prev), coachStep, done);
    this.prev = t;
    return this.camera.capture(pose, t);
  }

  /** The coach named a mistake on step k: the learner takes the tip on the next attempt. */
  heard(k: number): void {
    this.learner.correct(k);
  }
}
