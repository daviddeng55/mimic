/**
 * Camera + hand calibration (about 3 s).
 *
 * The learner holds both hands up, open, palms to the camera. From those frames we measure:
 *  - hand size in the image (framing: too far / too close / off-centre)
 *  - bone proportions per hand (used to retarget the expert, see retarget.ts)
 *  - landmark jitter at rest in palm units (tracking noise floor; light and camera quality)
 *  - whether MediaPipe's Left/Right labels are mirrored for this camera
 *  - detection rate and (if the page passes it) scene brightness
 */
import { palmSize, toIsotropic } from './features';
import { type Anatomy, boneRatios, medianRatios, type BoneRatios } from './retarget';
import type { HandFrame, Side } from './types';

export interface Calibration {
  at: string;
  /** mean palm size in image heights */
  handSize: number;
  bones: Anatomy;
  /** median landmark std-dev at rest, palm units */
  jitter: number;
  /** MediaPipe's labels are mirrored for this camera */
  swapped: boolean;
  detectRate: number;
  brightness: number | null;
  aspect: number;
}

export type CalIssue = 'no-hands' | 'one-hand' | 'moving' | 'too-far' | 'too-close' | 'off-centre' | 'dark' | 'closed';

export const CAL_MESSAGES: Record<CalIssue, string> = {
  'no-hands': 'Hold both hands up in front of the camera.',
  'one-hand': 'Both hands, please. One is out of view.',
  moving: 'Hold still for a moment.',
  'too-far': 'Come closer: your hands are small in the frame.',
  'too-close': 'Move back a little: your hands fill the frame.',
  'off-centre': 'Move your hands towards the middle of the picture.',
  dark: 'It is too dark. Face a window or turn on a light.',
  closed: 'Open your hands and spread your fingers.',
};

export interface CalStatus {
  /** 0..1 of the still, two-handed window collected */
  progress: number;
  issues: CalIssue[];
  done: boolean;
}

export interface CalOptions {
  /** seconds of good frames needed */
  needSec: number;
  /** wrist motion (palm units / s) above which the learner is "moving" */
  maxSpeed: number;
  minHandSize: number;
  maxHandSize: number;
  minBrightness: number;
}

export const DEFAULT_CAL: CalOptions = { needSec: 2.5, maxSpeed: 1, minHandSize: 0.05, maxHandSize: 0.32, minBrightness: 55 };

interface Sample {
  t: number;
  hands: Partial<Record<Side, number[]>>;
}

const iso = new Float64Array(63);

/** Mean flexion proxy: fingertip-to-wrist distance relative to the bone chain length (1 = straight). */
function openness(lm: ArrayLike<number>, aspect: number): number {
  toIsotropic(lm, aspect, 'facing', iso);
  let sum = 0;
  for (const tip of [8, 12, 16, 20]) {
    const base = tip - 3;
    const chain =
      Math.hypot(iso[(base + 1) * 3] - iso[base * 3], iso[(base + 1) * 3 + 1] - iso[base * 3 + 1]) +
      Math.hypot(iso[(base + 2) * 3] - iso[(base + 1) * 3], iso[(base + 2) * 3 + 1] - iso[(base + 1) * 3 + 1]) +
      Math.hypot(iso[tip * 3] - iso[(base + 2) * 3], iso[tip * 3 + 1] - iso[(base + 2) * 3 + 1]);
    const direct = Math.hypot(iso[tip * 3] - iso[base * 3], iso[tip * 3 + 1] - iso[base * 3 + 1]);
    sum += chain > 1e-9 ? direct / chain : 0;
  }
  return sum / 4;
}

export class Calibrator {
  readonly opts: CalOptions;
  private frames = 0;
  private framesWithBoth = 0;
  private good: Sample[] = [];
  /** recent wrist positions; speed is measured over ~0.2 s so landmark jitter does not read as motion */
  private hist: { t: number; wrists: Partial<Record<Side, [number, number, number]>> }[] = [];
  private brightness: number[] = [];
  private agree = 0;
  private disagree = 0;
  private issues: CalIssue[] = ['no-hands'];
  private badRun = 0;
  private aspect = 4 / 3;

  constructor(opts: Partial<CalOptions> = {}) {
    this.opts = { ...DEFAULT_CAL, ...opts };
  }

  status(): CalStatus {
    const need = this.opts.needSec;
    const span = this.good.length > 1 ? this.good[this.good.length - 1].t - this.good[0].t : 0;
    const progress = Math.min(1, span / need);
    return { progress, issues: progress >= 1 ? [] : this.issues, done: progress >= 1 };
  }

