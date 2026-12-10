/** Dataset validator (V1): clean exports pass; every kind of corruption is caught with its code. */
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { parquetReadObjects } from 'hyparquet';
import { strFromU8, strToU8 } from 'fflate';
import { afterAll, describe, expect, it } from 'vitest';
import { buildDataset, FEATURES, LANDMARK_NAMES, writeEpisodeParquet, zipDataset, type Feature } from '../src/core/dataset';
import { filesFromZip, formatDataPath, HAND_LANDMARKS, validateDataset, type ValidationReport } from '../src/core/datasetValidate';
import { expertFixture } from '../src/core/fixture';
import { generateSampleData } from '../src/core/sampleData';
import type { SkillPack } from '../src/core/types';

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
const packs = new Map([
  [knot.id, knot],
  [rod.id, rod],
]);
const sample = generateSampleData(knot, rod, Date.UTC(2026, 11, 9));
const full = buildDataset(sample.reps, { name: 'full', packs, now: '2026-12-09T00:00:00Z' });
// a small dataset for the corruption tests: both skills, successes and fails
const small = buildDataset([...sample.reps.filter((r) => r.skillId === knot.id).slice(0, 5), ...sample.reps.filter((r) => r.skillId === rod.id).slice(0, 2)], {
  name: 'small',
  packs,
  now: '2026-12-09T00:00:00Z',
});

type Files = Map<string, Uint8Array>;
const clone = (d = small): Files => new Map(d.files.map((f) => [f.path, f.data.slice()]));
const EP0 = 'data/chunk-000/episode_000000.parquet';
const EP1 = 'data/chunk-000/episode_000001.parquet';
const codes = (r: ValidationReport) => r.errors.map((e) => e.code);
const warnCodes = (r: ValidationReport) => r.warnings.map((e) => e.code);

const getJson = (f: Files, p: string) => JSON.parse(strFromU8(f.get(p)!));
const setJson = (f: Files, p: string, v: unknown) => f.set(p, strToU8(JSON.stringify(v)));
const getJsonl = (f: Files, p: string) =>
  strFromU8(f.get(p)!)
    .trim()
    .split('\n')
    .map((l) => JSON.parse(l));
const setJsonl = (f: Files, p: string, v: unknown[]) => f.set(p, strToU8(v.map((x) => JSON.stringify(x)).join('\n') + '\n'));
const editJsonl = (f: Files, p: string, i: number, edit: (x: Record<string, unknown>) => void) => {
  const all = getJsonl(f, p);
  edit(all[i]);
  setJsonl(f, p, all);
};

type Row = Record<string, unknown>;
async function readRows(f: Files, p: string): Promise<Row[]> {
  const b = f.get(p)!;
  return (await parquetReadObjects({ file: b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer })) as Row[];
}
/** Decodes an episode, lets the test corrupt the rows, writes it back (with `features` as the schema). */
async function rewrite(f: Files, p: string, edit: (rows: Row[]) => void, features: Record<string, Feature> = { ...FEATURES }): Promise<void> {
  const rows = await readRows(f, p);
  edit(rows);
  f.set(p, writeEpisodeParquet(Object.fromEntries(Object.keys(features).map((k) => [k, rows.map((r) => r[k])])), features));
}

describe('V1: clean exports pass', () => {
  it('the full sample class validates with no errors or warnings', async () => {
    const r = await validateDataset(clone(full));
    expect(r.errors).toEqual([]);
    expect(r.warnings).toEqual([]);
    expect(r.ok).toBe(true);
    expect(r).toMatchObject({ profile: 'mimic.hands/1', codebaseVersion: 'v2.1', episodes: full.episodes, frames: full.frames, tasks: 2, successes: full.successes });
  });

  it('an empty export is valid', async () => {
    const r = await validateDataset(new Map(buildDataset([], { name: 'e' }).files.map((f) => [f.path, f.data])));
    expect(r.errors).toEqual([]);
    expect(r.episodes).toBe(0);
  });

  it('reads the zip the app downloads (root folder stripped)', async () => {
    const files = filesFromZip(zipDataset(small.files, 'mimic-dataset'));
    expect(files.has('meta/info.json')).toBe(true);
    expect((await validateDataset(files)).ok).toBe(true);
  });

  it('a plain LeRobot dataset (no Mimic block) gets the generic checks only', async () => {
    const f = clone();
    const info = getJson(f, 'meta/info.json');
    delete info.mimic;
    info.robot_type = 'some_arm';
    setJson(f, 'meta/info.json', info);
    const r = await validateDataset(f);
    expect(r.profile).toBeNull();
    expect(r.successes).toBeNull();
    expect(r.errors).toEqual([]);
  });

  it('the small corruption-test dataset has two tasks, successes and fails', () => {
    expect(small.tasks).toHaveLength(2);
    expect(small.successes).toBeGreaterThan(0);
    expect(small.successes).toBeLessThan(small.episodes);
  });

  it('the validator keeps its own copy of the landmark list, equal to the exporter’s', () => {
    expect(HAND_LANDMARKS).toEqual([...LANDMARK_NAMES]);
    expect(formatDataPath('data/chunk-{episode_chunk:03d}/episode_{episode_index:06d}.parquet', 1234, 1000)).toBe('data/chunk-001/episode_001234.parquet');
  });
});

