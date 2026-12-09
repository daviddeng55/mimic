/** v2 skill pack editor operations and per-step tolerances (E1). */
import { describe, expect, it } from 'vitest';
import { CoachEngine } from '../src/core/coachEngine';
import { expertFixture, learnerFixture } from '../src/core/fixture';
import { addAngleStep, deleteStep, mergeNext, moveBoundary, moveStep, setCheckKind, splitStep, toleranceWord, validateSteps } from '../src/core/packEdit';
import { compactFrames, parsePack } from '../src/core/skillpack';
import type { HandFrame, SkillPack, Step } from '../src/core/types';

const { pack } = expertFixture();
const N = pack.frames.length;

function ordered(steps: Step[]): boolean {
  let prev = 0;
  return steps.every((s, i) => {
    if (s.index !== i) return false;
    if (s.angle && s.end <= s.start) return true;
    const ok = s.start >= prev && s.end - s.start >= 2 && s.end <= N;
    prev = s.end;
    return ok;
  });
}

describe('E1: boundary edits keep steps ordered and non-overlapping', () => {
  it('dragging an end past the next step stops at its start', () => {
    const s = moveBoundary(pack.steps, 0, 'end', pack.steps[1].start + 20, N);
    expect(s[0].end).toBe(pack.steps[1].start);
    expect(ordered(s)).toBe(true);
  });

  it('dragging a start past its own end keeps 2 frames', () => {
    const s = moveBoundary(pack.steps, 2, 'start', pack.steps[2].end + 10, N);
    expect(s[2].end - s[2].start).toBe(2);
    expect(ordered(s)).toBe(true);
  });

  it('cannot drag outside the recording', () => {
    expect(moveBoundary(pack.steps, 0, 'start', -50, N)[0].start).toBe(0);
    expect(moveBoundary(pack.steps, 4, 'end', N + 50, N)[4].end).toBe(N);
  });

  it('random drags never break the invariants', () => {
    let steps = pack.steps;
    let seed = 7;
    const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
    for (let k = 0; k < 500; k++) {
      steps = moveBoundary(steps, Math.floor(rnd() * steps.length), rnd() < 0.5 ? 'start' : 'end', rnd() * (N + 20) - 10, N);
      expect(ordered(steps)).toBe(true);
    }
  });

  it('split, merge, delete re-index and stay valid', () => {
    const s0 = pack.steps[1];
    const mid = Math.round((s0.start + s0.end) / 2);
    const split = splitStep(pack.steps, 1, mid);
    expect(split).toHaveLength(6);
    expect(split[1].end).toBe(mid);
    expect(split[2].start).toBe(mid);
    expect(ordered(split)).toBe(true);
    // too close to an edge: unchanged
    expect(splitStep(pack.steps, 1, s0.start + 1)).toHaveLength(5);
    const merged = mergeNext(split, 1);
    expect(merged).toHaveLength(5);
    expect(merged[1].end).toBe(s0.end);
    expect(deleteStep(pack.steps, 0).map((s) => s.index)).toEqual([0, 1, 2, 3]);
  });

  it('angle steps can be added and moved; pose steps keep video order', () => {
    let s = addAngleStep(pack.steps, { target: 30, tol: 2, holdSec: 1 });
    expect(s).toHaveLength(6);
    expect(s[5].angle?.target).toBe(30);
    s = moveStep(s, 5, -1);
    expect(s[4].angle?.target).toBe(30);
    expect(s[4].start).toBe(s[3].end);
    expect(ordered(s)).toBe(true);
    // two pose steps do not swap
    expect(moveStep(pack.steps, 1, -1)[0].label).toBe(pack.steps[0].label);
  });

  it('switching a step between pose and angle keeps its frames', () => {
    const a = setCheckKind(pack.steps, 2, 'angle');
    expect(a[2].angle).toBeDefined();
    expect(a[2].end - a[2].start).toBe(pack.steps[2].end - pack.steps[2].start);
    const b = setCheckKind(a, 2, 'pose');
    expect(b[2].angle).toBeUndefined();
  });

  it('validation names the problem', () => {
    expect(validateSteps(pack)).toEqual([]);
    const bad = { ...pack, steps: pack.steps.map((s, i) => (i === 1 ? { ...s, label: ' ' } : s)) };
    expect(validateSteps(bad)[0]).toMatch(/Step 2 has no name/);
    const overlap = { ...pack, steps: pack.steps.map((s, i) => (i === 2 ? { ...s, start: pack.steps[1].start } : s)) };
    expect(validateSteps(overlap).some((x) => /overlaps/.test(x))).toBe(true);
  });
});