  /** Feed one tracked frame. `brightness` is the mean luma 0..255 of the camera image, if known. */
  push(frame: HandFrame, aspect: number, brightness?: number): CalStatus {
    this.aspect = aspect;
    this.frames++;
    if (brightness !== undefined) this.brightness.push(brightness);
    const issues: CalIssue[] = [];
    const L = frame.hands.find((h) => h.side === 'Left');
    const R = frame.hands.find((h) => h.side === 'Right');
    if (brightness !== undefined && brightness < this.opts.minBrightness) issues.push('dark');
    if (!L && !R) issues.push('no-hands');
    else if (!L || !R) issues.push('one-hand');
    const wrists: Partial<Record<Side, [number, number, number]>> = {};
    for (const hd of frame.hands) {
      toIsotropic(hd.lm, aspect, 'facing', iso);
      // palm centre (mean of 5 landmarks) is steadier than the wrist alone
      let x = 0;
      let y = 0;
      for (const j of [0, 5, 9, 13, 17]) {
        x += iso[j * 3] / 5;
        y += iso[j * 3 + 1] / 5;
      }
      wrists[hd.side] = [x, y, palmSize(iso)];
    }
    if (L && R) {
      this.framesWithBoth++;
      const dx = R.lm[0] - L.lm[0];
      if (Math.abs(dx) > 0.05) {
        if (dx < 0) this.agree++;
        else this.disagree++;
      }
      const size = (wrists.Left![2] + wrists.Right![2]) / 2;
      if (size < this.opts.minHandSize) issues.push('too-far');
      if (size > this.opts.maxHandSize) issues.push('too-close');
      const cx = (L.lm[0] + R.lm[0]) / 2;
      const cy = (L.lm[1] + R.lm[1]) / 2;
      if (cx < 0.15 || cx > 0.85 || cy < 0.12 || cy > 0.88) issues.push('off-centre');
      if (openness(L.lm, aspect) < 0.8 || openness(R.lm, aspect) < 0.8) issues.push('closed');
    }
    while (this.hist.length > 1 && frame.t - this.hist[1].t >= 0.2) this.hist.shift();
    const ref = this.hist[0];
    if (ref && L && R && frame.t - ref.t >= 0.1) {
      const dt = frame.t - ref.t;
      let speed = 0;
      for (const s of ['Left', 'Right'] as const) {
        const a = wrists[s];
        const b = ref.wrists[s];
        if (a && b) speed = Math.max(speed, Math.hypot(a[0] - b[0], a[1] - b[1]) / a[2] / dt);
      }
      if (speed > this.opts.maxSpeed) issues.push('moving');
    }
    this.hist.push({ t: frame.t, wrists });
    if (issues.length) {
      // a few bad frames in a row break the still window; a lone glitch (noise) does not
      if (++this.badRun >= 3) {
        this.issues = issues;
        if (issues.some((i) => i !== 'dark')) this.good = [];
      }
    } else {
      this.badRun = 0;
      this.issues = [];
      this.good.push({ t: frame.t, hands: { Left: L!.lm.slice(), Right: R!.lm.slice() } });
    }
    return this.status();
  }

  /** The measurements (null until `status().done`). */
  result(): Calibration | null {
    if (!this.status().done) return null;
    const a = this.aspect;
    const bones: Anatomy = {};
    let jitterSum = 0;
    let jitterN = 0;
    let sizeSum = 0;
    for (const s of ['Left', 'Right'] as const) {
      const lms = this.good.map((g) => g.hands[s]!).filter(Boolean);
      const ratios: BoneRatios[] = lms.map((lm) => boneRatios(lm, a));
      const med = medianRatios(ratios);
      if (med) bones[s] = med.map((v) => Math.round(v * 1e4) / 1e4);
      // jitter: per-landmark std-dev around the window mean, in palm units
      const n = lms.length;
      const mean = new Float64Array(63);
      for (const lm of lms) for (let k = 0; k < 63; k++) mean[k] += lm[k] / n;
      toIsotropic(mean, a, 'facing', iso);
      const ps = palmSize(iso);
      sizeSum += ps;
      const stds: number[] = [];
      for (let j = 0; j < 21; j++) {
        let v = 0;
        for (const lm of lms) v += ((lm[j * 3] - mean[j * 3]) * a) ** 2 + (lm[j * 3 + 1] - mean[j * 3 + 1]) ** 2;
        stds.push(Math.sqrt(v / n) / ps);
      }
      stds.sort((x, y) => x - y);
      jitterSum += stds[stds.length >> 1];
      jitterN++;
    }
    const b = this.brightness;
    return {
      at: new Date().toISOString(),
      handSize: Math.round((sizeSum / 2) * 1e4) / 1e4,
      bones,
      jitter: Math.round((jitterSum / Math.max(1, jitterN)) * 1e4) / 1e4,
      swapped: this.disagree > this.agree,
      detectRate: Math.round((this.framesWithBoth / Math.max(1, this.frames)) * 100) / 100,
      brightness: b.length ? Math.round(b.reduce((x, y) => x + y, 0) / b.length) : null,
      aspect: a,
    };
  }
}

/** Plain-language verdict on a calibration for the UI. */
export function calibrationNotes(c: Calibration): { ok: boolean; notes: string[] } {
  const notes: string[] = [];
  if (c.jitter > 0.05) notes.push('Tracking is jittery (poor light or a low-quality camera); scores will run a little low.');
  if (c.brightness !== null && c.brightness < 70) notes.push('The picture is dim. More light makes tracking steadier.');
  if (c.swapped) notes.push('This camera reports left and right mirrored; spoken tips are corrected for it.');
  if (c.detectRate < 0.8) notes.push('Hands were missed in some frames; keep both in view while you work.');
  return { ok: c.jitter <= 0.08, notes };
}
