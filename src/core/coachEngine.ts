/**
 * The live coaching state machine. Feed it learner frames; it tracks which expert step the
 * learner is on, how far into the step they are (streaming DTW), live and final match %,
 * and when to offer a tip.
 */
import { ViewEstimator } from './view';
import { AngleFilter, angleScore, angleTip, type AngleSample } from './angle';
import { FEAT_DIM, frameDistance, frameFeatures, meanFeatures, OFF_MASK } from './features';
import { StreamingDTW, type StreamState } from './dtw';
import { costToScore, DEFAULT_C50, weightedTotal } from './scoring';
import { packAspect, stepDuration } from './skillpack';
import { bestTip, type Diagnosis, type TipContext } from './tips';
import { buildTemplates, DEFAULT_MISTAKE, diagnoseAttempt, type MistakeConfig, type Template } from './mistakes';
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
  /**
   * A step only completes while the learner's current pose matches the expert frame it is
   * aligned to (near the step's end) at least this well (0..100). Progress alone is relative:
   * once a learner has passed the end of the step, nothing in the step explains their pose
   * better, so a movement that sweeps past the end pose on its way elsewhere would complete.
   */
  endScore: number;
  /**
   * Mistake diagnosis: when an attempt stops (the learner holds still this long, s) without the
   * step completing, the coach names what went wrong. Set `diagnose` false to turn it off.
   */
  diagnose: boolean;
  settleSec: number;
  /** pose change (frame distance between the last 0.2 s and the 0.2 s before) that still counts as still */
  stillDist: number;
  /** on a jittery stream, still also means within this × the measured jitter (palm widths) */
  stillJitter: number;
  /** no diagnosis before this much active time in the step, nor before this fraction of the expert's duration */
  diagnoseMinSec: number;
  diagnoseMinFrac: number;
  /** a learner who never holds still is diagnosed anyway after this long (s, and × expert duration) */
  diagnoseMaxSec: number;
  diagnoseMaxFrac: number;
  /** a learner who has not moved at all since the step began is told to start after this long (s, and × expert duration) */
  idleSec: number;
  idleFrac: number;
  /**
   * "you stopped half way" only once they have spent this many × the expert's duration on the
   * step: a learner who pauses mid-move at the expert's pace is still doing it.
   */
  incompleteFrac: number;
  /** a mistake can be named this long after a generic tip (s) */
  afterTipSec: number;
  /**
   * Learner pace: the diagnosis timers stretch by (median time taken ÷ expert's time over the
   * learner's recent completed steps) ÷ paceRef, clamped to 1…paceMax. A slow beginner pausing
   * mid-move is not told they stopped half way.
   */
  paceRef: number;
  paceMax: number;
  /** with the camera-angle estimator on, name no mistake before it has fitted this often (up to viewWaitSec into a step) */
  viewFits: number;
  viewWaitSec: number;
  /** the learner has started the step once their pose is this far from where they began it,
   *  as a fraction of how far the expert's pose travels in the step (and at least `movedMin`) */
  movedFrac: number;
  movedMin: number;
  mistake: MistakeConfig;
  /**
   * Never grade on bad tracking: a frame is not matched (no progress, no score, no diagnosis)
   * when a hand the step needs is missing, or a hand's detection confidence is below this.
   * Time still runs, so hiding a hand cannot stall a step forever.
   */
  gradeMinScore: number;
  /** a hand is needed in a step if the expert shows it in at least this fraction of the step's frames */
  needFrac: number;
  /** learn the camera's roll/tilt relative to the expert's view and grade as if level (core/view.ts) */
  view: boolean;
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
  endScore: 70,
  diagnose: true,
  settleSec: 1.2,
  stillDist: 0.12,
  stillJitter: 0.55,
  diagnoseMinSec: 1.5,
  diagnoseMinFrac: 0.8,
  diagnoseMaxSec: 10,
  diagnoseMaxFrac: 4,
  idleSec: 4,
  idleFrac: 2,
  incompleteFrac: 2.5,
  afterTipSec: 1,
  paceRef: 1.6,
  viewFits: 4,
  viewWaitSec: 8,
  paceMax: 3,
  movedFrac: 0.4,
  movedMin: 0.08,
  mistake: DEFAULT_MISTAKE,
  gradeMinScore: 0.6,
  needFrac: 0.8,
  view: true,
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
  /** false while tracking is too unsure to grade (a hand the step needs is missing, or low confidence) */
  graded?: boolean;
  events: CoachEvent[];
  dtw: StreamState | null;
  /** angle steps only */
  angle?: AngleUpdate;
}