describe('V1: metadata corruption is caught', () => {
  const cases: [string, string, (f: Files) => void][] = [
    ['missing info.json', 'file.missing', (f) => f.delete('meta/info.json')],
    ['unknown codebase version', 'info.version', (f) => setJson(f, 'meta/info.json', { ...getJson(f, 'meta/info.json'), codebase_version: 'v3.0' })],
    ['total_frames off by one', 'info.totals', (f) => setJson(f, 'meta/info.json', { ...getJson(f, 'meta/info.json'), total_frames: small.frames + 1 })],
    ['bad fps', 'info.fps', (f) => setJson(f, 'meta/info.json', { ...getJson(f, 'meta/info.json'), fps: 0 })],
    ['split past the end', 'info.splits', (f) => setJson(f, 'meta/info.json', { ...getJson(f, 'meta/info.json'), splits: { train: '0:99' } })],
    [
      'names do not match shape',
      'feature.names',
      (f) => {
        const info = getJson(f, 'meta/info.json');
        info.features['observation.state'].names = info.features['observation.state'].names.slice(1);
        setJson(f, 'meta/info.json', info);
      },
    ],
    [
      'state reshaped (profile)',
      'profile.feature',
      (f) => {
        const info = getJson(f, 'meta/info.json');
        info.features.action.shape = [64];
        info.features.action.names = null;
        setJson(f, 'meta/info.json', info);
      },
    ],
    ['episode index gap', 'episodes.index', (f) => editJsonl(f, 'meta/episodes.jsonl', 1, (e) => (e.episode_index = 7))],
    ['task not in tasks.jsonl', 'episodes.tasks', (f) => editJsonl(f, 'meta/episodes.jsonl', 0, (e) => (e.tasks = ['Juggling']))],
    ['duplicate task', 'tasks.unique', (f) => setJsonl(f, 'meta/tasks.jsonl', getJsonl(f, 'meta/tasks.jsonl').map((_t, i) => ({ task_index: i, task: 'same' })))],
    ['malformed JSONL line', 'jsonl.parse', (f) => f.set('meta/tasks.jsonl', strToU8(strFromU8(f.get('meta/tasks.jsonl')!) + '{oops\n'))],
    ['missing episodes_stats (v2.1)', 'file.missing', (f) => f.delete('meta/episodes_stats.jsonl')],
    ['missing steps.json (profile)', 'file.missing', (f) => f.delete('meta/steps.json')],
    ['stats that do not match the data', 'stats.value', (f) => editJsonl(f, 'meta/episodes_stats.jsonl', 0, (e) => ((e.stats as Record<string, { mean: number[] }>).timestamp.mean = [123]))],
    ['stats for a feature missing', 'stats.missing', (f) => editJsonl(f, 'meta/episodes_stats.jsonl', 1, (e) => delete (e.stats as Record<string, unknown>)['step.score'])],
    ['episode success flipped', 'profile.success', (f) => editJsonl(f, 'meta/episodes.jsonl', 0, (e) => (e.success = !e.success))],
    [
      'step passed flag disagrees with its score',
      'profile.success',
      (f) =>
        editJsonl(f, 'meta/episodes.jsonl', 0, (e) => {
          const s = (e.step_scores as { score: number }[])[0];
          s.score = 10;
        }),
    ],
    ['failed_steps lists a passed step', 'profile.success', (f) => editJsonl(f, 'meta/episodes.jsonl', getJsonl(f, 'meta/episodes.jsonl').findIndex((e) => e.success), (e) => (e.failed_steps = [0]))],
    ['steps_reached wrong', 'steps.reached', (f) => editJsonl(f, 'meta/episodes.jsonl', 0, (e) => (e.steps_reached = [0]))],
    ['pass mark missing', 'profile.info', (f) => setJson(f, 'meta/info.json', { ...getJson(f, 'meta/info.json'), mimic: { profile: 'mimic.hands/1', landmarks: HAND_LANDMARKS } })],
  ];
  it.each(cases)('%s → %s', async (_name, code, corrupt) => {
    const f = clone();
    corrupt(f);
    const r = await validateDataset(f);
    expect(r.ok).toBe(false);
    expect(codes(r)).toContain(code);
  });
});

