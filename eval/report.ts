/**
 * Grading accuracy over eval outcomes, and the markdown that goes into EVAL.md.
 */
import type { AttemptOutcome, StepOutcome } from './harness';

export interface Counts {
  n: number;
  correct: number;
}

export interface Metrics {
  attempts: number;
  steps: number;
  right: number;
  wrong: number;
  /** right & passed */
  tp: number;
  /** right & failed (false fail) */
  fn: number;
  /** wrong & failed */
  tn: number;
  /** wrong & passed (false pass) */
  fp: number;
  accuracy: number;
  balanced: number;
  falsePass: number;
  falseFail: number;
  repAccuracy: number;
  /** right steps the coach accepted on the learner's first attempt */
  firstTry: number;
  latencyMedian: number;
  latencyP90: number;
  /** mean score of right / wrong steps */
  meanRight: number;
  meanWrong: number;
  byKind: Record<string, Counts>;
  bySkill: Record<string, Counts>;
  byCondition: Record<string, Counts>;
  aborted: number;
}

const correct = (s: StepOutcome) => s.pass === s.right;

function quantile(xs: number[], q: number): number {
  if (!xs.length) return NaN;
  const v = [...xs].sort((a, b) => a - b);
  return v[Math.min(v.length - 1, Math.max(0, Math.round(q * (v.length - 1))))];
}

function add(map: Record<string, Counts>, key: string, ok: boolean): void {
  const c = (map[key] ??= { n: 0, correct: 0 });
  c.n++;
  if (ok) c.correct++;
}

export function conditionsOf(a: AttemptOutcome): string[] {
  const c = [`profile: ${a.profile}`, a.mirror ? 'left-handed' : 'right-handed', a.calibrated ? 'calibrated' : 'not calibrated', `expert: ${a.expert}`];
  c.push(a.aspect < 1 ? 'portrait camera' : a.aspect > 1.5 ? '16:9 camera' : '4:3 camera');
  c.push(a.fps <= 20 ? '≤ 20 fps' : `${a.fps} fps`);
  return c;
}

export function computeMetrics(res: readonly AttemptOutcome[]): Metrics {
  const m: Metrics = {
    attempts: res.length,
    steps: 0,
    right: 0,
    wrong: 0,
    tp: 0,
    fn: 0,
    tn: 0,
    fp: 0,
    accuracy: 0,
    balanced: 0,
    falsePass: 0,
    falseFail: 0,
    repAccuracy: 0,
    firstTry: 0,
    latencyMedian: NaN,
    latencyP90: NaN,
    meanRight: 0,
    meanWrong: 0,
    byKind: {},
    bySkill: {},
    byCondition: {},
    aborted: res.filter((a) => a.aborted).length,
  };
  const lat: number[] = [];
  let firstTry = 0;
  let sumR = 0;
  let sumW = 0;
  for (const a of res) {
    for (const s of a.steps) {
      m.steps++;
      if (s.right) {
        m.right++;
        sumR += s.score;
        if (s.pass) {
          m.tp++;
          if (s.attempts <= 1) firstTry++;
          if (Number.isFinite(s.latency)) lat.push(s.latency);
        } else m.fn++;
      } else {
        m.wrong++;
        sumW += s.score;
        if (s.pass) m.fp++;
        else m.tn++;
      }
      add(m.byKind, s.kind, correct(s));
      add(m.bySkill, a.skill, correct(s));
      for (const c of conditionsOf(a)) add(m.byCondition, c, correct(s));
    }
  }
  m.accuracy = (m.tp + m.tn) / Math.max(1, m.steps);
  m.falsePass = m.fp / Math.max(1, m.wrong);
  m.falseFail = m.fn / Math.max(1, m.right);
  m.balanced = 1 - (m.falsePass + m.falseFail) / 2;
  m.repAccuracy = res.filter((a) => a.repPass === a.repRight).length / Math.max(1, res.length);
  m.firstTry = firstTry / Math.max(1, m.right);
  m.latencyMedian = quantile(lat, 0.5);
  m.latencyP90 = quantile(lat, 0.9);
  m.meanRight = sumR / Math.max(1, m.right);
  m.meanWrong = sumW / Math.max(1, m.wrong);
  return m;
}

export interface Failure {
  id: string;
  skill: string;
  expert: string;
  step: number;
  kind: string;
  /** 'false pass' (a wrong step accepted) or 'false fail' (a right step rejected) */
  error: 'false pass' | 'false fail';
  completed: boolean;
  score: number;
  attempts: number;
  handed: string;
  mirror: boolean;
  aspect: number;
  fps: number;
}

export function failures(res: readonly AttemptOutcome[]): Failure[] {
  const out: Failure[] = [];
  for (const a of res)
    for (const s of a.steps)
      if (!correct(s))
        out.push({
          id: a.id,
          skill: a.skill,
          expert: a.expert,
          step: s.index + 1,
          kind: s.kind,
          error: s.right ? 'false fail' : 'false pass',
          completed: s.completed,
          score: s.score,
          attempts: s.attempts,
          handed: a.handed ?? 'undecided',
          mirror: a.mirror,
          aspect: Math.round(a.aspect * 100) / 100,
          fps: a.fps,
        });
  return out;
}

