/** v2 robot data export: LeRobot v2.1 layout (D1). */
import { parquetMetadata, parquetReadObjects, parquetSchema } from 'hyparquet';
import { unzipSync, strFromU8 } from 'fflate';
import { describe, expect, it } from 'vitest';
import { buildDataset, featureStats, mergeStats, resample, STATE_DIM, STATE_NAMES, stateOf, zipDataset } from '../src/core/dataset';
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
    expect(Object.keys(stats[0].stats).sort()).toEqual(Object.keys(info.features).sort());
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
