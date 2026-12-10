/**
 * Parameter overrides for sweeps, from the environment (applied once, on import):
 *   EVAL_WEIGHTS  JSON merged into DEFAULT_WEIGHTS (frame distance)
 *   EVAL_COACH    JSON merged into DEFAULT_COACH (coach engine)
 *   EVAL_HANDED   JSON merged into the HandedCoach options (auto handedness)
 *   EVAL_MISTAKE  JSON merged into DEFAULT_MISTAKE (mistake diagnosis)
 *   EVAL_VIEWCFG  JSON merged into DEFAULT_VIEW (camera-angle estimator)
 *   EVAL_VIEW     JSON {roll, tilt} in degrees: every learner camera turned by this much (stress test)
 *   EVAL_HUMAN    JSON {speedX}: every simulated learner's pace multiplied (2 = twice as slow)
 *   EVAL_TRACK    JSON merged into DEFAULT_TRACK (landmark tracking: 1€ filter, gates)
 *   EVAL_CAM      JSON stress for every learner camera: {fps, frameDrop, frameJitter} replace the
 *                 drawn values, {noiseX, dropoutX, wobbleX} multiply them
 */
import { DEFAULT_COACH } from '../src/core/coachEngine';
import { DEFAULT_WEIGHTS } from '../src/core/features';
import { DEFAULT_MISTAKE } from '../src/core/mistakes';
import { DEFAULT_TRACK } from '../src/core/tracking';
import { DEFAULT_VIEW } from '../src/core/view';

export const OVERRIDDEN = !!(process.env.EVAL_WEIGHTS || process.env.EVAL_COACH || process.env.EVAL_HANDED || process.env.EVAL_MISTAKE || process.env.EVAL_VIEW || process.env.EVAL_VIEWCFG || process.env.EVAL_CAM || process.env.EVAL_TRACK || process.env.EVAL_HUMAN);
export const HUMAN_STRESS = process.env.EVAL_HUMAN ? (JSON.parse(process.env.EVAL_HUMAN) as { speedX?: number }) : null;
if (process.env.EVAL_TRACK) Object.assign(DEFAULT_TRACK, JSON.parse(process.env.EVAL_TRACK));
/** camera stress override (see EVAL_CAM), or null */
export const CAM_STRESS = process.env.EVAL_CAM ? (JSON.parse(process.env.EVAL_CAM) as { fps?: number; frameDrop?: number; frameJitter?: number; noiseX?: number; dropoutX?: number; wobbleX?: number }) : null;
if (process.env.EVAL_VIEWCFG) Object.assign(DEFAULT_VIEW, JSON.parse(process.env.EVAL_VIEWCFG));
const view = process.env.EVAL_VIEW ? (JSON.parse(process.env.EVAL_VIEW) as { roll?: number; tilt?: number; yaw?: number }) : null;
/** camera view override (radians), or null */
export const VIEW = view ? { roll: ((view.roll ?? 0) * Math.PI) / 180, tilt: ((view.tilt ?? 0) * Math.PI) / 180, yaw: ((view.yaw ?? 0) * Math.PI) / 180 } : null;
export const HANDED_OPTIONS: Record<string, number> = process.env.EVAL_HANDED ? JSON.parse(process.env.EVAL_HANDED) : {};
if (process.env.EVAL_WEIGHTS) Object.assign(DEFAULT_WEIGHTS, JSON.parse(process.env.EVAL_WEIGHTS));
if (process.env.EVAL_COACH) Object.assign(DEFAULT_COACH, JSON.parse(process.env.EVAL_COACH));
if (process.env.EVAL_MISTAKE) Object.assign(DEFAULT_MISTAKE, JSON.parse(process.env.EVAL_MISTAKE));
