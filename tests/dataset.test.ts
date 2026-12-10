/** v2 robot data export: LeRobot v2.1 layout (D1). */
import { parquetMetadata, parquetReadObjects, parquetSchema } from 'hyparquet';
import { unzipSync, strFromU8 } from 'fflate';
import { describe, expect, it } from 'vitest';
import { buildDataset, FEATURES, featureStats, mergeStats, repSucceeded, resample, STATE_DIM, STATE_NAMES, stateOf, STEP_PASS_SCORE, writeEpisodeParquet, zipDataset } from '../src/core/dataset';
import { expertFixture } from '../src/core/fixture';
import { generateSampleData } from '../src/core/sampleData';
import type { Rep, SkillPack } from '../src/core/types';

const knot = expertFixture().pack;
const rod: SkillPack = {
  ...knot,
  id: 'demo-rod-bend',
  name: 'Rod bend',
  description: '',
  frames: [],
  steps: [
    { index: 0, label: 'Straight', start: 0, end: 0, angle: { target: 0, tol: 4, holdSec: 1 } },
    { index: 1, label: '45', start: 0, end: 0, angle: { target: 45, tol: 3, holdSec: 1.5 } },
  ],
};
const sample = generateSampleData(knot, rod, Date.UTC(2026, 11, 9));
const reps = sample.reps.slice(0, 8);
const packs = new Map([
  [knot.id, knot],
  [rod.id, rod],
]);
const ds = buildDataset(reps, { name: 'Mimic test', packs, now: '2026-12-09T00:00:00Z', fps: 15 });
const file = (p: string) => ds.files.find((f) => f.path === p)!;
const text = (p: string) => strFromU8(file(p).data);

describe('D1: dataset layout', () => {
  it('has the LeRobot v2.1 files and a card', () => {
    const paths = ds.files.map((f) => f.path);
    for (const p of ['README.md', 'meta/info.json', 'meta/tasks.jsonl', 'meta/episodes.jsonl', 'meta/episodes_stats.jsonl', 'meta/stats.json', 'meta/steps.json']) expect(paths).toContain(p);
    expect(paths.filter((p) => p.endsWith('.parquet'))).toHaveLength(ds.episodes);
    expect(paths).toContain('data/chunk-000/episode_000000.parquet');
    const card = text('README.md');
    expect(card.startsWith('---\n')).toBe(true);
    expect(card).toContain('LeRobot');
    expect(card).toMatch(/synthetic episode/);
  });

  it('info.json, episodes and tasks agree', () => {
    const info = JSON.parse(text('meta/info.json'));
    expect(info.codebase_version).toBe('v2.1');
    expect(info.total_episodes).toBe(ds.episodes);
    expect(info.features['observation.state'].shape).toEqual([STATE_DIM]);
    expect(info.features['observation.state'].names).toHaveLength(STATE_DIM);
    const eps = text('meta/episodes.jsonl').trim().split('\n').map((l) => JSON.parse(l));
    expect(eps.map((e) => e.episode_index)).toEqual(eps.map((_, i) => i));
    expect(eps.reduce((a, e) => a + e.length, 0)).toBe(info.total_frames);
    const tasks = text('meta/tasks.jsonl').trim().split('\n').map((l) => JSON.parse(l));
    expect(tasks).toHaveLength(info.total_tasks);
    for (const e of eps) expect(tasks.map((t) => t.task)).toContain(e.tasks[0]);
    // pseudonymised by default
    expect(eps.every((e) => /^learner_\d\d$/.test(e.learner))).toBe(true);
    expect(text('meta/episodes.jsonl')).not.toMatch(/Ana R\.|Ben K\./);
    const stats = text('meta/episodes_stats.jsonl').trim().split('\n').map((l) => JSON.parse(l));
    expect(stats).toHaveLength(ds.episodes);
    expect(stats[0].stats['observation.state'].mean).toHaveLength(STATE_DIM);
    // every numeric feature has stats; string features (step.label) do not, as in LeRobot
    const numeric = Object.keys(info.features).filter((k) => info.features[k].dtype !== 'string');
    expect(Object.keys(stats[0].stats).sort()).toEqual(numeric.sort());
    expect(Object.keys(JSON.parse(text('meta/stats.json'))).sort()).toEqual(numeric.sort());
  });
});

