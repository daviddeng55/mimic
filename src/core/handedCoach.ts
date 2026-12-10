/**
 * Handedness-invariant coaching.
 *
 * A left-hander performs the mirror image of a right-handed expert (a mirrored square knot is
 * still a square knot). In `auto` mode two engines run side by side during the first step —
 * one against the pack as recorded, one against its mirror image — and the coach commits to
 * whichever explains the learner better. `right` / `left` force one of them.
 */
import type { AngleSample } from './angle';
import { CoachEngine, type CoachConfig, type CoachEvent, type CoachUpdate } from './coachEngine';
import { mirrorPack } from './skillpack';
import type { TipContext } from './tips';
import type { HandFrame, SkillPack, StepResult } from './types';

export type Handedness = 'auto' | 'right' | 'left';

export interface HandedOptions {
  handedness: Handedness;
  cfg?: Partial<CoachConfig>;
  /** applied to the pack before mirroring (e.g. bone retargeting) */
  prepare?: (p: SkillPack) => SkillPack;
  /** in auto mode, decide after this much rep time with hands in view, even if step 1 has not finished */
  decideAfterSec?: number;
}

export class HandedCoach {
  readonly base: SkillPack;
  readonly mode: Handedness;
  private engines: CoachEngine[];
  /** index of the committed engine (0 = as recorded, 1 = mirrored); null while undecided */
  private chosen: number | null;
  private decideAfter: number;
  /** rep time with hands in view while undecided (s) */
  private viewTime = 0;
  private prevT = NaN;
  private tip: TipContext = {};

  constructor(base: SkillPack, opts: HandedOptions) {
    this.base = base;
    this.mode = opts.handedness;
    const prep = opts.prepare ?? ((p: SkillPack) => p);
    const asRecorded = () => new CoachEngine(prep(base), opts.cfg);
    const mirrored = () => new CoachEngine(prep(mirrorPack(base)), opts.cfg);
    this.decideAfter = opts.decideAfterSec ?? 10;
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
    this.viewTime = 0;
    this.prevT = NaN;
  }

  skip(): CoachEvent[] {
    if (this.chosen === null) this.chosen = this.leader();
    return this.engine.skip();
  }

  private leader(): number {
    const [a, b] = this.engines;
    if (!b) return 0;
    const ca = a.liveCostValue;
    const cb = b.liveCostValue;
    if (Number.isNaN(cb)) return 0;
    if (Number.isNaN(ca)) return 1;
    return cb < ca ? 1 : 0;
  }

  get isAngleStep(): boolean {
    return this.engine.isAngleStep;
  }

  push(frame: HandFrame, aspect: number, angle?: AngleSample | null): CoachUpdate {
    if (this.chosen !== null) return this.engines[this.chosen].push(frame, aspect, angle);
    const lead = this.leader();
    const us = this.engines.map((e) => e.push(frame, aspect, angle));
    const finished = us.findIndex((u) => u.events.some((ev) => (ev.type === 'step-complete' || ev.type === 'step-timeout') && ev.result.index === 0));
    const e0 = this.engines[0];
    // only time with someone in view is evidence; stepping away must not force a guess
    const dt = frame.t - this.prevT;
    this.prevT = frame.t;
    if (e0.state === 'active' && frame.hands.length && dt > 0) this.viewTime += Math.min(dt, 0.5);
    const timeUp = e0.state === 'active' && this.viewTime >= this.decideAfter;
    if (finished >= 0 || timeUp) {
      // compare how well each hypothesis explains step 1 so far
      const score = (i: number) => {
        const r = this.engines[i].results.find((x) => x.index === 0);
        return r ? r.score : this.engines[i].currentBestScore;
      };
      const s0 = score(0);
      const s1 = score(1);
      this.chosen = s1 > s0 ? 1 : s0 > s1 ? 0 : lead;
      return us[this.chosen];
    }
    // undecided: show the leader's view; only its tips are spoken
    const u = us[lead];
    return { ...u, events: u.events.filter((ev) => ev.type !== 'tip' || lead === this.leader()) };
  }
}
