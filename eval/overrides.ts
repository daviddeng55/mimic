/**
 * Parameter overrides for sweeps, from the environment (applied once, on import):
 *   EVAL_WEIGHTS  JSON merged into DEFAULT_WEIGHTS (frame distance)
 *   EVAL_COACH    JSON merged into DEFAULT_COACH (coach engine)
 */
import { DEFAULT_COACH } from '../src/core/coachEngine';
import { DEFAULT_WEIGHTS } from '../src/core/features';

export const OVERRIDDEN = !!(process.env.EVAL_WEIGHTS || process.env.EVAL_COACH);
if (process.env.EVAL_WEIGHTS) Object.assign(DEFAULT_WEIGHTS, JSON.parse(process.env.EVAL_WEIGHTS));
if (process.env.EVAL_COACH) Object.assign(DEFAULT_COACH, JSON.parse(process.env.EVAL_COACH));