describe('V1: episode data corruption is caught', () => {
  const cases: [string, string, (f: Files) => Promise<void> | void][] = [
    ['episode file missing', 'file.missing', (f) => void f.delete(EP1)],
    ['not a Parquet file', 'parquet.read', (f) => void f.set(EP0, strToU8('PAR1 nope'))],
    ['timestamp off the fps grid', 'parquet.timestamp', (f) => rewrite(f, EP0, (rows) => (rows[5].timestamp = (rows[5].timestamp as number) + 0.01))],
    ['frame_index skips', 'parquet.frame_index', (f) => rewrite(f, EP0, (rows) => (rows[3].frame_index = 4n))],
    ['global index not contiguous', 'parquet.index', (f) => rewrite(f, EP1, (rows) => rows.forEach((r) => (r.index = (r.index as bigint) + 1n)))],
    ['wrong task_index', 'parquet.task_index', (f) => rewrite(f, EP0, (rows) => rows.forEach((r) => (r.task_index = 1n)))],
    ['next.done in the middle', 'parquet.done', (f) => rewrite(f, EP0, (rows) => (rows[2]['next.done'] = true))],
    ['NaN in the state', 'parquet.finite', (f) => rewrite(f, EP0, (rows) => ((rows[4]['observation.state'] as number[])[10] = NaN))],
    ['too few rows', 'parquet.rows', (f) => rewrite(f, EP0, (rows) => void rows.pop())],
    [
      'column dropped',
      'parquet.column',
      (f) =>
        rewrite(f, EP0, () => {}, Object.fromEntries(Object.entries(FEATURES).filter(([k]) => k !== 'step.label'))),
    ],
    ['action is not the next state', 'hands.action', (f) => rewrite(f, EP0, (rows) => ((rows[1].action as number[])[0] += 0.5))],
    [
      'absent hand with landmarks',
      'hands.padding',
      (f) =>
        rewrite(f, EP0, (rows) => {
          (rows[6]['observation.state'] as number[])[126] = 0;
          rows[5].action = rows[6]['observation.state'];
        }),
    ],
    ['presence flag not 0/1', 'hands.presence', (f) => rewrite(f, EP0, (rows) => ((rows[0]['observation.state'] as number[])[127] = 0.5))],
    [
      'present hand all zeros',
      'hands.empty',
      (f) =>
        rewrite(f, EP0, (rows) => {
          const s = rows[0]['observation.state'] as number[];
          for (let i = 63; i < 126; i++) s[i] = 0;
        }),
    ],
    ['step.label wrong', 'steps.label', (f) => rewrite(f, EP0, (rows) => (rows[rows.length - 1]['step.label'] = 'Something else'))],
    ['step.label set before the first step', 'steps.label', (f) => rewrite(f, EP0, (rows) => ((rows[0]['step.index'] = -1n), (rows[0]['step.label'] = 'x')))],
    ['step.index past the last step', 'steps.index', (f) => rewrite(f, EP0, (rows) => (rows[rows.length - 1]['step.index'] = 42n))],
    ['step.score changed', 'steps.score', (f) => rewrite(f, EP0, (rows) => (rows[3]['step.score'] = (rows[3]['step.score'] as number) - 7))],
    ['step.success flipped', 'steps.success', (f) => rewrite(f, EP0, (rows) => (rows[3]['step.success'] = !rows[3]['step.success']))],
    ['next.success in the middle', 'steps.next_success', (f) => rewrite(f, EP0, (rows) => (rows[1]['next.success'] = true))],
    ['impossible bend angle', 'hands.bend', (f) => rewrite(f, EP0, (rows) => (rows[1]['observation.bend_angle'] = 9999))],
  ];
  it.each(cases)('%s → %s', async (_name, code, corrupt) => {
    const f = clone();
    await corrupt(f);
    const r = await validateDataset(f);
    expect(r.ok).toBe(false);
    expect(codes(r)).toContain(code);
  });

  it('a stray Parquet file is a warning, not an error', async () => {
    const f = clone();
    f.set('data/chunk-000/episode_000999.parquet', f.get(EP0)!);
    const r = await validateDataset(f);
    expect(r.ok).toBe(true);
    expect(warnCodes(r)).toContain('file.extra');
  });

  it('a step that goes backwards is a warning', async () => {
    const f = clone();
    await rewrite(f, EP0, (rows) => {
      const last = rows[rows.length - 1];
      const before = rows.findIndex((r) => r['step.index'] === last['step.index']) - 1;
      // copy an earlier frame's step onto a later frame (label / score / success with it)
      for (const k of ['step.index', 'step.label', 'step.score', 'step.success']) rows[rows.length - 2][k] = rows[before][k];
    });
    const r = await validateDataset(f);
    expect(warnCodes(r)).toContain('steps.order');
  });

  it('repeated problems are capped per file, with a count of the rest', async () => {
    const f = clone();
    await rewrite(f, EP0, (rows) => rows.forEach((r, i) => i < rows.length - 1 && (r['next.done'] = true)));
    const r = await validateDataset(f, { maxPerCode: 3 });
    const done = r.errors.filter((e) => e.code === 'parquet.done');
    expect(done).toHaveLength(4);
    expect(done[3].message).toMatch(/and \d+ more/);
  });

  it('stats checking can be turned off', async () => {
    const f = clone();
    editJsonl(f, 'meta/episodes_stats.jsonl', 0, (e) => ((e.stats as Record<string, { mean: number[] }>).timestamp.mean = [1]));
    expect(codes(await validateDataset(f))).toContain('stats.value');
    expect(codes(await validateDataset(f, { checkStats: false }))).not.toContain('stats.value');
  });
});