export interface AngleUpdate {
  /** filtered bend (degrees), NaN when the rod is not visible */
  value: number;
  target: number;
  tol: number;
  within: boolean;
  /** 0..1 of the hold time completed */
  hold: number;
}

const RING = 20;
const expertDurOf = (p: SkillPack, i: number) => stepDuration(p, i);
/** learner frames kept for the mistake diagnosis (≈ 20 s at 30 fps) */
const ATTEMPT_MAX = 600;

export class CoachEngine {
  readonly cfg: CoachConfig;
  readonly expert: Float32Array[][];
  readonly results: StepResult[] = [];
  /** time taken ÷ expert time of recently completed steps (kept across reps) */
  private paces: number[] = [];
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
  /** when a mistake was last named (generic tips do not hold a diagnosis back for long) */
  private lastMistakeAt = -Infinity;
  private lastTipKey: string | undefined;
  private ringU: Float32Array[] = [];
  private ringE: Int32Array = new Int32Array(RING);
  private ringN = 0;
  private ringPos = 0;
  private seenHands = 0;
  private feat = new Float32Array(FEAT_DIM);
  private rawFeat = new Float32Array(FEAT_DIM);
  /** the learner camera's turn relative to the expert's, learned while coaching (shared across reps if given) */
  readonly view: ViewEstimator;
  private prevT = 0;
  private lastIndex = 0;
  private lastProgress = 0;
  private lastSeen: Partial<Record<Side, { hand: HandObs; t: number }>> = {};
  /** time in the current step that counts towards its timeout */
  private activeTime = 0;
  // angle steps
  private angleFilter = new AngleFilter();
  private holdStart = -1;
  private holdErrs: number[] = [];
  private bestAbs = Infinity;
  private lostSince = -1;
  private lastFreshT = -Infinity;
  // mistake diagnosis
  private templates: (Template[] | null)[] = [];
  /** hands each step needs (the expert shows them in most of its frames) */
  private needs: Side[][] = [];
  /** consecutive ungraded frames (tracking too unsure) */
  private ungraded = 0;
  /** how far the expert's pose travels from its start in each step (frame distance) */
  private excursion: number[] = [];
  private attempt: Float32Array[] = [];
  private attemptT: number[] = [];
  private stillSince = -1;
  private diagnosedAt = -Infinity;
  /** the learner has moved since the last diagnosis (a new attempt) */
  private movedSince = true;
  private startPose: Float32Array | null = null;
  /** largest distance from the step's starting pose so far (diagnostics) */
  startDrift = 0;
  /** landmark jitter of the stream (palm widths), from the frames */
  private jitter = 0;
  /** the same, counting only the hands this step uses (see stepActivity) */
  private needDrift = 0;
  private needStart: Float32Array | null = null;
  /** what triggered the last diagnosis: 1 idle, 2 settled, 3 long (diagnostics) */
  private trigger = 0;
  /** last mistake named in this step */
  lastMistake: Diagnosis | null = null;

  constructor(
    readonly pack: SkillPack,
    cfg: Partial<CoachConfig> = {},
    view?: ViewEstimator,
  ) {
    this.cfg = { ...DEFAULT_COACH, c50: pack.scoring?.c50 ?? DEFAULT_C50, ...cfg };
    this.view = view ?? new ViewEstimator();
    const aspect = packAspect(pack);
    const opts = { aspect, view: pack.source.view };
    this.expert = pack.steps.map((s) => (s.angle ? [] : pack.frames.slice(s.start, s.end).map((f) => frameFeatures(f, opts))));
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
    const st = this.pack.steps[Math.min(this.step, this.stepCount - 1)];
    if (st?.angle) return Number.isFinite(this.bestAbs) ? angleScore(this.bestAbs, st.angle.tol) : 0;
    const c = Math.min(this.bestFull, this.bestTimeout);
    return Number.isFinite(c) ? costToScore(c, this.c50) : 0;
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
    this.holdStart = -1;
    this.holdErrs = [];
    this.bestAbs = Infinity;
    this.angleFilter.reset();
    this.attempt = [];
    this.attemptT = [];
    this.stillSince = -1;
    this.diagnosedAt = -Infinity;
    this.movedSince = false;
    this.startPose = null;
    this.startDrift = 0;
    this.needDrift = 0;
    this.needStart = null;
    this.lastMistake = null;
    if (i < this.expert.length && this.expert[i].length) this.dtw = new StreamingDTW(this.expert[i], frameDistance);
  }

