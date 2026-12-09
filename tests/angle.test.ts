/**
 * v2 object-aware skill: bend detection on synthetic rod images (A1) and angle-step grading (A2).
 */
import { describe, expect, it } from 'vitest';
import { AngleFilter, angleScore, angleTip } from '../src/core/angle';
import { CoachEngine } from '../src/core/coachEngine';
import { renderRodScene } from '../src/core/rodScene';
import { parsePack } from '../src/core/skillpack';
import type { SkillPack } from '../src/core/types';
import { handPrior, measureBend } from '../src/vision/rodDetector';

function sweep(opts: { thick?: number; rodLuma?: number; noise?: number; clutter?: number; seeds?: number; bends?: number[] }) {
  const errs: number[] = [];
  for (const bend of opts.bends ?? [0, 10, 20, 30, 45, 60, 75, 90, 105, 120]) {
    for (let seed = 1; seed <= (opts.seeds ?? 6); seed++) {
      const sc = renderRodScene({
        w: 320,
        h: 240,
        bend,
        dir: (seed * 53) % 360,
        seed,
        sign: seed % 3 ? 1 : -1,
        vertex: [140 + seed * 6, 110 + seed * 3],
        noise: opts.noise ?? 6,
        clutter: opts.clutter ?? 8,
        hands: seed % 2 === 0,
        thick: opts.thick,
        rodLuma: opts.rodLuma,
      });
      const m = measureBend({ w: sc.w, h: sc.h, data: sc.gray }, handPrior(sc.hands, sc.w, sc.h));
      errs.push(m ? Math.abs(m.angle - bend) : Infinity);
    }
  }
  errs.sort((a, b) => a - b);
  return { median: errs[errs.length >> 1], worst: errs[errs.length - 1] };
}

describe('A1: bend detection on synthetic rod images', () => {
  it('bright rod, any direction, noise, clutter and gripping hands: median ≤ 2°, worst ≤ 4.5°', () => {
    const r = sweep({ seeds: 10 });
    expect(r.median).toBeLessThanOrEqual(2);
    expect(r.worst).toBeLessThanOrEqual(4.5);
  });

  it('dark rod on a lighter background', () => {
    const r = sweep({ rodLuma: 25 });
    expect(r.median).toBeLessThanOrEqual(2);
    expect(r.worst).toBeLessThanOrEqual(5);
  });

  it('heavy sensor noise and clutter', () => {
    const r = sweep({ noise: 14, clutter: 16 });
    expect(r.median).toBeLessThanOrEqual(2);
    expect(r.worst).toBeLessThanOrEqual(4.5);
  });

  it('thick pipe (6 % of frame height) is less precise but usable from 15°', () => {
    // a thick pipe's arms overlap near a shallow bend: below ~15° it can read as straight
    const r = sweep({ thick: 14, bends: [0, 15, 30, 45, 60, 90, 120] });
    expect(r.median).toBeLessThanOrEqual(2.5);
    expect(r.worst).toBeLessThanOrEqual(7);
  });

  it('reports nothing when there is no rod (hands and clutter only)', () => {
    let found = 0;
    for (let seed = 1; seed <= 12; seed++) {
      const sc = renderRodScene({ w: 320, h: 240, bend: 30, dir: seed * 30, seed, noise: 6, clutter: 8, hands: true, armA: 0.001, armB: 0.001 });
      if (measureBend({ w: sc.w, h: sc.h, data: sc.gray }, handPrior(sc.hands, sc.w, sc.h))) found++;
    }
    expect(found).toBe(0);
  });

  it('runs in real time at 320×240', () => {
    const sc = renderRodScene({ w: 320, h: 240, bend: 45, dir: 20, seed: 3, noise: 6, clutter: 8, hands: true });
    const img = { w: sc.w, h: sc.h, data: sc.gray };
    measureBend(img);
    const t0 = performance.now();
    for (let i = 0; i < 20; i++) measureBend(img, handPrior(sc.hands, sc.w, sc.h));
    expect((performance.now() - t0) / 20).toBeLessThan(25);
  });
});