describe('V1: command line', () => {
  const dir = mkdtempSync(join(tmpdir(), 'mimic-validate-'));
  afterAll(() => rmSync(dir, { recursive: true, force: true }));
  const cli = (...args: string[]) => spawnSync(process.execPath, ['scripts/validate-dataset.ts', ...args], { encoding: 'utf8' });
  const writeFolder = (files: Files, root: string) => {
    for (const [p, d] of files) {
      mkdirSync(dirname(join(root, p)), { recursive: true });
      writeFileSync(join(root, p), d);
    }
  };
  const zipPath = join(dir, 'mimic-lerobot-all.zip');
  writeFileSync(zipPath, zipDataset(small.files, 'mimic-dataset'));

  it('a valid zip exits 0', () => {
    const r = cli(zipPath);
    expect(r.stderr).toBe('');
    expect(r.status).toBe(0);
    expect(r.stdout).toMatch(/LeRobot v2\.1 \+ mimic\.hands\/1 · 7 episodes/);
    expect(r.stdout).toMatch(/^VALID$/m);
  });

  it('an unzipped folder (with its root folder) works too', () => {
    const root = join(dir, 'unzipped');
    writeFolder(new Map([...clone()].map(([p, d]) => [`mimic-dataset/${p}`, d])), root);
    expect(cli(root).status).toBe(0);
  });

  it('an invalid dataset exits 1 and names the problem', () => {
    const f = clone();
    editJsonl(f, 'meta/episodes.jsonl', 0, (e) => (e.success = !e.success));
    const root = join(dir, 'broken');
    writeFolder(f, root);
    const r = cli(root);
    expect(r.status).toBe(1);
    expect(r.stdout).toMatch(/ERROR {2}meta\/episodes\.jsonl {2}\[profile\.success\]/);
    expect(r.stdout).toMatch(/^INVALID: \d+ error/m);
    expect(JSON.parse(cli(root, '--json').stdout).ok).toBe(false);
  });

  it('--json prints the report; --strict fails on warnings', () => {
    const f = clone();
    f.set('data/chunk-000/episode_000999.parquet', f.get(EP0)!);
    const root = join(dir, 'stray');
    writeFolder(f, root);
    const r = cli(root, '--json');
    expect(r.status).toBe(0);
    const rep = JSON.parse(r.stdout);
    expect(rep.ok).toBe(true);
    expect(rep.warnings[0].code).toBe('file.extra');
    expect(cli(root, '--strict').status).toBe(1);
  });

  it('bad usage or unreadable input exits 2', () => {
    expect(cli().status).toBe(2);
    expect(cli(zipPath, '--bogus').status).toBe(2);
    expect(cli(join(dir, 'nope.zip')).status).toBe(2);
    expect(cli('--help').status).toBe(0);
  });
});
