import { PackError } from '../core/skillpack';
import { activePack, allPacks, chooseActive, demoPack, importPack, isBuiltIn } from '../packs';
import { hasAngleSteps } from '../core/skillpack';
import type { SkillPack } from '../core/types';
import { deletePack, listMediaIds } from '../store/db';
import { exportPack } from '../store/packFile';
import { downloadBlob, fmtTime, h, toast } from '../ui/dom';
import { ensureSampleClass } from '../demo';

const PIPELINE_SVG = `
<svg viewBox="0 0 920 250" class="schematic" role="img" aria-label="Pipeline: expert video to landmarks to steps, webcam matched by DTW, scores to rep log">
  <defs>
    <marker id="arr" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
      <path d="M0 1 L9 5 L0 9" fill="none" stroke="#e7f0fa" stroke-width="1.2"/>
    </marker>
  </defs>
  <g font-family="IBM Plex Mono, monospace" font-size="10.5" fill="#a9c3dd">
    <!-- row 1: expert -->
    <text x="8" y="22" fill="#5fd0ff" letter-spacing="1.5">A · EXPERT (ONCE)</text>
    <rect x="8" y="34" width="150" height="62" fill="none" stroke="#e7f0fa" stroke-opacity=".8"/>
    <text x="20" y="58" fill="#e7f0fa" font-size="12">TUTORIAL VIDEO</text>
    <text x="20" y="78">.mp4 · .webm · .mov</text>
    <line x1="158" y1="65" x2="228" y2="65" stroke="#e7f0fa" marker-end="url(#arr)"/>
    <text x="166" y="58" font-size="9">15 fps</text>
    <rect x="230" y="34" width="170" height="62" fill="none" stroke="#e7f0fa" stroke-opacity=".8"/>
    <text x="242" y="58" fill="#e7f0fa" font-size="12">MEDIAPIPE HANDS</text>
    <text x="242" y="78">21 pts × xyz × 2 hands</text>
    <line x1="400" y1="65" x2="470" y2="65" stroke="#e7f0fa" marker-end="url(#arr)"/>
    <rect x="472" y="34" width="180" height="62" fill="none" stroke="#e7f0fa" stroke-opacity=".8"/>
    <text x="484" y="58" fill="#e7f0fa" font-size="12">STEP SPLITTER</text>
    <text x="484" y="78">pauses · count · marks · cuts</text>
    <line x1="652" y1="65" x2="722" y2="65" stroke="#e7f0fa" marker-end="url(#arr)"/>
    <rect x="724" y="34" width="186" height="62" fill="none" stroke="#5fd0ff"/>
    <text x="736" y="58" fill="#5fd0ff" font-size="12">SKILL PACK</text>
    <text x="736" y="78">landmarks + steps + video</text>
    <!-- drop to coach -->
    <line x1="817" y1="96" x2="817" y2="150" stroke="#5fd0ff" stroke-dasharray="3 3" marker-end="url(#arr)"/>
    <!-- row 2: learner -->
    <text x="8" y="140" fill="#ffc15e" letter-spacing="1.5">B · LEARNER (EVERY REP)</text>
    <rect x="8" y="152" width="150" height="62" fill="none" stroke="#e7f0fa" stroke-opacity=".8"/>
    <text x="20" y="176" fill="#e7f0fa" font-size="12">WEBCAM</text>
    <text x="20" y="196">target 30 fps</text>
    <line x1="158" y1="183" x2="228" y2="183" stroke="#e7f0fa" marker-end="url(#arr)"/>
    <rect x="230" y="152" width="170" height="62" fill="none" stroke="#e7f0fa" stroke-opacity=".8"/>
    <text x="242" y="176" fill="#e7f0fa" font-size="12">HANDS + 1€ FILTER</text>
    <text x="242" y="196">pose features, 155-d</text>
    <line x1="400" y1="183" x2="470" y2="183" stroke="#e7f0fa" marker-end="url(#arr)"/>
    <rect x="472" y="152" width="180" height="62" fill="none" stroke="#e7f0fa" stroke-opacity=".8"/>
    <text x="484" y="176" fill="#e7f0fa" font-size="12">STREAMING DTW</text>
    <text x="484" y="196">O(M) per frame · open end</text>
    <line x1="722" y1="183" x2="654" y2="183" stroke="#5fd0ff" marker-end="url(#arr)"/>
    <rect x="724" y="152" width="186" height="62" fill="none" stroke="#e7f0fa" stroke-opacity=".8"/>
    <text x="736" y="176" fill="#e7f0fa" font-size="12">CURRENT STEP</text>
    <text x="736" y="196">expert frames 0…M</text>
    <line x1="562" y1="214" x2="562" y2="240" stroke="#ffc15e"/>
    <text x="572" y="238" fill="#ffc15e">→ ghost hands · match % · spoken tip · rep log</text>
    <!-- dimension along the top -->
    <line x1="8" y1="8" x2="910" y2="8" stroke="#6f90b2" stroke-width=".8"/>
    <line x1="8" y1="4" x2="8" y2="12" stroke="#6f90b2"/><line x1="910" y1="4" x2="910" y2="12" stroke="#6f90b2"/>
  </g>
</svg>`;

