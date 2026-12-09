/** v2 instructor view: analytics, CSV, sample class (I1). */
import { describe, expect, it } from 'vitest';
import { expertFixture } from '../src/core/fixture';
import { csvCell, CSV_COLUMNS, repsToCsv, stepFailed, summarize } from '../src/core/instructor';
import { generateSampleData, simulateRep } from '../src/core/sampleData';
import type { Rep, SkillPack } from '../src/core/types';

function rep(learner: string, at: number, scores: [number, boolean][], extra: Partial<Rep> = {}): Rep {
  const steps = scores.map(([score, completed], index) => ({ index, label: `S${index + 1}`, score, completed, durationSec: 2 }));
  return {
    skillId: 'k',
    skillName: 'Knot',
    learnerId: learner,
    learnerName: learner.toUpperCase(),
    createdAt: new Date(Date.UTC(2026, 0, at)).toISOString(),
    durationSec: 10,
    total: steps.reduce((a, s) => a + s.score, 0) / steps.length,
    completed: true,
    steps,
    frames: [],
    source: 'camera',
    ...extra,
  };
}

describe('I1: instructor summary', () => {
  const reps = [
    rep('a', 1, [[90, true], [40, false], [80, true]]),
    rep('a', 2, [[92, true], [55, true], [85, true]]),
    rep('a', 3, [[95, true], [75, true], [90, true]]),
    rep('b', 1, [[50, true], [30, false], [70, true]]),
    rep('b', 4, [[60, true], [62, true], [72, true]]),
  ];
  const s = summarize(reps);

  it('counts fails per step and finds the most-failed one', () => {
    expect(s.steps.map((x) => x.fails)).toEqual([1, 3, 0]);
    expect(s.mostFailed).toBe(1);
    expect(s.steps[1].failRate).toBeCloseTo(0.6);
    expect(stepFailed({ index: 0, label: '', score: 59, completed: true, durationSec: 1 })).toBe(true);
  });

  it('ties on fail rate go to the lower mean score', () => {
    const t = summarize([rep('a', 1, [[50, false], [20, false]])]);
    expect(t.mostFailed).toBe(1);
  });

  it('no failures → no most-failed step', () => {
    expect(summarize([rep('a', 1, [[90, true], [80, true]])]).mostFailed).toBe(-1);
  });

  it('per-learner progress: best, recent, trend, weakest step', () => {
    const a = s.learners.find((l) => l.id === 'a')!;
    expect(a.reps).toBe(3);
    expect(a.name).toBe('A');
    expect(a.best).toBeCloseTo(86.67, 1);
    expect(a.trend).toBeGreaterThan(10);
    expect(a.weakest).toBe(1);
    const b = s.learners.find((l) => l.id === 'b')!;
    expect(b.totals).toHaveLength(2);
    expect(b.trend).toBeGreaterThan(0);
  });
});

describe('I1: CSV export', () => {
  it('one row per rep × step with a header, RFC 4180 quoting', () => {
    const r = rep('a', 1, [[90, true], [40, false]], { id: 7, learnerName: 'Ann, "the knot" Lee', skillName: 'Knot\nv2' });
    const csv = repsToCsv([r]);
    const lines = csv.trim().split('\r\n');
    expect(lines[0]).toBe(CSV_COLUMNS.join(','));
    expect(lines).toHaveLength(3); // header + 2 rows; the embedded \n stays inside its quoted cell
    expect(csv).toContain('"Ann, ""the knot"" Lee"');
    expect(csv).toContain('"Knot\nv2"');
    expect(lines[lines.length - 1].endsWith(',2,S2,40,0,2')).toBe(true);
  });

  it('neutralises spreadsheet formulas in text cells', () => {
    expect(csvCell('=HYPERLINK("x")')).toBe(`"'=HYPERLINK(""x"")"`);
    expect(csvCell('+1')).toBe("'+1");
    expect(csvCell(-5)).toBe('-5');
    expect(csvCell(NaN)).toBe('');
  });

  it('a rep with no finished steps still gets a row', () => {
    const csv = repsToCsv([rep('a', 1, [])]);
    expect(csv.trim().split('\r\n')).toHaveLength(2);
  });
});

describe('I1: sample class runs through the real coach', () => {
  const knot = expertFixture().pack;
  const rod: SkillPack = {
    ...knot,
    id: 'rod',
    frames: [],
    steps: [
      { index: 0, label: 'Straight', start: 0, end: 0, angle: { target: 0, tol: 4, holdSec: 1 } },
      { index: 1, label: '45', start: 0, end: 0, angle: { target: 45, tol: 3, holdSec: 1.5 } },
      { index: 2, label: '90', start: 0, end: 0, angle: { target: 90, tol: 3, holdSec: 1.5 } },
    ],
  };
  const d = generateSampleData(knot, rod, Date.UTC(2026, 11, 9));

  it('is deterministic, flagged sample, and records replayable frames', () => {
    expect(d.reps.length).toBe(27);
    expect(d.reps.every((r) => r.sample && r.source === 'sample')).toBe(true);
    const again = generateSampleData(knot, rod, Date.UTC(2026, 11, 9));
    expect(again.reps.map((r) => r.total)).toEqual(d.reps.map((r) => r.total));
    const r = d.reps.find((x) => x.skillId === knot.id)!;
    expect(r.frames.length).toBeGreaterThan(100);
    expect(r.frames.every((f) => f.s !== undefined && f.e !== undefined && f.e >= 0 && f.e < knot.frames.length)).toBe(true);
    // replay alignment: each recorded expert frame lies inside the step the learner was on
    for (const rr of d.reps.filter((x) => x.skillId === knot.id))
      for (const f of rr.frames) {
        const st = knot.steps[f.s!];
        expect(f.e! >= st.start && f.e! < st.end).toBe(true);
      }
    const rodRep = d.reps.find((x) => x.skillId === 'rod')!;
    expect(rodRep.frames.some((f) => f.a !== undefined)).toBe(true);
  });

  it('tells a story an instructor can act on', () => {
    const s = summarize(d.reps.filter((r) => r.skillId === knot.id));
    const ben = s.learners.find((l) => l.name.startsWith('Ben'))!;
    // Ben ties a granny knot: the second crossing / tuck is his weak spot
    expect([2, 3]).toContain(ben.weakest);
    expect([2, 3]).toContain(s.mostFailed);
    const ana = s.learners.find((l) => l.name.startsWith('Ana'))!;
    expect(ana.trend).toBeGreaterThan(5);
    const chloe = d.reps.filter((r) => r.learnerName?.startsWith('Chlo'));
    expect(chloe.every((r) => r.handed === 'left')).toBe(true);
  });

  it('a performance that never matches times out instead of passing', () => {
    const r = simulateRep(knot, [], { aspect: 4 / 3, learnerId: 'x', learnerName: 'x', createdAt: '', padSec: 5 });
    expect(r.steps).toHaveLength(0);
    expect(r.completed).toBe(false);
  });
});
