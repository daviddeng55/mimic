/**
 * The live coaching state machine. Feed it learner frames; it tracks which expert step the
 * learner is on, how far into the step they are (streaming DTW), live and final match %,
 * and when to offer a tip.
 */
import { FEAT_DIM, frameDistance, frameFeatures, meanFeatures } from './features';
import { StreamingDTW, type StreamState } from './dtw';
import { costToScore, DEFAULT_C50, weightedTotal } from './scoring';
import { packAspect, stepDuration } from './skillpack';
import { bestTip, type Diagnosis, type TipContext } from './tips';
import type { HandFrame, HandObs, Side, SkillPack, StepResult } from './types';

export interface CoachConfig {
  c50: number;
  /** progress (0..1) at which a step counts as performed */
  completeProgress: number;
  /** consecutive frames at the end before completing */
  holdFrames: number;
  /** a step only counts as performed if its match is at least this; otherwise it eventually times out */
  minCompleteScore: number;
  /** a step cannot complete faster than this fraction of the expert's duration, and its
   *  alignment must span at least this fraction in learner time (no "teleporting" through it) */
  minStepFrac: number;
  /** live score below which the learner is "off" */
  tipScore: number;
  tipHoldSec: number;
  tipCooldownSec: number;
  /** give up on a step after max(timeoutMinSec, timeoutFactor × expert duration) */
  timeoutFactor: number;
  timeoutMinSec: number;
  /** ghost runs this far (s) ahead of the learner so it shows what comes next */
  ghostLeadSec: number;
  /** smoothing of the live score (EMA weight of the newest frame) */
  liveAlpha: number;
  /** a hand that drops out (occlusion, motion blur) is held at its last pose for this long */
  holdMissingSec: number;
  /** step timeouts only count time with at least one hand in view */
  pauseWhenNoHands: boolean;
}

export const DEFAULT_COACH: CoachConfig = {
  c50: DEFAULT_C50,
  completeProgress: 0.92,
  holdFrames: 3,
  minCompleteScore: 45,
  minStepFrac: 0.5,
  tipScore: 55,
  tipHoldSec: 1.2,
  tipCooldownSec: 7,
  timeoutFactor: 5,
  timeoutMinSec: 12,
  ghostLeadSec: 0.3,
  liveAlpha: 0.15,
  holdMissingSec: 0.4,
  pauseWhenNoHands: true,
};

export type CoachEvent =
  | { type: 'rep-start' }
  | { type: 'step-complete'; result: StepResult }
  | { type: 'step-timeout'; result: StepResult }
  | { type: 'rep-complete'; total: number; results: StepResult[] }
  | { type: 'tip'; tip: Diagnosis; step: number };

export interface CoachUpdate {
  step: number;
  /** expert frame index within the step */
  stepFrame: number;
  /** absolute expert frame to draw as the ghost */
  ghostFrame: number;
  progress: number;
  /** 0..100, smoothed */
  live: number;
  /** 0..100 if the step ended now */
  stepScore: number;
  handsVisible: number;
  events: CoachEvent[];
  dtw: StreamState | null;
}

const RING = 20;

export class CoachEngine {
  readonly cfg: CoachConfig;
  readonly expert: Float32Array[][];
  readonly results: StepResult[] = [];
  state: 'waiting' | 'active' | 'done' = 'waiting';
  step = 0;
  repStartT = 0;
  lastT = 0;
  tipCtx: TipContext = {};

  private dtw!: StreamingDTW<Float32Array>;
  private stepStartT = 0;
  private endFrames = 0;
  private bestFull = Infinity;
  private bestTimeout = Infinity;
  private liveCost = NaN;
  private lowSince = -1;
  private lastTipAt = -Infinity;
  private lastTipKey: string | undefined;
  private ringU: Float32Array[] = [];
  private ringE: Int32Array = new Int32Array(RING);
  private ringN = 0;
  private ringPos = 0;
  private seenHands = 0;
  private feat = new Float32Array(FEAT_DIM);
  private prevT = 0;
  private lastIndex = 0;
  private lastProgress = 0;
  private lastSeen: Partial<Record<Side, { hand: HandObs; t: number }>> = {};
  /** time in the current step that counts towards its timeout */
  private activeTime = 0;

  constructor(
    readonly pack: SkillPack,
    cfg: Partial<CoachConfig> = {},
  ) {
    this.cfg = { ...DEFAULT_COACH, c50: pack.scoring?.c50 ?? DEFAULT_C50, ...cfg };
    const aspect = packAspect(pack);
    const opts = { aspect, view: pack.source.view };
    this.expert = pack.steps.map((s) => pack.frames.slice(s.start, s.end).map((f) => frameFeatures(f, opts)));
    for (let i = 0; i < RING; i++) this.ringU.push(new Float32Array(FEAT_DIM));
    this.beginStep(0, 0);
  }

