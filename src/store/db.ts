/**
 * Local persistence. Everything stays in this browser profile.
 *  - IndexedDB "mimic": `packs` (extracted skill packs) and `reps` (learner attempts)
 *  - localStorage: consent flag, active pack id, UI toggles
 *
 * Reps are personal data (recordings of the learner's hands), so `saveRep` refuses to write
 * unless the learner has ticked the consent box.
 */
import type { Calibration } from '../core/calibration';
import type { Handedness } from '../core/handedCoach';
import type { Rep, SkillPack } from '../core/types';

const DB_NAME = 'mimic';
const DB_VERSION = 2;
let dbPromise: Promise<IDBDatabase> | null = null;

function req<T>(r: IDBRequest<T>): Promise<T> {
  return new Promise((res, rej) => {
    r.onsuccess = () => res(r.result);
    r.onerror = () => rej(r.error);
  });
}

function done(tx: IDBTransaction): Promise<void> {
  return new Promise((res, rej) => {
    tx.oncomplete = () => res();
    tx.onerror = () => rej(tx.error);
    tx.onabort = () => rej(tx.error ?? new Error('transaction aborted'));
  });
}

export function openDb(): Promise<IDBDatabase> {
  if (!dbPromise) {
    dbPromise = new Promise((res, rej) => {
      const r = indexedDB.open(DB_NAME, DB_VERSION);
      r.onupgradeneeded = () => {
        const db = r.result;
        if (!db.objectStoreNames.contains('packs')) db.createObjectStore('packs', { keyPath: 'id' });
        if (!db.objectStoreNames.contains('reps')) {
          const reps = db.createObjectStore('reps', { keyPath: 'id', autoIncrement: true });
          reps.createIndex('skillId', 'skillId');
        }
        // v2: learners, reps by learner
        const reps = r.transaction!.objectStore('reps');
        if (!reps.indexNames.contains('learnerId')) reps.createIndex('learnerId', 'learnerId');
        if (!db.objectStoreNames.contains('learners')) db.createObjectStore('learners', { keyPath: 'id' });
      };
      r.onsuccess = () => res(r.result);
      r.onerror = () => {
        dbPromise = null;
        rej(r.error);
      };
    });
  }
  return dbPromise;
}

/** For tests: forget the cached connection. */
export function _resetDbForTests(): void {
  dbPromise = null;
}

// ---------------------------------------------------------------- packs

export async function savePack(p: SkillPack): Promise<void> {
  const db = await openDb();
  const tx = db.transaction('packs', 'readwrite');
  tx.objectStore('packs').put(p);
  await done(tx);
}

