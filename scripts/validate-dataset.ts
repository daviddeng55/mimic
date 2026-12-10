#!/usr/bin/env node
/**
 * Validates an exported Mimic / LeRobot v2.x dataset (a .zip or an unzipped folder) against
 * docs/dataset-schema.md.
 *
 *   npm run validate:dataset -- path/to/mimic-lerobot-all.zip
 *   node scripts/validate-dataset.ts path/to/mimic-dataset [--json] [--strict] [--no-stats] [--max N]
 *
 * Exit status: 0 valid · 1 invalid (errors; or warnings with --strict) · 2 bad usage or unreadable input.
 * Needs Node 22.18+ (runs the TypeScript directly).
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { filesFromZip, stripRoot, validateDataset, type Issue } from '../src/core/datasetValidate.ts';

const USAGE = `usage: validate-dataset <dataset.zip | dataset-folder> [--json] [--strict] [--no-stats] [--max N]

  --json      print the report as JSON
  --strict    fail on warnings too
  --no-stats  skip recomputing per-episode stats from the data
  --max N     show at most N issues of each kind per file (default 5)`;

function readFolder(dir: string): Map<string, Uint8Array> {
  const out = new Map<string, Uint8Array>();
  const walk = (d: string) => {
    for (const name of readdirSync(d)) {
      if (name === '.git' || name === 'node_modules' || name === '.DS_Store') continue;
      const p = join(d, name);
      if (statSync(p).isDirectory()) walk(p);
      else out.set(relative(dir, p).split(sep).join('/'), new Uint8Array(readFileSync(p)));
    }
  };
  walk(dir);
  return stripRoot(out);
}

async function main(argv: string[]): Promise<number> {
  const args: string[] = [];
  const flags = new Set<string>();
  let max = 5;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--max') max = Number(argv[++i]);
    else if (a.startsWith('-')) flags.add(a);
    else args.push(a);
  }
  const flag = (f: string) => flags.has(f);
  if (flag('--help') || flag('-h')) {
    console.log(USAGE);
    return 0;
  }
  const unknown = [...flags].filter((f) => !['--json', '--strict', '--no-stats'].includes(f));
  if (unknown.length || args.length !== 1 || !Number.isInteger(max) || max < 1) {
    if (unknown.length) console.error(`validate-dataset: unknown option ${unknown.join(', ')}`);
    console.error(USAGE);
    return 2;
  }
  const target = args[0];
  let files: Map<string, Uint8Array>;
  try {
    files = statSync(target).isDirectory() ? readFolder(target) : filesFromZip(new Uint8Array(readFileSync(target)));
  } catch (e) {
    console.error(`validate-dataset: cannot read ${target}: ${(e as Error).message}`);
    return 2;
  }

  const r = await validateDataset(files, { maxPerCode: max, checkStats: !flag('--no-stats') });
  const failed = !r.ok || (flag('--strict') && r.warnings.length > 0);
  if (flag('--json')) {
    console.log(JSON.stringify({ ...r, ok: !failed }, null, 2));
    return failed ? 1 : 0;
  }

  const line = (i: Issue) => `  ${i.severity === 'error' ? 'ERROR' : 'warn '}  ${i.path || '(dataset)'}  [${i.code}]  ${i.message}`;
  const what = `${r.codebaseVersion ?? '?'}${r.profile ? ` + ${r.profile}` : ''}`;
  console.log(`${target}`);
  console.log(`  LeRobot ${what} · ${r.episodes} episodes · ${r.frames} frames · ${r.tasks} tasks${r.successes !== null ? ` · ${r.successes} success / ${r.episodes - r.successes} fail` : ''}`);
  for (const i of [...r.errors, ...r.warnings]) console.log(line(i));
  console.log(failed ? `INVALID: ${r.errors.length} error(s), ${r.warnings.length} warning(s)` : `VALID${r.warnings.length ? ` with ${r.warnings.length} warning(s)` : ''}`);
  return failed ? 1 : 0;
}

main(process.argv.slice(2)).then(
  (code) => process.exit(code),
  (e) => {
    console.error(`validate-dataset: ${(e as Error).stack ?? e}`);
    process.exit(2);
  },
);
