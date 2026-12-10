/** Skill-pack library: the built-in synthetic demo plus packs the user extracted or imported. */
import { expertFixture } from './core/fixture';
import { compactFrames, uid } from './core/skillpack';
import type { SkillPack } from './core/types';
import { getActivePackId, getPack, listPacks, savePack, setActivePackId } from './store/db';
import { keepVideo, readPackFile } from './store/packFile';

let demo: SkillPack | null = null;

export function demoPack(): SkillPack {
  if (!demo) {
    const p = expertFixture().pack;
    demo = { ...p, frames: compactFrames(p.frames) };
  }
  return demo;
}

/** Built-in object-aware skill: bend a rod to 45°, then on to 90° (a stand-in for conduit bending). */
export const ROD_PACK: SkillPack = {
  format: 'mimic.skillpack',
  version: 2,
  id: 'demo-rod-bend',
  name: 'Rod bend 45° → 90°',
  description: 'Object-aware skill: the camera measures the bend angle of a rod held in both hands and grades it against each target. A stand-in for conduit bending.',
  createdAt: new Date(0).toISOString(),
  source: { fileName: 'built-in', durationSec: 0, width: 640, height: 480, view: 'facing', synthetic: true },
  fps: 30,
  frames: [],
  steps: [
    { index: 0, label: 'Grip the rod, keep it straight', tip: 'Hold the rod straight across the frame, one hand on each side.', start: 0, end: 0, angle: { target: 0, tol: 4, holdSec: 1 } },
    { index: 1, label: 'Bend to 45°', tip: 'Bend slowly and stop at forty-five.', start: 0, end: 0, angle: { target: 45, tol: 3, holdSec: 1.5 } },
    { index: 2, label: 'Continue to 90°', tip: 'Keep the bend point still and bring the arm up to ninety.', start: 0, end: 0, angle: { target: 90, tol: 3, holdSec: 1.5 } },
  ],
};

export function builtInPacks(): SkillPack[] {
  return [demoPack(), ROD_PACK];
}

export function isBuiltIn(id: string): boolean {
  return builtInPacks().some((p) => p.id === id);
}

export async function allPacks(): Promise<SkillPack[]> {
  let stored: SkillPack[] = [];
  try {
    stored = await listPacks();
  } catch (e) {
    console.warn('[mimic] IndexedDB unavailable', e);
  }
  return [...stored, ...builtInPacks()];
}

export async function activePack(): Promise<SkillPack> {
  const id = getActivePackId();
  if (id === ROD_PACK.id) return ROD_PACK;
  if (id && id !== demoPack().id) {
    try {
      const p = await getPack(id);
      if (p) return p;
    } catch {
      /* fall back to the demo */
    }
  }
  return demoPack();
}

/** Imports a `.mimic.json` or `.mimic.zip` and saves it, with its video when the file has one. */
export async function importPack(f: Blob): Promise<{ pack: SkillPack; withVideo: boolean }> {
  const { pack, video } = await readPackFile(f);
  // never overwrite a built-in or an existing pack silently
  if (isBuiltIn(pack.id) || (await getPack(pack.id))) {
    pack.id = uid();
    pack.name = `${pack.name} (copy)`;
  }
  if (video) pack.source.mediaId = await keepVideo(pack, video);
  await savePack(pack);
  return { pack, withVideo: !!video };
}

export function chooseActive(id: string): void {
  setActivePackId(id);
  window.dispatchEvent(new CustomEvent('mimic:active-pack'));
}