describe('D1: parquet read-back', () => {
  it('episode files read back with the right shapes and invariants', async () => {
    const info = JSON.parse(text('meta/info.json'));
    const eps = text('meta/episodes.jsonl').trim().split('\n').map((l) => JSON.parse(l));
    let globalIndex = 0;
    for (let ep = 0; ep < ds.episodes; ep++) {
      const buf = file(`data/chunk-000/episode_${String(ep).padStart(6, '0')}.parquet`).data;
      const ab = buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength) as ArrayBuffer;
      const meta = parquetMetadata(ab);
      expect(parquetSchema(meta).children.map((c) => c.element.name).sort()).toEqual(Object.keys(info.features).sort());
      const rows = await parquetReadObjects({ file: ab });
      expect(rows).toHaveLength(eps[ep].length);
      rows.forEach((r, i) => {
        expect(r['observation.state']).toHaveLength(STATE_DIM);
        expect(r.action).toHaveLength(STATE_DIM);
        expect(Number(r.frame_index)).toBe(i);
        expect(Number(r.episode_index)).toBe(ep);
        expect(Number(r.index)).toBe(globalIndex + i);
        expect(Math.abs(r.timestamp - i / info.fps)).toBeLessThan(1e-4);
        expect(r['next.done']).toBe(i === rows.length - 1);
        if (i < rows.length - 1) expect(r.action).toEqual(rows[i + 1]['observation.state']);
      });
      globalIndex += rows.length;
    }
  });

  it('state layout: left 63, right 63, presence flags', () => {
    const lm = Array.from({ length: 63 }, (_, i) => i / 100);
    const s = stateOf({ t: 0, hands: [{ side: 'Right', score: 1, lm }] });
    expect(s[63]).toBeCloseTo(0);
    expect(s[64]).toBeCloseTo(0.01);
    expect(s[0]).toBe(0);
    expect([s[126], s[127]]).toEqual([0, 1]);
    expect(STATE_NAMES[0]).toBe('left.wrist.x');
    expect(STATE_NAMES[63 + 3 * 8 + 1]).toBe('right.index_tip.y');
  });

  it('angle episodes carry the measured bend', async () => {
    const rodReps = sample.reps.filter((r) => r.skillId === rod.id).slice(0, 1);
    const d = buildDataset(rodReps, { name: 'rod', packs });
    const buf = d.files.find((f) => f.path.endsWith('.parquet'))!.data;
    const rows = await parquetReadObjects({ file: buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength) as ArrayBuffer });
    expect(rows.some((r) => Number.isFinite(r['observation.bend_angle']))).toBe(true);
  });
});

describe('D1: helpers', () => {
  it('resamples to exact ticks with the nearest frame', () => {
    const fr = [0, 0.07, 0.13, 0.21, 0.26].map((t) => ({ t, hands: [], s: Math.round(t * 100) }));
    const out = resample(fr, 10);
    expect(out.map((f) => f.s)).toEqual([0, 13, 21]);
  });

  it('pooled stats equal stats of the concatenation', () => {
    const a = [1, 2, 3, NaN];
    const b = [10, 20];
    const m = mergeStats([featureStats(a), featureStats(b)]);
    const all = featureStats([1, 2, 3, 10, 20]);
    expect(m.mean[0]).toBeCloseTo(all.mean[0]);
    expect(m.std[0]).toBeCloseTo(all.std[0]);
    expect(m.min[0]).toBe(1);
    expect(m.max[0]).toBe(20);
  });

  it('names can be kept when the exporter opts out of pseudonyms; reps without frames are skipped', () => {
    const empty: Rep = { ...reps[0], frames: [] };
    const d = buildDataset([reps[0], empty], { name: 'x', pseudonymize: false });
    expect(d.skipped).toBe(1);
    expect(strFromU8(d.files.find((f) => f.path === 'meta/episodes.jsonl')!.data)).toContain(reps[0].learnerName!);
  });

  it('zips under one root folder', () => {
    const z = unzipSync(zipDataset(ds.files, 'mimic-dataset'));
    expect(Object.keys(z)).toContain('mimic-dataset/meta/info.json');
    expect(Object.keys(z).length).toBe(ds.files.length);
  });
});

const readEpisode = async (d: { files: { path: string; data: Uint8Array }[] }, ep: number) => {
  const buf = d.files.find((f) => f.path === `data/chunk-000/episode_${String(ep).padStart(6, '0')}.parquet`)!.data;
  return parquetReadObjects({ file: buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength) as ArrayBuffer });
};
const jsonl = (d: { files: { path: string; data: Uint8Array }[] }, p: string) =>
  strFromU8(d.files.find((f) => f.path === p)!.data)
    .trim()
    .split('\n')
    .filter(Boolean)
    .map((l) => JSON.parse(l));

