/** Which of the subject's hands a landmark set belongs to (MediaPipe handedness label). */
export type Side = 'Left' | 'Right';
export const SIDES: readonly Side[] = ['Left', 'Right'];

/** Number of MediaPipe hand landmarks. */
export const N_LM = 21;

/**
 * One detected hand. `lm` is a flat array of 21 × (x, y, z) in MediaPipe's
 * image-normalised coordinates: x ∈ [0,1] of width, y ∈ [0,1] of height,
 * z ≈ depth relative to the wrist on roughly the same scale as x.
 */
export interface HandObs {
  side: Side;
  score: number;
  lm: number[];
}

/** All hands seen at time `t` (seconds from the start of the sequence). */
export interface HandFrame {
  t: number;
  hands: HandObs[];
}

export interface Step {
  index: number;
  label: string;
  /** Optional author-written tip spoken when the learner struggles on this step. */
  tip?: string;
  /** First frame (inclusive). */
  start: number;
  /** Last frame (exclusive). */
  end: number;
}

export type ExpertView = 'facing' | 'pov';

export interface SkillPack {
  format: 'mimic.skillpack';
  version: 1;
  id: string;
  name: string;
  description: string;
  createdAt: string;
  source: {
    fileName: string;
    durationSec: number;
    width: number;
    height: number;
    /** facing = expert faces the camera (like a webcam); pov = filmed over the shoulder / first person. */
    view: ExpertView;
    synthetic?: boolean;
  };
  /** Sampling rate of `frames`. */
  fps: number;
  frames: HandFrame[];
  steps: Step[];
  /** Scoring calibration; see core/scoring.ts. */
  scoring?: { c50: number };
}

export interface StepResult {
  index: number;
  label: string;
  /** 0..100 */
  score: number;
  durationSec: number;
  completed: boolean;
}

export interface Rep {
  id?: number;
  skillId: string;
  skillName: string;
  createdAt: string;
  durationSec: number;
  /** Duration-weighted mean of step scores, 0..100 */
  total: number;
  completed: boolean;
  steps: StepResult[];
  /** Learner landmarks, downsampled. `s` = step index, `e` = expert frame the learner was aligned to (for replay). */
  frames: RepFrame[];
  source: 'camera' | 'demo' | 'phone' | 'sample';
  learnerId?: string;
  learnerName?: string;
  /** which way round the learner performed: as recorded, or the mirror image */
  handed?: 'right' | 'left';
  /** generated sample data (not a real person) */
  sample?: boolean;
}

export interface RepFrame extends HandFrame {
  /** step index */
  s?: number;
  /** expert frame index (absolute, in the pack the learner was coached against) */
  e?: number;
  /** measured bend angle (degrees) for angle steps */
  a?: number;
}