function runTotal(p: SkillPack, frames: HandFrame[]) {
  const e = new CoachEngine(p);
  frames.forEach((f) => e.push(f, 4 / 3));
  const last = frames[frames.length - 1];
  for (let t = last.t; e.state !== 'done' && t < last.t + 75; t += 1 / 30) e.push({ t, hands: last.hands }, 4 / 3);
  return e;
}

describe('E1: tolerances change coaching', () => {
  const sloppy = learnerFixture('sloppy', 31).frames;

  it('a more lenient match tolerance raises a sloppy learner’s scores', () => {
    const strict = runTotal({ ...pack, steps: pack.steps.map((s) => ({ ...s, c50: 0.2 })) }, sloppy).total();
    const lenient = runTotal({ ...pack, steps: pack.steps.map((s) => ({ ...s, c50: 0.5 })) }, sloppy).total();
    expect(lenient).toBeGreaterThan(strict + 10);
    expect(toleranceWord(0.2)).toBe('strict');
    expect(toleranceWord(0.5)).toBe('very lenient');
  });

  it('a pass mark above what the learner reaches makes the step time out instead of passing', () => {
    const good = learnerFixture('good', 32).frames;
    const normal = runTotal(pack, good);
    expect(normal.results[0].completed).toBe(true);
    const hard = runTotal({ ...pack, steps: pack.steps.map((s, i) => (i === 0 ? { ...s, pass: 99.5 } : s)) }, good);
    expect(hard.results[0].completed).toBe(false);
  });
});

describe('E1: pack format v2', () => {
  it('v1 packs import as v2 with the same steps', () => {
    const v1 = JSON.parse(JSON.stringify({ ...pack, version: 1, frames: compactFrames(pack.frames) }));
    const p = parsePack(v1);
    expect(p.version).toBe(2);
    expect(p.steps.map((s) => [s.start, s.end, s.label])).toEqual(pack.steps.map((s) => [s.start, s.end, s.label]));
  });

  it('tolerances, tips and angle steps survive export → import', () => {
    const steps = addAngleStep(
      pack.steps.map((s, i) => (i === 0 ? { ...s, c50: 0.42, pass: 60, tip: 'Over, then under.' } : s)),
      { target: 22.5, tol: 1.5, holdSec: 2 },
      'Offset bend',
    );
    const out = JSON.parse(JSON.stringify({ ...pack, version: 2, steps, frames: compactFrames(pack.frames) }));
    const p = parsePack(out);
    expect(p.steps[0]).toMatchObject({ c50: 0.42, pass: 60, tip: 'Over, then under.' });
    expect(p.steps[5]).toMatchObject({ label: 'Offset bend', angle: { target: 22.5, tol: 1.5, holdSec: 2 } });
  });

  it('out-of-range tolerances are clamped', () => {
    const p = parsePack({ ...JSON.parse(JSON.stringify(pack)), steps: [{ ...pack.steps[0], c50: 99, pass: 400 }, { label: 'x', start: 0, end: 0, angle: { target: 500, tol: -1 } }] });
    expect(p.steps[0].c50).toBe(2);
    expect(p.steps[0].pass).toBe(100);
    expect(p.steps[1].angle).toEqual({ target: 150, tol: 3, holdSec: 1.5 });
  });
});
