/**
 * Handedness-invariant coaching.
 *
 * A left-hander performs the mirror image of a right-handed expert (a mirrored square knot is
 * still a square knot). In `auto` mode two engines run side by side — one against the pack as
 * recorded, one against its mirror image — and the coach commits to whichever explains the
 * learner clearly better. `right` / `left` force one of them.
 *
 * "Clearly" matters: a wrong first step is explained badly by both, and committing on that
 * coin flip grades the rest of the rep against the wrong hand. So the coach commits only when
 * one hypothesis passes a step and beats the other by a margin; until then both engines stay
 * on the same step (when one ends a step, the other ends it with the same result) and the
 * next step is compared. A rep with no such step is decided on the totals.
 */
import type { AngleSample } from './angle';
import { CoachEngine, type CoachConfig, type CoachEvent, type CoachUpdate } from './coachEngine';
import { FAIL_BELOW } from './instructor';
import { mirrorPack } from './skillpack';
import type { TipContext } from './tips';
import type { HandFrame, SkillPack, StepResult } from './types';
import type { ViewEstimator } from './view';

export type Handedness = 'auto' | 'right' | 'left';

export interface HandedOptions {
  handedness: Handedness;
  cfg?: Partial<CoachConfig>;
  /** applied to the pack before mirroring (e.g. bone retargeting) */
  prepare?: (p: SkillPack) => SkillPack;
  /** in auto mode, a step decides only if the better hypothesis scores at least this … */
  decideMinScore?: number;
  /** … and at least this many points more than the other */
  decideMargin?: number;
  /**
   * Camera-angle estimators to carry across reps (the camera does not move between reps):
   * [as recorded, mirrored]. Fresh ones if left out.
   */
  views?: [ViewEstimator, ViewEstimator];
}

type StepEnd = Extract<CoachEvent, { type: 'step-complete' | 'step-timeout' }>;

/** What the auto mode based its choice on (for debugging and the eval). */
export interface HandedDecision {
  /** rep time (s) of the decision */
  t: number;
  /** step whose scores decided; -1 = no step was clear, decided on the rep totals */
  step: number;
  /** that step's score (or the rep total) under each hypothesis (as recorded, mirrored) */
  scores: [number, number];
}

/** step activity (see CoachEngine.stepActivity) that counts as moving, and as not moving */
const ACTIVE = 0.5;
const IDLE = 0.25;

export class HandedCoach {
  readonly base: SkillPack;
  readonly mode: Handedness;
  decision: HandedDecision | null = null;
  private engines: CoachEngine[];
  /** index of the committed engine (0 = as recorded, 1 = mirrored); null while undecided */
  private chosen: number | null;
  private decideMin: number;
  private decideMargin: number;
  private tip: TipContext = {};

  constructor(base: SkillPack, opts: HandedOptions) {
    this.base = base;
    this.mode = opts.handedness;
    const prep = opts.prepare ?? ((p: SkillPack) => p);
    const asRecorded = () => new CoachEngine(prep(base), opts.cfg, opts.views?.[0]);
    const mirrored = () => new CoachEngine(prep(mirrorPack(base)), opts.cfg, opts.views?.[1]);
    this.decideMin = opts.decideMinScore ?? FAIL_BELOW;
    this.decideMargin = opts.decideMargin ?? 20;
    if (this.mode === 'auto') {
      this.engines = [asRecorded(), mirrored()];
      this.chosen = null;
    } else if (this.mode === 'left') {
      this.engines = [mirrored()];
      this.chosen = 0;
    } else {
      this.engines = [asRecorded()];
      this.chosen = 0;
    }
  }

  /** The engine whose view the UI shows: the committed one, or the current leader. */
  get engine(): CoachEngine {
    if (this.chosen !== null) return this.engines[this.chosen];
    return this.engines[this.leader()];
  }

  /** 'right' = as recorded, 'left' = mirror image, null = still deciding. */
  get handed(): 'right' | 'left' | null {
    if (this.mode === 'left') return 'left';
    if (this.mode === 'right') return 'right';
    return this.chosen === null ? null : this.chosen === 0 ? 'right' : 'left';
  }