/** Errors grouped by (skill, step, behaviour, error type), largest group first. */
export function clusters(fs: readonly Failure[]): { key: string; n: number; ids: string[] }[] {
  const g = new Map<string, string[]>();
  for (const f of fs) {
    const key = `${f.skill} · step ${f.step} · ${f.kind} · ${f.error}`;
    g.set(key, [...(g.get(key) ?? []), f.id]);
  }
  return [...g.entries()].map(([key, ids]) => ({ key, n: ids.length, ids })).sort((a, b) => b.n - a.n || a.key.localeCompare(b.key));
}

// ---------------------------------------------------------------- markdown

const pct = (x: number) => (Number.isFinite(x) ? `${(x * 100).toFixed(1)} %` : '—');
const sec = (x: number) => (Number.isFinite(x) ? `${x.toFixed(2)} s` : '—');

function countsTable(title: string, rows: [string, Record<string, Counts>][]): string {
  const keys = [...new Set(rows.flatMap(([, m]) => Object.keys(m)))].sort();
  const head = `| ${title} | ${rows.map(([n]) => n).join(' | ')} |\n|---|${rows.map(() => '---:').join('|')}|`;
  const body = keys.map((k) => `| ${k} | ${rows.map(([, m]) => (m[k] ? `${pct(m[k].correct / m[k].n)} (${m[k].n})` : '—')).join(' | ')} |`);
  return [head, ...body].join('\n');
}

export function renderResults(splits: { name: string; res: AttemptOutcome[] }[], meta: { label: string; date: string }): string {
  const ms = splits.map((s) => ({ name: s.name, m: computeMetrics(s.res), f: failures(s.res) }));
  const lines: string[] = [];
  lines.push(`Generated by \`npm run eval\` · ${meta.date} · grader: ${meta.label}`);
  lines.push('');
  lines.push('| split | reps | step attempts (right / wrong) | **step accuracy** | balanced | false pass | false fail | rep accuracy | accepted first try | latency median / p90 | mean score right / wrong |');
  lines.push('|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|');
  for (const { name, m } of ms)
    lines.push(
      `| ${name} | ${m.attempts} | ${m.steps} (${m.right} / ${m.wrong}) | **${pct(m.accuracy)}** | ${pct(m.balanced)} | ${pct(m.falsePass)} (${m.fp}) | ${pct(m.falseFail)} (${m.fn}) | ${pct(m.repAccuracy)} | ${pct(m.firstTry)} | ${sec(m.latencyMedian)} / ${sec(m.latencyP90)} | ${m.meanRight.toFixed(1)} / ${m.meanWrong.toFixed(1)} |`,
    );
  lines.push('');
  lines.push('Confusion (steps):');
  lines.push('');
  lines.push('| split | right → pass | right → fail | wrong → fail | wrong → pass |');
  lines.push('|---|---:|---:|---:|---:|');
  for (const { name, m } of ms) lines.push(`| ${name} | ${m.tp} | ${m.fn} | ${m.tn} | ${m.fp} |`);
  lines.push('');
  lines.push('### By behaviour (step accuracy, n)');
  lines.push('');
  lines.push(countsTable('behaviour', ms.map(({ name, m }) => [name, m.byKind])));
  lines.push('');
  lines.push('### By skill');
  lines.push('');
  lines.push(countsTable('skill', ms.map(({ name, m }) => [name, m.bySkill])));
  lines.push('');
  lines.push('### By condition');
  lines.push('');
  lines.push(countsTable('condition', ms.map(({ name, m }) => [name, m.byCondition])));
  lines.push('');
  lines.push('### Largest error clusters');
  lines.push('');
  for (const { name, f } of ms) {
    const cs = clusters(f).slice(0, 8);
    lines.push(`**${name}** (${f.length} errors)${cs.length ? '' : ': none'}`);
    lines.push('');
    for (const c of cs) lines.push(`- ${c.n} × ${c.key} (${c.ids.slice(0, 4).join(', ')}${c.ids.length > 4 ? ', …' : ''})`);
    lines.push('');
  }
  return lines.join('\n');
}

export const RESULTS_START = '<!-- eval:results:start -->';
export const RESULTS_END = '<!-- eval:results:end -->';

export function spliceResults(doc: string, block: string): string {
  const a = doc.indexOf(RESULTS_START);
  const b = doc.indexOf(RESULTS_END);
  if (a < 0 || b < a) return `${doc.trimEnd()}\n\n${RESULTS_START}\n${block}\n${RESULTS_END}\n`;
  return `${doc.slice(0, a + RESULTS_START.length)}\n${block}\n${doc.slice(b)}`;
}