  get stepCount(): number {
    return this.pack.steps.length;
  }

  /** Smoothed local cost (NaN when nothing is being matched). */
  get liveCostValue(): number {
    return this.liveCost;
  }

  /** Best score the current step would get if it ended now (0 before any match). */
  get currentBestScore(): number {
    const c = Math.min(this.bestFull, this.bestTimeout);
    return Number.isFinite(c) ? costToScore(c, this.cfg.c50) : 0;
  }

  private beginStep(i: number, t: number): void {
    this.step = i;
    this.stepStartT = t;
    this.endFrames = 0;
    this.bestFull = Infinity;
    this.bestTimeout = Infinity;
    this.liveCost = NaN;
    this.lowSince = -1;
    this.ringN = 0;
    this.activeTime = 0;
    this.lastIndex = 0;
    this.lastProgress = 0;
    if (i < this.expert.length) this.dtw = new StreamingDTW(this.expert[i], frameDistance);
  }

  reset(): void {
    this.results.length = 0;
    this.state = 'waiting';
    this.seenHands = 0;
    this.lastTipAt = -Infinity;
    this.lastTipKey = undefined;
    this.lastSeen = {};
    this.beginStep(0, 0);
  }

  /** Fills short dropouts with the hand's last pose (causal; the learner never sees a future frame). */
  private holdHands(frame: HandFrame): HandFrame {
    const hands = [...frame.hands];
    for (const side of ['Left', 'Right'] as const) {
      const cur = hands.find((h) => h.side === side);
      if (cur) this.lastSeen[side] = { hand: cur, t: frame.t };
      else {
        const prev = this.lastSeen[side];
        if (prev && frame.t - prev.t <= this.cfg.holdMissingSec) hands.push(prev.hand);
      }
    }
    return hands.length === frame.hands.length ? frame : { t: frame.t, hands };
  }

  private finishStep(t: number, completed: boolean, events: CoachEvent[]): void {
    const s = this.pack.steps[this.step];
    const result: StepResult = {
      index: this.step,
      label: s.label,
      score: Math.round(costToScore(Number.isFinite(this.bestFull) ? this.bestFull : this.bestTimeout, this.cfg.c50) * 10) / 10,
      durationSec: Math.max(0, t - this.stepStartT),
      completed,
    };
    this.results.push(result);
    events.push({ type: completed ? 'step-complete' : 'step-timeout', result });
    if (this.step + 1 >= this.stepCount) {
      this.state = 'done';
      events.push({ type: 'rep-complete', total: this.total(), results: [...this.results] });
    } else this.beginStep(this.step + 1, t);
  }

  /** Skip the current step (learner pressed "next"). */
  skip(): CoachEvent[] {
    const events: CoachEvent[] = [];
    if (this.state === 'done') return events;
    if (this.state === 'waiting') {
      this.state = 'active';
      this.repStartT = this.lastT;
    }
    this.finishStep(this.lastT, false, events);
    return events;
  }

  /** Duration-weighted total over all steps (unfinished steps count as 0). */
  total(): number {
    const scores = this.pack.steps.map((_, i) => this.results.find((r) => r.index === i)?.score ?? 0);
    const weights = this.pack.steps.map((_, i) => stepDuration(this.pack, i));
    return Math.round(weightedTotal(scores, weights) * 10) / 10;
  }

  /** Mean score of the steps finished so far (for display mid-rep). */
  runningTotal(): number {
    if (!this.results.length) return 0;
    const weights = this.results.map((r) => stepDuration(this.pack, r.index));
    return Math.round(weightedTotal(this.results.map((r) => r.score), weights) * 10) / 10;
  }