  get pack(): SkillPack {
    return this.engine.pack;
  }
  get state(): CoachEngine['state'] {
    return this.engine.state;
  }
  get step(): number {
    return this.engine.step;
  }
  get results(): StepResult[] {
    return this.engine.results;
  }
  get stepCount(): number {
    return this.engine.stepCount;
  }
  get lastT(): number {
    return this.engine.lastT;
  }
  get repStartT(): number {
    return this.engine.repStartT;
  }
  set tipCtx(c: TipContext) {
    this.tip = c;
    for (const e of this.engines) e.tipCtx = c;
  }
  get tipCtx(): TipContext {
    return this.tip;
  }
  total(): number {
    return this.engine.total();
  }
  runningTotal(): number {
    return this.engine.runningTotal();
  }

  reset(): void {
    for (const e of this.engines) e.reset();
    if (this.mode === 'auto') this.chosen = null;
    this.decision = null;
  }

  skip(): CoachEvent[] {
    if (this.chosen === null) this.chosen = this.leader();
    return this.engine.skip();
  }

  private leader(): number {
    const [a, b] = this.engines;
    if (!b) return 0;
    // the hypothesis whose working hand is moving beats one whose working hand sits still (with
    // the other hand resting in view, the mirrored hypothesis follows the resting hand: it can fit
    // a wrong attempt better and would then be the one diagnosing it)
    const on = (x: number) => x >= ACTIVE;
    const off = (x: number) => x < IDLE;
    if (on(a.stepActivity) && off(b.stepActivity)) return 0;
    if (on(b.stepActivity) && off(a.stepActivity)) return 1;
    const ca = a.liveCostValue;
    const cb = b.liveCostValue;
    if (Number.isNaN(cb)) return 0;
    if (Number.isNaN(ca)) return 1;
    return cb < ca ? 1 : 0;
  }

  get isAngleStep(): boolean {
    return this.engine.isAngleStep;
  }

  /** The hypothesis these scores clearly favour, or null. */
  private clear(s: [number, number]): number | null {
    const w = s[1] > s[0] ? 1 : 0;
    return s[w] >= this.decideMin && s[w] - s[1 - w] >= this.decideMargin ? w : null;
  }

  private commit(i: number, step: number, scores: [number, number], t: number): void {
    this.chosen = i;
    this.decision = { t, step, scores };
  }

  push(frame: HandFrame, aspect: number, angle?: AngleSample | null): CoachUpdate {
    if (this.chosen !== null) return this.engines[this.chosen].push(frame, aspect, angle);
    const lead = this.leader();
    const step = this.engines[0].step;
    const us = this.engines.map((e) => e.push(frame, aspect, angle));
    const repT = frame.t - this.engines[0].repStartT;
    const ends = us.map((u) => u.events.find((ev): ev is StepEnd => ev.type === 'step-complete' || ev.type === 'step-timeout'));
    const ender = ends.findIndex((x) => x);
    if (ender >= 0) {
      // the step ended under at least one hypothesis: compare the two on it
      const s = [0, 1].map((i) => ends[i]?.result.score ?? this.engines[i].currentBestScore) as [number, number];
      const w = this.clear(s);
      if (w !== null) {
        this.commit(w, step, s, repT);
        return us[w];
      }
      // not clear: the other hypothesis ends the step too, the same way, and both go on
      ends.forEach((x, i) => {
        if (!x) us[i].events.push(...this.engines[i].endStepAs(ends[ender]!.result, frame.t));
      });
      if (this.engines.every((e) => e.state === 'done')) {
        const tot = this.engines.map((e) => e.total()) as [number, number];
        const w2 = tot[1] > tot[0] ? 1 : tot[0] > tot[1] ? 0 : lead;
        this.commit(w2, -1, tot, repT);
        return us[w2];
      }
    }
    // undecided: show the leader's view and speak the tip of whichever hypothesis leads now. (Tips
    // used to be dropped whenever the lead changed on that frame; both engines had used up their
    // diagnosis on it, so the mistake was never named.)
    const u = us[lead];
    const now = this.leader();
    const isTip = (ev: CoachEvent) => ev.type === 'tip';
    const tips = us[now].events.some(isTip) ? us[now].events.filter(isTip) : u.events.filter(isTip);
    return { ...u, events: [...u.events.filter((ev) => !isTip(ev)), ...tips] };
  }
}
