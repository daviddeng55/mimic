/** Skill-pack library: the built-in synthetic demo plus packs the user extracted or imported. */
import { expertFixture } from './core/fixture';
import { compactFrames } from './core/skillpack';
import type { SkillPack } from './core/types';
import { getActivePackId, getPack, listPacks, setActivePackId } from './store/db';

let demo: SkillPack | null = null;

export function demoPack(): SkillPack {
  if (!demo) {
    const p = expertFixture().pack;
    demo = { ...p, frames: compactFrames(p.frames) };
  }
  return demo;
}

export async function allPacks(): Promise<SkillPack[]> {
  let stored: SkillPack[] = [];
  try {
    stored = await listPacks();
  } catch (e) {
    console.warn('[mimic] IndexedDB unavailable', e);
  }
  return [...stored, demoPack()];
}

export async function activePack(): Promise<SkillPack> {
  const id = getActivePackId();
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

export function chooseActive(id: string): void {
  setActivePackId(id);
  window.dispatchEvent(new CustomEvent('mimic:active-pack'));
}