  /** Match tolerance of the current step (pose distance scoring 50 %). */
  private get c50(): number {
    return this.pack.steps[Math.min(this.step, this.stepCount - 1)]?.c50 ?? this.cfg.c50;
  }

  private get passScore(): number {
    return this.pack.steps[Math.min(this.step, this.stepCount - 1)]?.pass ?? this.cfg.minCompleteScore;
  }

  reset(): void {
    this.results.length = 0;
    this.state = 'waiting';
    this.seenHands = 0;
    this.lastTipAt = -Infinity;
    this.lastMistakeAt = -Infinity;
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

  private finishStep(t: number, completed: boolean, events: CoachEvent[], given?: number): void {
    const s = this.pack.steps[this.step];
    const score =
      given ??
      (s.angle
        ? completed
          ? angleScore(this.holdErrs.reduce((a, b) => a + b, 0) / Math.max(1, this.holdErrs.length), s.angle.tol)
          : angleScore(this.bestAbs, s.angle.tol)
        : costToScore(Number.isFinite(this.bestFull) ? this.bestFull : this.bestTimeout, this.c50));
    const result: StepResult = {
      index: this.step,
      label: s.label,
      score: Math.round(score * 10) / 10,
      durationSec: Math.max(0, t - this.stepStartT),
      completed,
    };
    this.results.push(result);
    // pace from steps done without help: a step completed after tips took long for another reason
    if (completed && this.lastTipAt < this.stepStartT) {
      this.paces.push(result.durationSec / Math.max(0.3, stepDuration(this.pack, result.index)));
      if (this.paces.length > 6) this.paces.shift();
    }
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

  /**
   * End the current step with a result decided elsewhere and move on. Auto handedness uses it
   * to keep its two hypotheses on the same step while it is still undecided.
   */
  endStepAs(r: Pick<StepResult, 'completed' | 'score'>, t: number): CoachEvent[] {
    const events: CoachEvent[] = [];
    if (this.state === 'active') this.finishStep(t, r.completed, events, r.score);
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

  /** Is the current step graded on an object angle? */
  get isAngleStep(): boolean {
    return !!this.pack.steps[Math.min(this.step, this.stepCount - 1)]?.angle;
  }

  /**
   * Feed one learner frame. `angle` is the bend measured in this camera frame (angle steps);
   * pose steps ignore it.
   */
  push(frame: HandFrame, aspect: number, angle?: AngleSample | null): CoachUpdate {
    if (frame.jitter !== undefined && Number.isFinite(frame.jitter)) this.jitter = frame.jitter;
    const events: CoachEvent[] = [];
    const t = frame.t;
    this.lastT = t;
    const handsVisible = frame.hands.length;
    const idle: CoachUpdate = { step: this.step, stepFrame: 0, ghostFrame: this.ghostAbs(0), progress: 0, live: 0, stepScore: 0, handsVisible, events, dtw: null };
    if (this.state === 'done') return { ...idle, step: this.stepCount - 1, progress: 1 };

    if (this.state === 'waiting') {
      const seen = handsVisible > 0 || (this.isAngleStep && angle?.value != null);
      this.seenHands = seen ? this.seenHands + 1 : 0;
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
    if (this.isAngleStep) return this.pushAngle(t, dt, handsVisible, angle ?? null, events);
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

    if (!this.gradable(held)) {
      // tracking too unsure to grade: hold everything where it is (the attempt is still
      // remembered, for naming a mistake once tracking is good again)
      const fu = frameFeatures(held, { aspect, view: 'facing' }, this.feat);
      if (this.cfg.view) this.view.apply(fu);
      this.trackAttempt(fu, t);
      this.ungraded++;
      this.liveCost = NaN;
      if (this.ungraded * dt >= 1.5 && t - this.lastTipAt >= this.cfg.tipCooldownSec) {
        const miss = this.stepNeeds().find((sd) => !held.hands.some((hd) => hd.side === sd));
        const tip: Diagnosis = miss
          ? { key: `show-${miss}`, text: `Keep your ${(this.tipCtx.sideWord ?? ((x: Side) => x.toLowerCase()))(miss)} hand in view.`, severity: 3, side: miss }
          : { key: 'tracking', text: 'Tracking is unsure: more light, or hold your hands a little further apart.', severity: 2 };
        this.lastTipAt = t;
        this.lastTipKey = tip.key;
        events.push({ type: 'tip', tip, step: this.step });
      }
      return { ...idle, live: NaN, graded: false, stepScore: this.currentBestScore, ghostFrame: this.ghostAbs(this.lastIndex), stepFrame: this.lastIndex, progress: this.lastProgress };
    }
    this.ungraded = 0;

    const f = frameFeatures(held, { aspect, view: 'facing' }, this.feat);
    if (this.cfg.view) {
      this.rawFeat.set(f);
      this.view.apply(f);
    }
    const st = this.dtw.push(f, t);
    if (this.cfg.view) this.view.observe(this.rawFeat, this.expert[this.step]?.[st.index], t);
    this.lastIndex = st.index;
    this.lastProgress = st.progress;


    // live score: smoothed local distance to the aligned expert frame
    this.liveCost = Number.isNaN(this.liveCost) ? st.local : this.liveCost + this.cfg.liveAlpha * (st.local - this.liveCost);
    const live = costToScore(this.liveCost, this.c50);

    // remember recent frames for tips
    this.ringU[this.ringPos].set(f);
    this.ringE[this.ringPos] = st.index;
    this.ringPos = (this.ringPos + 1) % RING;
    this.ringN = Math.min(RING, this.ringN + 1);

    this.trackAttempt(f, t);

    const cost = st.fullCost;
    const atEnd =
      st.progress >= this.cfg.completeProgress &&
      elapsed >= this.cfg.minStepFrac * expertDur &&
      st.fullSpan >= this.cfg.minStepFrac * expertDur &&
      costToScore(cost, this.c50) >= this.passScore &&
      costToScore(st.local, this.c50) >= this.cfg.endScore;
    if (atEnd) {
      this.endFrames++;
      if (cost < this.bestFull) this.bestFull = cost;
    } else this.endFrames = 0;
    const stepScore = costToScore(Math.min(this.bestFull, cost), this.c50);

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
    if (cost < this.bestTimeout) this.bestTimeout = cost;
    if (this.activeTime > this.pace * Math.max(this.cfg.timeoutMinSec, this.cfg.timeoutFactor * expertDur)) {
      this.finishStep(t, false, events);
      return update;
    }

    // a stopped (or long) attempt that did not complete: name the mistake
    if (this.cfg.diagnose && this.dueDiagnosis(t, expertDur)) {
      const tip = this.diagnoseMistake(t);
      if (tip) {
        this.lastTipAt = t;
        this.lastMistakeAt = t;
        this.lastTipKey = tip.key;
        this.lowSince = -1;
        events.push({ type: 'tip', tip, step: this.step });
        return update;
      }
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

  private pushAngle(t: number, dt: number, handsVisible: number, sample: AngleSample | null, events: CoachEvent[]): CoachUpdate {
    const chk = this.pack.steps[this.step].angle!;
    const a = this.angleFilter.push(sample, t);
    const seen = Number.isFinite(a);
    // the filter bridges short gaps for display, but a hold only counts while the rod is actually seen
    const fresh = sample?.value != null;
    if (fresh) this.lastFreshT = t;
    else if (t - this.lastFreshT > 0.3) this.holdStart = -1;
    if (seen || handsVisible || !this.cfg.pauseWhenNoHands) this.activeTime += dt;
    const base: CoachUpdate = { step: this.step, stepFrame: 0, ghostFrame: this.ghostAbs(0), progress: 0, live: NaN, stepScore: this.currentBestScore, handsVisible, events, dtw: null };
    if (!seen) {
      this.liveCost = NaN;
      this.holdStart = -1;
      if (this.lostSince < 0) this.lostSince = t;
      if (t - this.lostSince >= 2 && t - this.lastTipAt >= this.cfg.tipCooldownSec) {
        this.lastTipAt = t;
        this.lastTipKey = 'rod';
        events.push({ type: 'tip', tip: { key: 'rod', text: 'Hold the rod up in front of the camera, against a plain background.', severity: 3 }, step: this.step });
      }
      return { ...base, angle: { value: NaN, target: chk.target, tol: chk.tol, within: false, hold: 0 } };
    }
    this.lostSince = -1;
    const abs = Math.abs(a - chk.target);
    const live = angleScore(abs, chk.tol);
    // a cost on the pose scale (for the handedness leader check)
    this.liveCost = (abs / Math.max(0.1, chk.tol)) * 0.3;
    if (abs < this.bestAbs) this.bestAbs = abs;
    const within = abs <= chk.tol;
    let hold = 0;
    if (within && (fresh || this.holdStart >= 0)) {
      if (this.holdStart < 0) {
        this.holdStart = t;
        this.holdErrs = [];
      }
      if (fresh) this.holdErrs.push(abs);
      hold = Math.min(1, (t - this.holdStart) / Math.max(0.05, chk.holdSec));
    } else this.holdStart = -1;
    const progress = within ? 0.7 + 0.3 * hold : chk.target > 0 ? 0.7 * Math.max(0, Math.min(1, a / chk.target)) : 0;
    const update: CoachUpdate = { ...base, progress, live, stepScore: this.currentBestScore, angle: { value: a, target: chk.target, tol: chk.tol, within, hold } };
    if (within && hold >= 1 && fresh) {
      this.finishStep(t, true, events);
      return update;
    }
    if (this.activeTime > Math.max(this.cfg.timeoutMinSec, 20, 8 * chk.holdSec)) {
      this.finishStep(t, false, events);
      return update;
    }
    if (!within) {
      if (this.lowSince < 0) this.lowSince = t;
      if (t - this.lowSince >= this.cfg.tipHoldSec && t - this.lastTipAt >= this.cfg.tipCooldownSec) {
        const tip = angleTip(a, chk.target, chk.tol);
        if (tip) {
          this.lastTipAt = t;
          this.lastTipKey = tip.key;
          events.push({ type: 'tip', tip: { ...tip, severity: 2 }, step: this.step });
        }
      }
    } else this.lowSince = -1;
    return update;
  }

  /** Keeps the attempt's frames and whether the learner is holding still. */
  private trackAttempt(f: Float32Array, t: number): void {
    this.attempt.push(Float32Array.from(f));
    this.attemptT.push(t);
    if (this.attempt.length > ATTEMPT_MAX) {
      this.attempt.shift();
      this.attemptT.shift();
    }
    const n = this.attempt.length;
    // still: the last 0.25 s and a 0.25 s window half a second earlier are the same pose (a
    // longer baseline than one frame, so slow movement is not mistaken for holding still)
    let a = n - 1;
    while (a > 0 && t - this.attemptT[a - 1] <= 0.25) a--;
    let c = a;
    while (c > 0 && this.attemptT[a] - this.attemptT[c - 1] <= 0.25) c--;
    let b = c;
    while (b > 0 && this.attemptT[c] - this.attemptT[b - 1] <= 0.25) b--;
    if (b === c || a >= n - 1) {
      this.stillSince = -1;
      return;
    }
    const recent = meanFeatures(this.attempt.slice(a, n));
    if (!this.startPose) this.startPose = recent;
    else {
      const drift = frameDistance(recent, this.startPose);
      this.startDrift = Math.max(this.startDrift, drift);
    }
    const mine = this.onlyNeeded(recent);
    if (!this.needStart) this.needStart = mine;
    else this.needDrift = Math.max(this.needDrift, frameDistance(mine, this.needStart));
    const d = frameDistance(recent, meanFeatures(this.attempt.slice(b, c)));
    if (d <= Math.max(this.cfg.stillDist, this.cfg.stillJitter * (this.jitter || 0))) {
      if (this.stillSince < 0) this.stillSince = t;
    } else {
      this.stillSince = -1;
      this.movedSince = true;
    }
  }

  /** A copy of `f` without the hands the current step does not use (a resting hand in view). */
  private onlyNeeded(f: Float32Array): Float32Array {
    const need = this.stepNeeds();
    const g = Float32Array.from(f);
    if (!need.includes('Left')) g[OFF_MASK] = 0;
    if (!need.includes('Right')) g[OFF_MASK + 1] = 0;
    return g;
  }

  /**
   * How far the hands this step uses have moved since it began, relative to how far the expert's
   * move goes (0 = not at all). Under a wrong handedness hypothesis the "working" hand is often
   * the one resting in view, and it does not move.
   */
  get stepActivity(): number {
    const ex = this.stepExcursion();
    return ex > 0 ? this.needDrift / ex : 0;
  }

  /** The hands the current step needs. */
  private stepNeeds(): Side[] {
    const i = this.step;
    if (!this.needs[i]) {
      const s = this.pack.steps[i];
      const fr = this.pack.frames.slice(s.start, s.end);
      this.needs[i] = (['Left', 'Right'] as const).filter((sd) => fr.length > 0 && fr.filter((f) => f.hands.some((h) => h.side === sd)).length >= this.cfg.needFrac * fr.length);
    }
    return this.needs[i];
  }

  /** Is tracking good enough to grade this frame? */
  private gradable(f: HandFrame): boolean {
    for (const h of f.hands) if (h.score < this.cfg.gradeMinScore) return false;
    for (const sd of this.stepNeeds()) if (!f.hands.some((h) => h.side === sd)) return false;
    return true;
  }

  stepExcursion(): number {
    const i = this.step;
    if (this.excursion[i] === undefined) {
      const ex = this.expert[i] ?? [];
      let m = 0;
      for (const e of ex) m = Math.max(m, frameDistance(e, ex[0]));
      this.excursion[i] = m;
    }
    return this.excursion[i];
  }

  /** how much slower than the expert this learner works (1 = expert pace or faster) */
  get pace(): number {
    if (!this.paces.length) return 1;
    const v = [...this.paces].sort((a, b) => a - b);
    return Math.max(1, Math.min(this.cfg.paceMax, v[v.length >> 1] / this.cfg.paceRef));
  }

  private dueDiagnosis(t: number, dur0: number): boolean {
    const expertDur = dur0 * this.pace;
    // a generic "match the ghost" tip must not crowd out naming the mistake: it fired just before
    // the long trigger and the step timed out before the 2.5 s gap had passed
    if (t - this.lastMistakeAt < 2.5 || t - this.lastTipAt < this.cfg.afterTipSec) return false;
    if (this.activeTime < Math.max(this.cfg.diagnoseMinSec, this.cfg.diagnoseMinFrac * expertDur)) return false;
    // through a turned camera every pose looks wrong until the turn is learned
    if (this.cfg.view && this.view.fits < this.cfg.viewFits && this.activeTime < this.cfg.viewWaitSec) return false;
    if (!this.movedSince) {
      this.trigger = 1;
      // nothing tried since the step began (or since the last tip): give them time to watch the ghost
      const idleFor = t - Math.max(this.diagnosedAt, this.stepStartT);
      return this.activeTime >= Math.max(this.cfg.idleSec, this.cfg.idleFrac * expertDur) && idleFor >= Math.max(this.cfg.idleSec, this.cfg.idleFrac * expertDur);
    }
    const settled = this.movedSince && this.stillSince >= 0 && t - this.stillSince >= this.cfg.settleSec * this.pace;
    const sinceLast = t - Math.max(this.diagnosedAt, this.stepStartT);
    const long = sinceLast >= Math.max(this.cfg.diagnoseMaxSec, this.cfg.diagnoseMaxFrac * expertDur);
    this.trigger = settled ? 2 : 3;
    return settled || long;
  }

  private diagnoseMistake(t: number): Diagnosis | null {
    const i = this.step;
    if (this.templates[i] === undefined) {
      const pose = (k: number) => (k >= 0 && k < this.expert.length && this.expert[k].length ? this.expert[k] : null);
      this.templates[i] = pose(i) ? buildTemplates(this.expert[i], pose(i - 1), pose(i + 1), this.cfg.mistake) : null;
    }
    const tpl = this.templates[i];
    this.diagnosedAt = t;
    this.movedSince = false;
    if (!tpl) return null;
    // the attempt since the step began (at most the last 12 s)
    let k = 0;
    while (k < this.attempt.length - 1 && t - this.attemptT[k] > 12) k++;
    const m = diagnoseAttempt({
      learner: this.attempt.slice(k),
      templates: tpl,
      expert: this.expert[i],
      label: this.pack.steps[i].label,
      ctx: this.tipCtx,
      cfg: this.cfg.mistake,
      moving: this.trigger === 3,
    });
    if (!m) return null;
    // "start the move" only once they have had time to watch the ghost and begin
    const dur = expertDurOf(this.pack, i) * this.pace;
    if ((m.kind === 'not-started' && this.activeTime < Math.max(this.cfg.idleSec, this.cfg.idleFrac * dur)) || (m.kind === 'incomplete' && this.activeTime < this.cfg.incompleteFrac * dur)) {
      this.diagnosedAt = -Infinity;
      this.movedSince = false;
      return null;
    }
    const tip: Diagnosis = { key: m.key, text: m.text, severity: 2, mistake: m.kind, side: m.side, finger: m.finger, costs: { ...m.costs, '@trigger': this.trigger, '@t': Math.round((t - this.stepStartT) * 10) / 10 } };
    this.lastMistake = tip;
    return tip;
  }

  private ghostAbs(stepFrame: number): number {
    const s = this.pack.steps[Math.min(this.step, this.stepCount - 1)];
    if (s.end <= s.start) return -1;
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
