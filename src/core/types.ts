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
  /** landmark jitter of the stream in palm widths (HandTracking.jitter), if measured */
  jitter?: number;
}

/** An object-angle check: the step is done when the measured bend holds within target ± tol. */
export interface AngleCheck {
  /** degrees of bend (0 = straight) */
  target: number;
  /** ± degrees */
  tol: number;
  /** seconds the angle must be held inside the tolerance */
  holdSec: number;
}

export interface Step {
  index: number;
  label: string;
  /** Optional author-written tip spoken when the learner struggles on this step. */
  tip?: string;
  /** First frame (inclusive). Angle steps without expert frames use start = end. */
  start: number;
  /** Last frame (exclusive). */
  end: number;
  /** Angle step (object-aware): graded on a measured bend angle instead of hand poses. */
  angle?: AngleCheck;
  /** Pose steps: match tolerance, the pose distance that scores 50 % (default 0.3; higher = more lenient). */
  c50?: number;
  /** Pose steps: minimum match % for the step to count as done (default 45). */
  pass?: number;
}

export type ExpertView = 'facing' | 'pov';

export interface SkillPack {
  format: 'mimic.skillpack';
  /** 1 = v1 (pose steps only); 2 adds angle steps and per-step tolerances */
  version: 1 | 2;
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
    /** frames where a new camera shot begins (detected during extraction) */
    cuts?: number[];
    /** the tutorial video kept on this device (IndexedDB `media`), shared by duplicates of the pack */
    mediaId?: string;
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
  /** learner camera aspect ratio (width / height), for replay */
  aspect?: number;
}

export interface RepFrame extends HandFrame {
  /** step index */
  s?: number;
  /** expert frame index (absolute, in the pack the learner was coached against) */
  e?: number;
  /** measured bend angle (degrees) for angle steps */
  a?: number;
}
