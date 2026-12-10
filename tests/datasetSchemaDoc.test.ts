/** docs/dataset-schema.md stays in step with the exporter and the validator. */
import { readFileSync } from 'node:fs';
import { strFromU8 } from 'fflate';
import { describe, expect, it } from 'vitest';
import { buildDataset, FEATURES, LANDMARK_NAMES, STEP_PASS_SCORE } from '../src/core/dataset';
import { expertFixture } from '../src/core/fixture';
import { generateSampleData } from '../src/core/sampleData';

const doc = readFileSync('docs/dataset-schema.md', 'utf8');
const validator = readFileSync('src/core/datasetValidate.ts', 'utf8');
const section = (n: number) => doc.slice(doc.indexOf(`## ${n}.`), doc.indexOf(`## ${n + 1}.`));

describe('schema doc', () => {
  it('documents every frame feature, in column order, with its dtype and shape', () => {
    const rows = [...section(3).matchAll(/^\| `([^`]+)` \| (\w+) \| \[(\d+)\] \|/gm)].map((m) => [m[1], m[2], Number(m[3])]);
    expect(rows).toEqual(Object.entries(FEATURES).map(([k, f]) => [k, f.dtype, f.shape[0]]));
  });

  it('documents every episodes.jsonl field', () => {
    const knot = expertFixture().pack;
    const reps = generateSampleData(knot, { ...knot, id: 'rod' }, Date.UTC(2026, 11, 9)).reps.slice(0, 3);
    const d = buildDataset(reps, { name: 'x' });
    const line = JSON.parse(strFromU8(d.files.find((f) => f.path === 'meta/episodes.jsonl')!.data).split('\n')[0]);
    const documented = [...section(7).matchAll(/^\| `([^`]+)` \|/gm)].map((m) => m[1]);
    expect(documented.sort()).toEqual(Object.keys(line).sort());
  });

  it('lists every validator issue code with the right level', () => {
    const used = new Map<string, Set<string>>();
    for (const m of validator.matchAll(/rep\.(error|warn)\('([a-z_.]+)'/g)) (used.get(m[2]) ?? used.set(m[2], new Set()).get(m[2])!).add(m[1] === 'warn' ? 'warning' : 'error');
    const table = new Map([...section(9).matchAll(/^\| `([a-z_.]+)` \| ([^|]+) \|/gm)].map((m) => [m[1], m[2]]));
    expect([...table.keys()].sort()).toEqual([...used.keys()].sort());
    for (const [code, levels] of used) for (const l of levels) expect(table.get(code), code).toContain(l);
  });

  it('states the pass mark and the landmark order the exporter uses', () => {
    expect(section(6)).toContain(`currently **${STEP_PASS_SCORE}**`);
    LANDMARK_NAMES.forEach((name, i) => expect(section(4)).toMatch(new RegExp(`\\| ${i} \\| ${name} \\|`)));
  });
});