export async function listPacks(): Promise<SkillPack[]> {
  const db = await openDb();
  const all = await req(db.transaction('packs').objectStore('packs').getAll());
  return (all as SkillPack[]).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

export async function getPack(id: string): Promise<SkillPack | undefined> {
  const db = await openDb();
  return (await req(db.transaction('packs').objectStore('packs').get(id))) as SkillPack | undefined;
}

export async function deletePack(id: string): Promise<void> {
  const db = await openDb();
  const tx = db.transaction('packs', 'readwrite');
  tx.objectStore('packs').delete(id);
  await done(tx);
}

// ---------------------------------------------------------------- consent & settings

const KEY_CONSENT = 'mimic.consent.v1';
const KEY_ACTIVE = 'mimic.activePack';
const KEY_PREFS = 'mimic.prefs';

function ls(): Storage | null {
  try {
    return globalThis.localStorage ?? null;
  } catch {
    return null;
  }
}

export function hasConsent(): boolean {
  return ls()?.getItem(KEY_CONSENT) === 'yes';
}

export function setConsent(v: boolean): void {
  if (v) ls()?.setItem(KEY_CONSENT, 'yes');
  else ls()?.removeItem(KEY_CONSENT);
}

export function getActivePackId(): string | null {
  return ls()?.getItem(KEY_ACTIVE) ?? null;
}

export function setActivePackId(id: string): void {
  ls()?.setItem(KEY_ACTIVE, id);
}

export interface Prefs {
  voice: boolean;
  ghost: boolean;
  labels: boolean;
  mirror: boolean;
  /** auto = detect from the first step; left = match against the mirror image of the expert */
  handedness: Handedness;
}

const DEFAULT_PREFS: Prefs = { voice: true, ghost: true, labels: true, mirror: true, handedness: 'auto' };

export function getPrefs(): Prefs {
  try {
    const raw = JSON.parse(ls()?.getItem(KEY_PREFS) ?? '{}') as Partial<Prefs> & { leftHanded?: boolean };
    // v1 stored a boolean
    if (raw.handedness === undefined && raw.leftHanded !== undefined) raw.handedness = raw.leftHanded ? 'left' : 'auto';
    delete raw.leftHanded;
    return { ...DEFAULT_PREFS, ...raw };
  } catch {
    return { ...DEFAULT_PREFS };
  }
}

export function setPrefs(p: Partial<Prefs>): Prefs {
  const next = { ...getPrefs(), ...p };
  ls()?.setItem(KEY_PREFS, JSON.stringify(next));
  return next;
}

// ---------------------------------------------------------------- reps

export class ConsentError extends Error {
  constructor() {
    super('Consent not given: rep not saved.');
  }
}

/** Saves a rep. Throws ConsentError (and writes nothing) unless consent is given. */
export async function saveRep(rep: Rep): Promise<number> {
  if (!hasConsent()) throw new ConsentError();
  const db = await openDb();
  const tx = db.transaction('reps', 'readwrite');
  const id = await req(tx.objectStore('reps').add(rep));
  await done(tx);
  return id as number;
}

export async function listReps(skillId?: string): Promise<Rep[]> {
  const db = await openDb();
  const store = db.transaction('reps').objectStore('reps');
  const all = (skillId ? await req(store.index('skillId').getAll(skillId)) : await req(store.getAll())) as Rep[];
  return all.sort((a, b) => a.createdAt.localeCompare(b.createdAt) || (a.id ?? 0) - (b.id ?? 0));
}

export async function deleteRep(id: number): Promise<void> {
  const db = await openDb();
  const tx = db.transaction('reps', 'readwrite');
  tx.objectStore('reps').delete(id);
  await done(tx);
}

export async function clearReps(skillId?: string): Promise<void> {
  const db = await openDb();
  const tx = db.transaction('reps', 'readwrite');
  const store = tx.objectStore('reps');
  if (!skillId) store.clear();
  else {
    const keys = await req(store.index('skillId').getAllKeys(skillId));
    for (const k of keys) store.delete(k);
  }
  await done(tx);
}

// ---------------------------------------------------------------- learners

export interface Learner {
  id: string;
  name: string;
  createdAt: string;
  /** last calibration (stored only with consent; otherwise kept for the session) */
  calibration?: Calibration;
  sample?: boolean;
}

const KEY_LEARNER = 'mimic.learner';
const DEFAULT_LEARNER: Learner = { id: 'learner-me', name: 'You', createdAt: new Date(0).toISOString() };
const sessionCalibration = new Map<string, Calibration>();

export async function listLearners(): Promise<Learner[]> {
  const db = await openDb();
  const all = (await req(db.transaction('learners').objectStore('learners').getAll())) as Learner[];
  return all.sort((a, b) => a.name.localeCompare(b.name));
}

export async function getLearner(id: string): Promise<Learner | undefined> {
  const db = await openDb();
  return (await req(db.transaction('learners').objectStore('learners').get(id))) as Learner | undefined;
}

/** Learner profiles hold a name and (with consent) calibration measurements. */
export async function saveLearner(l: Learner): Promise<void> {
  const db = await openDb();
  const tx = db.transaction('learners', 'readwrite');
  const stored: Learner = { ...l };
  if (!hasConsent() && !l.sample) delete stored.calibration;
  tx.objectStore('learners').put(stored);
  await done(tx);
}

export async function deleteLearner(id: string): Promise<void> {
  const db = await openDb();
  const tx = db.transaction('learners', 'readwrite');
  tx.objectStore('learners').delete(id);
  await done(tx);
  sessionCalibration.delete(id);
}

export function getCurrentLearnerId(): string {
  return ls()?.getItem(KEY_LEARNER) ?? DEFAULT_LEARNER.id;
}

export function setCurrentLearnerId(id: string): void {
  ls()?.setItem(KEY_LEARNER, id);
  globalThis.dispatchEvent?.(new CustomEvent('mimic:learner'));
}

/** The learner at the keyboard (created on first use). */
export async function currentLearner(): Promise<Learner> {
  const id = getCurrentLearnerId();
  let l: Learner | undefined;
  try {
    l = await getLearner(id);
  } catch {
    /* IndexedDB unavailable */
  }
  if (!l) l = id === DEFAULT_LEARNER.id ? { ...DEFAULT_LEARNER } : { ...DEFAULT_LEARNER };
  const sc = sessionCalibration.get(l.id);
  return sc ? { ...l, calibration: sc } : l;
}

/** Stores a calibration: in the profile with consent, else for this session only. Returns where it went. */
export async function setCalibration(learner: Learner, c: Calibration | undefined): Promise<'saved' | 'session'> {
  if (c) sessionCalibration.set(learner.id, c);
  else sessionCalibration.delete(learner.id);
  const next = { ...learner, calibration: c };
  try {
    await saveLearner(next);
  } catch {
    return 'session';
  }
  return hasConsent() ? 'saved' : 'session';
}

/** Sample reps are generated, not recorded from a person, so they are not gated by consent. */
export async function saveSampleData(learners: Learner[], reps: Rep[]): Promise<void> {
  const db = await openDb();
  const tx = db.transaction(['learners', 'reps'], 'readwrite');
  for (const l of learners) tx.objectStore('learners').put({ ...l, sample: true });
  for (const r of reps) tx.objectStore('reps').add({ ...r, sample: true });
  await done(tx);
}

export async function clearSampleData(): Promise<void> {
  const db = await openDb();
  const reps = (await req(db.transaction('reps').objectStore('reps').getAll())) as Rep[];
  const learners = (await req(db.transaction('learners').objectStore('learners').getAll())) as Learner[];
  const tx = db.transaction(['learners', 'reps'], 'readwrite');
  for (const r of reps) if (r.sample && r.id !== undefined) tx.objectStore('reps').delete(r.id);
  for (const l of learners) if (l.sample) tx.objectStore('learners').delete(l.id);
  await done(tx);
}
