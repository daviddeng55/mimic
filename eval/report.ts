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

// ---------------------------------------------------------------- diagnosis (what was wrong)

/** The mistake the coach should name for each simulated behaviour (core/mistakes.ts kinds). */
export const EXPECTED: Record<string, string> = {
  static: 'not-started',
  half: 'incomplete',
  'wrong-direction': 'wrong-way',
  skip: 'ahead',
  'repeat-prev': 'previous',
  'mirror-roles': 'swapped-roles',
  'open-hand': 'hand-open',
  'flip-palm': 'palm-flipped',
  'freeze-hand': 'hand-still',
  'wrong-finger': 'wrong-fingers',
  wave: 'off-track',
};

/** A named mistake (refine = a posture detail, not a mistake). */
const named = (d: string | null): d is string => !!d && d !== 'refine';

export interface PR {
  tp: number;
  fp: number;
  fn: number;
  precision: number;
  recall: number;
}

export interface DiagMetrics {
  /** wrong steps, and those where the first mistake named was the right one */
  wrong: number;
  correct: number;
  /** micro recall over wrong steps */
  recall: number;
  /** micro precision: of all mistakes named first in a step, the share that were right */
  precision: number;
  /** right steps where the coach named a mistake */
  falseAlarms: number;
  falseAlarmRate: number;
  /** every step handled right end to end: right → passed and no mistake named; wrong → failed and the right mistake named */
  coachAccuracy: number;
  perKind: Record<string, PR>;
  /** behaviour → first diagnosis → count */
  confusion: Record<string, Record<string, number>>;
  /** right steps during which any tip was spoken (named or generic): the coach nagging */
  nagged: number;
  naggedRate: number;
  /** seconds from the start of a wrong step to the first mistake named (correctly), median and p90 */
  tipMedian: number;
  tipP90: number;
}

export function diagMetrics(res: readonly AttemptOutcome[]): DiagMetrics {
  const per: Record<string, PR> = {};
  const get = (k: string) => (per[k] ??= { tp: 0, fp: 0, fn: 0, precision: NaN, recall: NaN });
  const confusion: Record<string, Record<string, number>> = {};
  let wrong = 0;
  let ok = 0;
  let namedN = 0;
  let fa = 0;
  let right = 0;
  let coach = 0;
  let steps = 0;
  const times: number[] = [];
  let nagged = 0;
  for (const a of res)
    for (const s of a.steps) {
      steps++;
      const d = s.diag;
      const row = (confusion[s.kind] ??= {});
      row[d ?? '—'] = (row[d ?? '—'] ?? 0) + 1;
      if (named(d)) namedN++;
      if (s.right) {
        right++;
        if (s.tips > 0) nagged++;
        if (named(d)) {
          fa++;
          get(d).fp++;
        } else if (s.pass) coach++;
        continue;
      }
      wrong++;
      const exp = EXPECTED[s.kind];
      if (d === exp) {
        ok++;
        get(exp).tp++;
        if (s.diagCosts?.['@t'] !== undefined) times.push(s.diagCosts['@t']);
        if (!s.pass) coach++;
      } else {
        get(exp).fn++;
        if (named(d)) get(d).fp++;
      }
    }
  for (const k of Object.keys(per)) {
    const c = per[k];
    c.precision = c.tp + c.fp ? c.tp / (c.tp + c.fp) : NaN;
    c.recall = c.tp + c.fn ? c.tp / (c.tp + c.fn) : NaN;
  }
  return {
    wrong,
    correct: ok,
    recall: ok / Math.max(1, wrong),
    precision: ok / Math.max(1, namedN),
    falseAlarms: fa,
    falseAlarmRate: fa / Math.max(1, right),
    coachAccuracy: coach / Math.max(1, steps),
    perKind: per,
    confusion,
    nagged,
    naggedRate: nagged / Math.max(1, right),
    tipMedian: quantile(times, 0.5),
    tipP90: quantile(times, 0.9),
  };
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
  const ds = splits.map((s) => ({ name: s.name, d: diagMetrics(s.res) }));
  lines.push('### Diagnosis: did the coach name the right mistake?');
  lines.push('');
  lines.push('The first mistake the coach names during a step (spoken, with an arrow on the ghost), against the behaviour the learner was given. A right step should get no mistake named (a posture tip, *refine*, is not a mistake). **Coach accuracy** counts a step as handled when it was graded right *and* (wrong steps) the right mistake was named first or (right steps) no mistake was named.');
  lines.push('');
  lines.push('| split | wrong steps | **mistake named right (recall)** | precision | false alarms on right steps | **coach accuracy** | time to tip (median / p90) | right steps that heard any tip |');
  lines.push('|---|---:|---:|---:|---:|---:|---:|---:|');
  for (const { name, d } of ds) lines.push(`| ${name} | ${d.wrong} | **${pct(d.recall)}** (${d.correct}) | ${pct(d.precision)} | ${pct(d.falseAlarmRate)} (${d.falseAlarms}) | **${pct(ds.find((x) => x.name === name)!.d.coachAccuracy)}** | ${d.tipMedian.toFixed(1)} s / ${d.tipP90.toFixed(1)} s | ${pct(d.naggedRate)} (${d.nagged}) |`);
  lines.push('');
  lines.push('*Time to tip*: seconds from the start of a wrong step to the coach naming the mistake (steps where it was named right). *Right steps that heard any tip*: steps done right during which the coach said anything at all, a named mistake or a generic "match the ghost" tip (it should stay quiet).');
  lines.push('');
  lines.push(`| mistake (behaviour) | ${ds.map(({ name }) => `${name} precision | ${name} recall`).join(' | ')} |`);
  lines.push(`|---|${ds.map(() => '---:|---:').join('|')}|`);
  for (const [beh, kind] of Object.entries(EXPECTED)) {
    if (!ds.some(({ d }) => d.perKind[kind])) continue;
    const cells = ds.map(({ d }) => {
      const c = d.perKind[kind];
      if (!c) return '— | —';
      return `${pct(c.precision)} (${c.tp}/${c.tp + c.fp}) | ${pct(c.recall)} (${c.tp}/${c.tp + c.fn})`;
    });
    lines.push(`| ${kind} (${beh}) | ${cells.join(' | ')} |`);
  }
  lines.push('');
  for (const { name, d } of ds) {
    const cols = [...new Set(Object.values(d.confusion).flatMap((r) => Object.keys(r)))].sort();
    lines.push(`Confusion, **${name}** (rows: behaviour; columns: first mistake named; — = none):`);
    lines.push('');
    lines.push(`| behaviour | ${cols.join(' | ')} |`);
    lines.push(`|---|${cols.map(() => '---:').join('|')}|`);
    for (const k of Object.keys(d.confusion).sort()) lines.push(`| ${k} | ${cols.map((c) => d.confusion[k][c] ?? '').join(' | ')} |`);
    lines.push('');
  }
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
