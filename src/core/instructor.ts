/**
 * Instructor analytics over the rep log: per-learner progress, per-step difficulty, the step
 * learners fail most, and a CSV export. Pure functions (no DOM, no storage).
 */
import type { Rep } from './types';

/** Below this a finished step still counts as failed (the learner got through, but poorly). */
export const FAIL_BELOW = 60;

/** A step fails when it timed out or was skipped, or scored below FAIL_BELOW. */
export function stepFailed(s: Rep['steps'][number]): boolean {
  return !s.completed || s.score < FAIL_BELOW;
}

export interface StepStat {
  index: number;
  label: string;
  attempts: number;
  fails: number;
  failRate: number;
  meanScore: number;
}

export interface LearnerStat {
  id: string;
  name: string;
  reps: number;
  completed: number;
  best: number;
  /** mean total of the last 3 reps */
  recent: number;
  /** mean of the later half of reps minus the earlier half (0 when fewer than 2 reps) */
  trend: number;
  lastAt: string;
  totals: number[];
  /** per step index: mean score (NaN if never attempted) */
  stepMeans: number[];
  /** the step with the lowest mean score */
  weakest: number;
  handed?: 'right' | 'left';
  sample: boolean;
}

export interface Summary {
  reps: number;
  learners: LearnerStat[];
  steps: StepStat[];
  /** index into `steps` of the most-failed step (highest fail rate, then lowest mean); -1 if none */
  mostFailed: number;
  meanTotal: number;
  completionRate: number;
}

function mean(xs: readonly number[]): number {
  return xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : NaN;
}

export function learnerKey(r: Rep): string {
  return r.learnerId ?? 'learner-me';
}

/** Step labels for a skill: from the pack if given, else the most recent rep that has them. */
export function stepLabels(reps: readonly Rep[], packLabels?: readonly string[]): string[] {
  if (packLabels?.length) return [...packLabels];
  const labels: string[] = [];
  for (const r of reps) for (const s of r.steps) if (!labels[s.index]) labels[s.index] = s.label;
  for (let i = 0; i < labels.length; i++) labels[i] ??= `Step ${i + 1}`;
  return labels;
}

/** Summarises reps of ONE skill. */
export function summarize(reps: readonly Rep[], packLabels?: readonly string[]): Summary {
  const labels = stepLabels(reps, packLabels);
  const sorted = [...reps].sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  const steps: StepStat[] = labels.map((label, index) => {
    const at = sorted.flatMap((r) => r.steps.filter((s) => s.index === index));
    const fails = at.filter(stepFailed).length;
    return { index, label, attempts: at.length, fails, failRate: at.length ? fails / at.length : 0, meanScore: mean(at.map((s) => s.score)) };
  });
  let mostFailed = -1;
  for (const s of steps) {
    if (!s.attempts || !s.fails) continue;
    const m = mostFailed >= 0 ? steps[mostFailed] : null;
    if (!m || s.failRate > m.failRate + 1e-9 || (Math.abs(s.failRate - m.failRate) <= 1e-9 && s.meanScore < m.meanScore)) mostFailed = s.index;
  }
  const byLearner = new Map<string, Rep[]>();
  for (const r of sorted) {
    const k = learnerKey(r);
    byLearner.set(k, [...(byLearner.get(k) ?? []), r]);
  }
  const learners: LearnerStat[] = [...byLearner.entries()].map(([id, rs]) => {
    const totals = rs.map((r) => r.total);
    const stepMeans = labels.map((_, i) => mean(rs.flatMap((r) => r.steps.filter((s) => s.index === i).map((s) => s.score))));
    let weakest = -1;
    stepMeans.forEach((m, i) => {
      if (Number.isFinite(m) && (weakest < 0 || m < stepMeans[weakest])) weakest = i;
    });
    const recent = mean(totals.slice(-3));
    const half = Math.floor(totals.length / 2);
    const trend = totals.length >= 2 ? mean(totals.slice(totals.length - half)) - mean(totals.slice(0, half)) : 0;
    const last = rs[rs.length - 1];
    return {
      id,
      name: last.learnerName ?? (id === 'learner-me' ? 'You' : id),
      reps: rs.length,
      completed: rs.filter((r) => r.completed).length,
      best: Math.max(...totals),
      recent,
      trend,
      lastAt: last.createdAt,
      totals,
      stepMeans,
      weakest,
      handed: last.handed,
      sample: rs.every((r) => r.sample),
    };
  });
  learners.sort((a, b) => a.name.localeCompare(b.name));
  return {
    reps: sorted.length,
    learners,
    steps,
    mostFailed,
    meanTotal: mean(sorted.map((r) => r.total)),
    completionRate: sorted.length ? sorted.filter((r) => r.completed).length / sorted.length : 0,
  };
}

// ---------------------------------------------------------------- CSV

/** RFC 4180 field; cells that a spreadsheet would run as a formula are prefixed with '. */
export function csvCell(v: unknown): string {
  if (v === undefined || v === null || (typeof v === 'number' && !Number.isFinite(v))) return '';
  let s = typeof v === 'number' ? String(Math.round(v * 100) / 100) : String(v);
  if (typeof v === 'string' && /^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export const CSV_COLUMNS = [
  'rep_id',
  'created_at',
  'learner_id',
  'learner_name',
  'skill_id',
  'skill_name',
  'source',
  'handed',
  'rep_total',
  'rep_completed',
  'rep_duration_s',
  'step_index',
  'step_label',
  'step_score',
  'step_completed',
  'step_duration_s',
] as const;

/** Long format: one row per rep × step (a rep with no finished steps still gets one row). */
export function repsToCsv(reps: readonly Rep[]): string {
  const rows: string[] = [CSV_COLUMNS.join(',')];
  for (const r of reps) {
    const head = [r.id, r.createdAt, learnerKey(r), r.learnerName ?? '', r.skillId, r.skillName, r.source, r.handed ?? '', r.total, r.completed ? 1 : 0, r.durationSec];
    const steps = r.steps.length ? r.steps : [null];
    for (const s of steps) {
      const tail = s ? [s.index + 1, s.label, s.score, s.completed ? 1 : 0, s.durationSec] : ['', '', '', '', ''];
      rows.push([...head, ...tail].map(csvCell).join(','));
    }
  }
  return rows.join('\r\n') + '\r\n';
}
