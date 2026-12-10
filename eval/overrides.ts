/**
 * Parameter overrides for sweeps, from the environment (applied once, on import):
 *   EVAL_WEIGHTS  JSON merged into DEFAULT_WEIGHTS (frame distance)
 *   EVAL_COACH    JSON merged into DEFAULT_COACH (coach engine)
 *   EVAL_HANDED   JSON merged into the HandedCoach options (auto handedness)
 *   EVAL_MISTAKE  JSON merged into DEFAULT_MISTAKE (mistake diagnosis)
 */
import { DEFAULT_COACH } from '../src/core/coachEngine';
import { DEFAULT_WEIGHTS } from '../src/core/features';
import { DEFAULT_MISTAKE } from '../src/core/mistakes';

export const OVERRIDDEN = !!(process.env.EVAL_WEIGHTS || process.env.EVAL_COACH || process.env.EVAL_HANDED || process.env.EVAL_MISTAKE);
export const HANDED_OPTIONS: Record<string, number> = process.env.EVAL_HANDED ? JSON.parse(process.env.EVAL_HANDED) : {};
if (process.env.EVAL_WEIGHTS) Object.assign(DEFAULT_WEIGHTS, JSON.parse(process.env.EVAL_WEIGHTS));
if (process.env.EVAL_COACH) Object.assign(DEFAULT_COACH, JSON.parse(process.env.EVAL_COACH));
if (process.env.EVAL_MISTAKE) Object.assign(DEFAULT_MISTAKE, JSON.parse(process.env.EVAL_MISTAKE));