const rodPack: SkillPack = parsePack({
  format: 'mimic.skillpack',
  version: 2,
  id: 'test-rod',
  name: 'Rod',
  fps: 30,
  frames: [],
  source: { fileName: 'synthetic', width: 640, height: 480 },
  steps: [
    { label: 'Straight', start: 0, end: 0, angle: { target: 0, tol: 4, holdSec: 1 } },
    { label: 'Bend to 45', start: 0, end: 0, angle: { target: 45, tol: 3, holdSec: 1.5 } },
  ],
});

/** Drives the engine with a bend-angle curve at 30 fps. */
function drive(e: CoachEngine, angleAt: (t: number) => number | null, secs: number) {
  const tips: string[] = [];
  for (let k = 0; k <= secs * 30 && e.state !== 'done'; k++) {
    const t = k / 30;
    const v = angleAt(t);
    const u = e.push({ t, hands: [] }, 4 / 3, { value: v, confidence: 0.9 });
    for (const ev of u.events) if (ev.type === 'tip') tips.push(ev.tip.text);
  }
  return tips;
}

describe('A2: angle-step grading', () => {
  it('a v2 pack with angle steps and no frames parses', () => {
    expect(rodPack.steps).toHaveLength(2);
    expect(rodPack.steps[1].angle).toEqual({ target: 45, tol: 3, holdSec: 1.5 });
  });

  it('score is 100 on target, 75 at the tolerance edge, falling 25 per tolerance width', () => {
    expect(angleScore(0, 3)).toBe(100);
    expect(angleScore(3, 3)).toBe(75);
    expect(angleScore(6, 3)).toBe(50);
    expect(angleScore(20, 3)).toBe(0);
  });

  it('holding inside the tolerance completes each step with a high score', () => {
    const e = new CoachEngine(rodPack);
    drive(e, (t) => (t < 2 ? 1 : Math.min(44.5, (t - 2) * 20)), 12);
    expect(e.state).toBe('done');
    expect(e.results.every((r) => r.completed)).toBe(true);
    expect(e.results[1].score).toBeGreaterThan(85);
  });

  it('undershoot gives "bend more", overshoot gives "ease back", and the step does not pass', () => {
    const under = new CoachEngine(rodPack, { tipCooldownSec: 3 });
    const tipsU = drive(under, (t) => (t < 2 ? 0 : 30), 10);
    expect(under.results).toHaveLength(1);
    expect(tipsU.some((x) => /Bend about 15 degrees more/.test(x))).toBe(true);
    const over = new CoachEngine(rodPack, { tipCooldownSec: 3 });
    const tipsO = drive(over, (t) => (t < 2 ? 0 : 55), 10);
    expect(over.results).toHaveLength(1);
    expect(tipsO.some((x) => /Ease back about 10 degrees/.test(x))).toBe(true);
  });

  it('a step that is never reached times out with the best score achieved', () => {
    const e = new CoachEngine(rodPack, { timeoutMinSec: 5 });
    drive(e, (t) => (t < 2 ? 0 : 39), 40);
    expect(e.state).toBe('done');
    expect(e.results[1].completed).toBe(false);
    expect(e.results[1].score).toBe(angleScore(6, 3));
  });

  it('losing the rod pauses the hold and asks for it back', () => {
    const e = new CoachEngine(rodPack, { tipCooldownSec: 3 });
    const tips = drive(e, (t) => (t < 0.5 ? 0 : null), 5);
    expect(e.results).toHaveLength(0);
    expect(tips.some((x) => /Hold the rod up/.test(x))).toBe(true);
  });

  it('the filter ignores a one-frame misreading but follows a real change', () => {
    const f = new AngleFilter();
    for (let k = 0; k < 10; k++) f.push({ value: 45 }, k / 30);
    expect(f.push({ value: 110 }, 10 / 30)).toBeCloseTo(45, 0);
    for (let k = 11; k < 20; k++) f.push({ value: 80 }, k / 30);
    expect(f.value).toBeGreaterThan(75);
  });

  it('tips name the direction and size of the error', () => {
    expect(angleTip(40, 45, 3)?.key).toBe('more');
    expect(angleTip(50, 45, 3)?.key).toBe('less');
    expect(angleTip(44, 45, 3)).toBeNull();
    expect(angleTip(9, 0, 4)?.key).toBe('straighten');
  });
});
