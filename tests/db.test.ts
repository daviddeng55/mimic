import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it } from 'vitest';
import { _resetDbForTests, clearReps, ConsentError, deletePack, getPack, hasConsent, listPacks, listReps, saveRep, savePack, setConsent } from '../src/store/db';
import { expertFixture } from '../src/core/fixture';
import type { Rep } from '../src/core/types';

// minimal localStorage for node
const mem = new Map<string, string>();
globalThis.localStorage = {
  getItem: (k: string) => mem.get(k) ?? null,
  setItem: (k: string, v: string) => void mem.set(k, v),
  removeItem: (k: string) => void mem.delete(k),
  clear: () => mem.clear(),
  key: () => null,
  length: 0,
} as Storage;

const rep = (skillId: string, total: number): Rep => ({
  skillId,
  skillName: skillId,
  createdAt: new Date(Date.now() + total).toISOString(),
  durationSec: 12,
  total,
  completed: true,
  steps: [{ index: 0, label: 'a', score: total, durationSec: 3, completed: true }],
  frames: [{ t: 0, hands: [{ side: 'Left', score: 1, lm: new Array(63).fill(0.5) }] }],
  source: 'demo',
});

describe('S6: rep storage respects consent', () => {
  beforeEach(async () => {
    mem.clear();
    _resetDbForTests();
    setConsent(true);
    await clearReps();
    setConsent(false);
  });

  it('consent is off by default and nothing is written without it', async () => {
    expect(hasConsent()).toBe(false);
    await expect(saveRep(rep('x', 50))).rejects.toBeInstanceOf(ConsentError);
    expect(await listReps()).toHaveLength(0);
  });

  it('saves, lists per skill in order, and clears', async () => {
    setConsent(true);
    await saveRep(rep('a', 10));
    await saveRep(rep('a', 20));
    await saveRep(rep('b', 30));
    const a = await listReps('a');
    expect(a.map((r) => r.total)).toEqual([10, 20]);
    expect(a[0].frames[0].hands[0].lm).toHaveLength(63);
    expect(await listReps()).toHaveLength(3);
    await clearReps('a');
    expect(await listReps()).toHaveLength(1);
  });

  it('withdrawing consent stops further saves', async () => {
    setConsent(true);
    await saveRep(rep('a', 10));
    setConsent(false);
    await expect(saveRep(rep('a', 20))).rejects.toThrow(/Consent/);
    expect(await listReps()).toHaveLength(1);
  });
});

describe('pack storage', () => {
  it('stores, reads and deletes packs', async () => {
    const { pack } = expertFixture();
    const p = { ...pack, id: 'p1' };
    await savePack(p);
    expect((await getPack('p1'))!.steps).toHaveLength(5);
    expect((await listPacks()).some((x) => x.id === 'p1')).toBe(true);
    await deletePack('p1');
    expect(await getPack('p1')).toBeUndefined();
  });
});