export async function mount(root: HTMLElement): Promise<() => void> {
  const tableBody = h('tbody');
  const fileIn = h('input', { type: 'file', accept: 'application/json,.json,application/zip,.zip', hidden: true });

  async function exportOne(p: SkillPack, btn: HTMLButtonElement): Promise<void> {
    btn.disabled = true;
    try {
      const x = await exportPack(p);
      downloadBlob(x.name, x.blob);
      if (x.withVideo) toast(`Exported “${p.name}” with its video (${(x.blob.size / 1048576).toFixed(1)} MB zip).`);
    } catch (e) {
      toast(`Could not export: ${(e as Error).message}`, 'err', 6000);
    } finally {
      btn.disabled = false;
    }
  }

  async function render(): Promise<void> {
    const [packs, active, kept] = await Promise.all([allPacks(), activePack(), listMediaIds().catch(() => [] as string[])]);
    const withVideo = new Set(kept);
    tableBody.replaceChildren(
      ...packs.map((p, i) => {
        const isDemo = isBuiltIn(p.id);
        const on = p.id === active.id;
        return h(
          'tr',
          { class: on ? 'on' : '' },
          h('td', { class: 'n mono dim' }, String(i + 1).padStart(2, '0')),
          h(
            'td',
            {},
            h('div', {}, p.name),
            h(
              'div',
              { class: 'muted', style: 'font-size:12px' },
              isDemo ? (hasAngleSteps(p) ? 'built-in · object angle (rod detector)' : 'built-in · synthetic landmarks') : p.source.fileName,
              p.source.mediaId && withVideo.has(p.source.mediaId) ? h('span', { class: 'chip home-video', title: 'The tutorial video is kept with this pack: the coach shows it, and Export makes a .zip with it' }, 'VIDEO') : null,
            ),
          ),
          h('td', { class: 'n' }, String(p.steps.length)),
          h('td', { class: 'n' }, p.frames.length ? fmtTime(p.source.durationSec) : '—'),
          h('td', { class: 'n' }, p.frames.length ? String(p.frames.length) : '—'),
          h('td', { class: 'mono dim', style: 'font-size:11px' }, hasAngleSteps(p) ? 'ANGLE' : p.source.view.toUpperCase()),
          h(
            'td',
            {},
            h(
              'div',
              { class: 'row', style: 'justify-content:flex-end' },
              on
                ? h('span', { class: 'label', style: 'color:var(--expert)' }, 'Active')
                : h('button', { class: 'btn small', onclick: () => (chooseActive(p.id), void render()) }, 'Use'),
              h('a', { class: 'btn small', href: '#/coach', onclick: () => chooseActive(p.id) }, 'Coach'),
              h('a', { class: 'btn small', href: `#/edit?id=${encodeURIComponent(p.id)}` }, 'Edit'),
              h(
                'button',
                {
                  class: 'btn small',
                  title: p.source.mediaId && withVideo.has(p.source.mediaId) ? 'Download the pack and its video as a .zip' : 'Download the pack as .mimic.json',
                  onclick: (e: Event) => void exportOne(p, e.currentTarget as HTMLButtonElement),
                },
                'Export',
              ),
              isDemo
                ? null
                : h(
                    'button',
                    {
                      class: 'btn small danger',
                      onclick: async () => {
                        if (!confirm(`Delete “${p.name}”? Reps recorded against it stay in the log.`)) return;
                        await deletePack(p.id);
                        if (on) chooseActive(demoPack().id);
                        void render();
                      },
                    },
                    'Delete',
                  ),
            ),
          ),
        );
      }),
    );
  }

  fileIn.addEventListener('change', async () => {
    const f = fileIn.files?.[0];
    fileIn.value = '';
    if (!f) return;
    try {
      const { pack, withVideo } = await importPack(f);
      chooseActive(pack.id);
      toast(`Imported “${pack.name}” (${pack.steps.length} steps${withVideo ? ', with its video' : ''}).`);
      void render();
    } catch (e) {
      toast(e instanceof PackError ? e.message : `Could not read that file: ${(e as Error).message}`, 'err', 6000);
    }
  });

  root.append(
    h('h1', { class: 'sheet-title' }, h('span', { class: 'no' }, 'SHEET 01'), 'Skill transfer apparatus'),
    h(
      'p',
      { class: 'lede' },
      'Mimic learns a hand skill from one expert video and coaches you through it on your webcam or phone: ghost hands to follow, a match score for every step and a short spoken tip when you drift. Built-in skills: the square knot (hand pose) and a rod bend to 45° and 90° (object angle).',
    ),
    h(
      'div',
      { class: 'row home-demo' },
      h('span', { class: 'label' }, 'NO CAMERA? ▸'),
      h('button', { class: 'btn primary', onclick: (e: Event) => void startDemo(e.currentTarget as HTMLButtonElement) }, '▶ 60-second demo'),
      h('span', { class: 'dim', style: 'font-size:12px' }, 'A simulated learner ties the knot and goes wrong; the coach names each mistake, points at the fix, and the learner gets it right. Then the rod bend. A sample class fills the instructor sheet.'),
      h('span', { style: 'flex:1' }),
      h('button', { class: 'linkish', onclick: () => void import('../ui/onboarding').then((m) => m.openOnboarding()) }, 'Show the intro again'),
    ),
    h(
      'div',
      { class: 'home-grid' },
      h(
        'section',
        { class: 'frame' },
        h('div', { class: 'frame-head' }, h('span', { class: 'label' }, 'FIG. 1 — ', h('b', {}, 'Signal path')), h('span', { class: 'label' }, 'not to scale')),
        h('div', { html: PIPELINE_SVG }),
      ),
      h(
        'section',
        { class: 'frame' },
        h('div', { class: 'frame-head' }, h('span', { class: 'label' }, 'PROCEDURE')),
        h(
          'ol',
          { class: 'procedure' },
          h(
            'li',
            {},
            h('div', {}, h('b', {}, 'Extract'), h('p', {}, 'Turn an expert tutorial into a skill pack. Short, well-lit videos with both hands in view work best.')),
            h('div', {}, h('a', { class: 'btn small', href: '#/extract' }, 'Open sheet 02')),
          ),
          h(
            'li',
            {},
            h('div', {}, h('b', {}, 'Coach'), h('p', {}, 'Follow the cyan ghost hands; each step is scored as you finish it. No video yet? The built-in synthetic pack and demo learner work without one.')),
            h('div', {}, h('a', { class: 'btn small primary', href: '#/coach' }, 'Start coaching')),
          ),
          h(
            'li',
            {},
            h('div', {}, h('b', {}, 'Review'), h('p', {}, 'See whether you are improving. Reps are saved only if you tick the consent box on the coach sheet, and only in this browser.')),
            h('div', {}, h('a', { class: 'btn small', href: '#/history' }, 'Open rep log')),
          ),
          h(
            'li',
            {},
            h('div', {}, h('b', {}, 'Teach'), h('p', {}, 'Instructors: tune a pack’s steps and tolerances, see which step the class fails most, replay any rep, export CSV or a LeRobot dataset.')),
            h('div', {}, h('a', { class: 'btn small', href: '#/instructor' }, 'Instructor view')),
          ),
        ),
      ),
    ),
    h(
      'section',
      { style: 'margin-top:26px' },
      h('h2', { class: 'part' }, h('span', { class: 'tag' }, 'SCHEDULE A'), 'Skill packs'),
      h(
        'table',
        { class: 'spec' },
        h(
          'thead',
          {},
          h(
            'tr',
            {},
            h('th', { class: 'n' }, 'No.'),
            h('th', {}, 'Name / source'),
            h('th', { class: 'n' }, 'Steps'),
            h('th', { class: 'n' }, 'Length'),
            h('th', { class: 'n' }, 'Frames'),
            h('th', {}, 'View'),
            h('th', {}, ''),
          ),
        ),
        tableBody,
      ),
      h(
        'div',
        { class: 'row', style: 'margin-top:12px' },
        h('button', { class: 'btn', title: 'A .mimic.json, or a .mimic.zip with the video', onclick: () => fileIn.click() }, 'Import skill pack'),
        h('a', { class: 'btn', href: '#/extract' }, 'Extract a new one'),
        fileIn,
      ),
    ),
  );
  await render();
  const onActive = () => void render();
  window.addEventListener('mimic:active-pack', onActive);
  return () => window.removeEventListener('mimic:active-pack', onActive);
}

async function startDemo(btn: HTMLButtonElement): Promise<void> {
  btn.disabled = true;
  btn.textContent = 'Loading…';
  try {
    const r = await ensureSampleClass();
    if (r.added) toast(`Sample class loaded: ${r.reps} simulated reps.`);
  } catch {
    /* storage unavailable: the demo still runs */
  }
  chooseActive(demoPack().id);
  location.hash = '#/coach?demo=tour';
}