describe('D2: step labels and success / fail', () => {
  const all = buildDataset(sample.reps, { name: 'all', packs });
  const eps = jsonl(all, 'meta/episodes.jsonl');
  const sorted = [...sample.reps].sort((a, b) => a.createdAt.localeCompare(b.createdAt));

  it('every sample rep is an episode, and the class has both successes and fails', () => {
    expect(all.episodes).toBe(sample.reps.length);
    expect(all.successes).toBe(eps.filter((e) => e.success).length);
    expect(all.successes).toBeGreaterThan(0);
    expect(all.successes).toBeLessThan(all.episodes);
    expect(strFromU8(all.files.find((f) => f.path === 'README.md')!.data)).toContain(`${all.successes} successes`);
  });

  it('episode success = reached the end and every step passed', () => {
    eps.forEach((e, i) => {
      const r = sorted[i];
      expect(e.success).toBe(repSucceeded(r));
      expect(e.success).toBe(e.rep_completed && e.failed_steps.length === 0);
      for (const s of e.step_scores) expect(s.passed).toBe(s.completed && s.score >= STEP_PASS_SCORE);
      // failed_steps = every scored step that did not pass, plus (for an unfinished rep) the steps it never got to
      const passed = new Set(e.step_scores.filter((s: { passed: boolean }) => s.passed).map((s: { index: number }) => s.index));
      const failedScored = e.step_scores.filter((s: { passed: boolean }) => !s.passed).map((s: { index: number }) => s.index);
      expect(e.failed_steps.filter((i: number) => passed.has(i))).toEqual([]);
      for (const i of failedScored) expect(e.failed_steps).toContain(i);
      if (r.completed) expect(e.failed_steps).toEqual(failedScored);
    });
  });

  it('frames carry the step label, step pass / fail and next.success', async () => {
    const steps = JSON.parse(strFromU8(all.files.find((f) => f.path === 'meta/steps.json')!.data));
    for (let ep = 0; ep < all.episodes; ep += 3) {
      const rows = await readEpisode(all, ep);
      const e = eps[ep];
      const labels: string[] = steps[String(Number(rows[0].task_index))].steps;
      rows.forEach((r, i) => {
        const si = Number(r['step.index']);
        const res = e.step_scores.find((s: { index: number }) => s.index === si);
        if (si < 0) expect(r['step.label']).toBe('');
        else expect(r['step.label']).toBe(res?.label ?? labels[si]);
        expect(r['step.success']).toBe(!!res?.passed);
        expect(r['next.success']).toBe(e.success && i === rows.length - 1);
      });
    }
  });

  it('a stopped-early rep is a fail even if every step it reached passed', () => {
    const done = sample.reps.find((r) => repSucceeded(r))!;
    const cut = { ...done, completed: false, steps: done.steps.slice(0, 1) };
    expect(repSucceeded(cut)).toBe(false);
    const d = buildDataset([cut], { name: 'cut', packs });
    const [e] = jsonl(d, 'meta/episodes.jsonl');
    expect(e.success).toBe(false);
    expect(e.failed_steps).toEqual(Array.from({ length: packs.get(done.skillId)!.steps.length - 1 }, (_, i) => i + 1));
  });

  it('a timed-out or low-scoring step fails the episode', () => {
    const done = sample.reps.find((r) => repSucceeded(r))!;
    const timedOut = { ...done, steps: done.steps.map((s, i) => (i === 1 ? { ...s, completed: false } : s)) };
    const low = { ...done, steps: done.steps.map((s, i) => (i === 0 ? { ...s, score: STEP_PASS_SCORE - 0.1 } : s)) };
    expect(repSucceeded(timedOut)).toBe(false);
    expect(repSucceeded(low)).toBe(false);
    expect(jsonl(buildDataset([low], { name: 'low', packs }), 'meta/episodes.jsonl')[0].failed_steps).toEqual([0]);
  });
});

describe('D2: every rep', () => {
  it('a one-frame rep is a one-frame episode; a rep with no frames is skipped and noted in the card', async () => {
    const one: Rep = { ...reps[0], createdAt: '2026-01-01T00:00:00Z', frames: reps[0].frames.slice(0, 1) };
    const none: Rep = { ...reps[1], frames: [] };
    const d = buildDataset([one, none], { name: 'x', packs });
    expect(d.episodes).toBe(1);
    expect(d.skipped).toBe(1);
    const rows = await readEpisode(d, 0);
    expect(rows).toHaveLength(1);
    expect(rows[0]['next.done']).toBe(true);
    expect(rows[0].action).toEqual(rows[0]['observation.state']);
    expect(strFromU8(d.files.find((f) => f.path === 'README.md')!.data)).toMatch(/1 saved rep had no landmark frames/);
  });

  it('an empty export is still a well-formed (empty) dataset', () => {
    const d = buildDataset([], { name: 'empty' });
    expect(d.episodes).toBe(0);
    expect(JSON.parse(strFromU8(d.files.find((f) => f.path === 'meta/info.json')!.data)).total_frames).toBe(0);
  });

  it('the writer refuses a feature with no data', () => {
    expect(() => writeEpisodeParquet({ timestamp: [0] }, FEATURES)).toThrow(/no data for feature/);
  });
});