  push(frame: HandFrame, aspect: number): CoachUpdate {
    const events: CoachEvent[] = [];
    const t = frame.t;
    this.lastT = t;
    const handsVisible = frame.hands.length;
    const idle: CoachUpdate = { step: this.step, stepFrame: 0, ghostFrame: this.ghostAbs(0), progress: 0, live: 0, stepScore: 0, handsVisible, events, dtw: null };
    if (this.state === 'done') return { ...idle, step: this.stepCount - 1, progress: 1 };

    if (this.state === 'waiting') {
      this.seenHands = handsVisible ? this.seenHands + 1 : 0;
      if (this.seenHands < 3) return idle;
      this.state = 'active';
      this.repStartT = t;
      this.stepStartT = t;
      this.prevT = t;
      this.lastTipAt = t - this.cfg.tipCooldownSec + 2; // first tip no sooner than 2 s in
      events.push({ type: 'rep-start' });
    }

    const dt = Math.max(0, Math.min(0.5, t - this.prevT));
    this.prevT = t;
    const held = this.holdHands(frame);
    if (held.hands.length || !this.cfg.pauseWhenNoHands) this.activeTime += dt;
    const elapsed = t - this.stepStartT;
    const expertDur = stepDuration(this.pack, this.step);

    if (!held.hands.length) {
      // nobody in view: nothing to match. Freeze progress; nudge them back after a moment.
      this.liveCost = NaN;
      if (this.lowSince < 0) this.lowSince = t;
      if (t - this.lowSince >= this.cfg.tipHoldSec && t - this.lastTipAt >= this.cfg.tipCooldownSec) {
        this.lastTipAt = t;
        this.lastTipKey = 'show-both';
        events.push({ type: 'tip', tip: { key: 'show-both', text: 'Bring both hands back into view.', severity: 3 }, step: this.step });
      }
      return { ...idle, live: NaN, ghostFrame: this.ghostAbs(this.lastIndex), stepFrame: this.lastIndex, progress: this.lastProgress };
    }

    const f = frameFeatures(held, { aspect, view: 'facing' }, this.feat);
    const st = this.dtw.push(f, t);
    this.lastIndex = st.index;
    this.lastProgress = st.progress;


    // live score: smoothed local distance to the aligned expert frame
    this.liveCost = Number.isNaN(this.liveCost) ? st.local : this.liveCost + this.cfg.liveAlpha * (st.local - this.liveCost);
    const live = costToScore(this.liveCost, this.cfg.c50);

    // remember recent frames for tips
    this.ringU[this.ringPos].set(f);
    this.ringE[this.ringPos] = st.index;
    this.ringPos = (this.ringPos + 1) % RING;
    this.ringN = Math.min(RING, this.ringN + 1);

    const atEnd =
      st.progress >= this.cfg.completeProgress &&
      elapsed >= this.cfg.minStepFrac * expertDur &&
      st.fullSpan >= this.cfg.minStepFrac * expertDur &&
      costToScore(st.fullCost, this.cfg.c50) >= this.cfg.minCompleteScore;
    if (atEnd) {
      this.endFrames++;
      if (st.fullCost < this.bestFull) this.bestFull = st.fullCost;
    } else this.endFrames = 0;
    const stepScore = costToScore(Math.min(this.bestFull, st.fullCost), this.cfg.c50);

    const update: CoachUpdate = {
      step: this.step,
      stepFrame: st.index,
      ghostFrame: this.ghostAbs(st.index),
      progress: st.progress,
      live,
      stepScore,
      handsVisible,
      events,
      dtw: st,
    };

    if (this.endFrames >= this.cfg.holdFrames) {
      this.finishStep(t, true, events);
      return update;
    }
    // track the best whole-step alignment seen, so a timeout still reports how close they got
    if (st.fullCost < this.bestTimeout) this.bestTimeout = st.fullCost;
    if (this.activeTime > Math.max(this.cfg.timeoutMinSec, this.cfg.timeoutFactor * expertDur)) {
      this.finishStep(t, false, events);
      return update;
    }

    // tips
    if (live < this.cfg.tipScore) {
      if (this.lowSince < 0) this.lowSince = t;
      if (t - this.lowSince >= this.cfg.tipHoldSec && t - this.lastTipAt >= this.cfg.tipCooldownSec && this.ringN >= 5) {
        const tip = this.diagnoseRecent();
        if (tip) {
          this.lastTipAt = t;
          this.lastTipKey = tip.key;
          events.push({ type: 'tip', tip, step: this.step });
        }
      }
    } else this.lowSince = -1;

    return update;
  }

  private ghostAbs(stepFrame: number): number {
    const s = this.pack.steps[Math.min(this.step, this.stepCount - 1)];
    const lead = Math.round(this.cfg.ghostLeadSec * this.pack.fps);
    return Math.min(s.end - 1, s.start + stepFrame + lead);
  }

  private diagnoseRecent(): Diagnosis | null {
    const us: Float32Array[] = [];
    const es: Float32Array[] = [];
    const ex = this.expert[this.step];
    for (let k = 0; k < this.ringN; k++) {
      const i = (this.ringPos - 1 - k + RING) % RING;
      us.push(this.ringU[i]);
      es.push(ex[Math.min(ex.length - 1, this.ringE[i])]);
    }
    const tip = bestTip(meanFeatures(us), meanFeatures(es), this.tipCtx, this.lastTipKey);
    if (tip) return tip;
    const authored = this.pack.steps[this.step].tip;
    return authored ? { key: `step-${this.step}`, text: authored, severity: 1 } : null;
  }
}
