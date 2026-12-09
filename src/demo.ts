/** Demo mode: the bundled sample class (generated on-device from the shipped synthetic fixtures). */
import { generateSampleData } from './core/sampleData';
import { demoPack, ROD_PACK } from './packs';
import { listReps, saveSampleData } from './store/db';

/** Loads the sample class unless it is already there. Returns how many sample reps exist. */
export async function ensureSampleClass(): Promise<{ reps: number; added: boolean }> {
  const existing = (await listReps()).filter((r) => r.sample).length;
  if (existing) return { reps: existing, added: false };
  const d = generateSampleData(demoPack(), ROD_PACK);
  await saveSampleData(d.learners, d.reps);
  return { reps: d.reps.length, added: true };
}
