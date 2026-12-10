/**
 * SHEET 06 — Instructor view. Every learner on this device: reps, scores per step, the step
 * the class fails most, replay of any rep with the expert ghost, and CSV export.
 */
import { anchorOf, placeGhost, sharedSides, smoothAnchor, type Anchor } from '../core/ghost';
import { FAIL_BELOW, learnerKey, repsToCsv, summarize, type LearnerStat, type Summary } from '../core/instructor';
import { generateSampleData } from '../core/sampleData';
import { mirrorPack, packAspect } from '../core/skillpack';
import type { Rep, SkillPack } from '../core/types';
import { allPacks, demoPack, ROD_PACK } from '../packs';
import { clearSampleData, getPrefs, listReps, saveSampleData } from '../store/db';
import { download, fmtPct, h, scoreColor, segButtons, toast } from '../ui/dom';
import { COLORS, drawGrid, drawHand, drawRulers, fitCanvas, tag } from '../ui/draw';
import { drawBend } from '../ui/drawAngle';
import { rampColor, rampInk, rampLegend } from '../ui/ramp';

const ALL = '*';
const SVGNS = 'http://www.w3.org/2000/svg';

function signed(x: number): string {
  return `${x >= 0 ? '+' : '−'}${Math.abs(x).toFixed(1)}`;
}

function sparkline(values: readonly number[]): SVGSVGElement {
  const W = 96;
  const H = 24;
  const svg = document.createElementNS(SVGNS, 'svg');
  svg.setAttribute('viewBox', `0 0 ${W} ${H}`);
  svg.setAttribute('class', 'in-spark');
  svg.setAttribute('aria-hidden', 'true');
  const n = values.length;
  const x = (i: number) => (n <= 1 ? W / 2 : 3 + (i / (n - 1)) * (W - 6));
  const y = (v: number) => H - 3 - (Math.max(0, Math.min(100, v)) / 100) * (H - 6);
  const base = document.createElementNS(SVGNS, 'line');
  for (const [k, v] of Object.entries({ x1: 0, x2: W, y1: y(FAIL_BELOW), y2: y(FAIL_BELOW), class: 'ref' })) base.setAttribute(k, String(v));
  svg.append(base);
  if (n > 1) {
    const pl = document.createElementNS(SVGNS, 'polyline');
    pl.setAttribute('points', values.map((v, i) => `${x(i).toFixed(1)},${y(v).toFixed(1)}`).join(' '));
    svg.append(pl);
  }
  const dot = document.createElementNS(SVGNS, 'circle');
  for (const [k, v] of Object.entries({ cx: x(n - 1), cy: y(values[n - 1] ?? 0), r: 2.6 })) dot.setAttribute(k, String(v));
  svg.append(dot);
  return svg;
}

export async function mount(root: HTMLElement): Promise<() => void> {
  let packs = await allPacks();
  let all: Rep[] = [];
  let skillId = '';
  let learnerId = ALL;
  let showSample = true;
  let replayCleanup: (() => void) | null = null;

  const skillSel = h('select', { 'aria-label': 'Skill' });
  const learnerSel = h('select', { 'aria-label': 'Learner' });
  const sampleChk = h('input', { type: 'checkbox', checked: true });
  const sampleLabel = h('label', { class: 'check' }, sampleChk, h('span', {}, 'Include sample class'));
  const csvBtn = h('button', { class: 'btn' }, 'Export CSV');
  const sampleBtn = h('button', { class: 'btn' }, 'Load sample class');
  const body = h('div');

  root.append(
    h('h1', { class: 'sheet-title' }, h('span', { class: 'no' }, 'SHEET 06'), 'Instructor view'),
    h('p', { class: 'lede' }, 'Everyone who has practised on this device: how each learner is progressing, which step the class fails most, and a replay of any rep against the expert ghost.'),
    h(
      'div',
      { class: 'row in-filters' },
      h('label', { class: 'field', style: 'width:min(320px,100%)' }, h('span', { class: 'label' }, 'Skill'), skillSel),
      h('label', { class: 'field', style: 'width:min(240px,100%)' }, h('span', { class: 'label' }, 'Learner'), learnerSel),
      sampleLabel,
      h('span', { style: 'flex:1' }),
      sampleBtn,
      csvBtn,
    ),
    body,
  );

  // ---------------------------------------------------------------- data + filters
  async function load(): Promise<void> {
    packs = await allPacks();
    all = (await listReps().catch(() => [] as Rep[])).filter((r) => Number.isFinite(r.total));
    const hasSample = all.some((r) => r.sample);
    sampleLabel.hidden = !hasSample;
    sampleBtn.textContent = hasSample ? 'Remove sample class' : 'Load sample class';
    fillSkills();
  }

  function visible(): Rep[] {
    return all.filter((r) => showSample || !r.sample);
  }

  function fillSkills(): void {
    const reps = visible();
    const names = new Map<string, string>();
    for (const p of packs) names.set(p.id, p.name);
    const counts = new Map<string, number>();
    for (const r of reps) {
      counts.set(r.skillId, (counts.get(r.skillId) ?? 0) + 1);
      if (!names.has(r.skillId)) names.set(r.skillId, `${r.skillName} (deleted pack)`);
    }
    const ids = [...names.keys()].sort((a, b) => (counts.get(b) ?? 0) - (counts.get(a) ?? 0));
    if (!skillId || !names.has(skillId)) skillId = ids[0] ?? '';
    skillSel.replaceChildren(...ids.map((id) => h('option', { value: id, selected: id === skillId }, `${names.get(id)} · ${counts.get(id) ?? 0} reps`)));
    fillLearners();
  }

  function fillLearners(): void {
    const reps = visible().filter((r) => r.skillId === skillId);
    const names = new Map<string, string>();
    for (const r of reps) names.set(learnerKey(r), r.learnerName ?? 'You');
    if (learnerId !== ALL && !names.has(learnerId)) learnerId = ALL;
    learnerSel.replaceChildren(
      h('option', { value: ALL, selected: learnerId === ALL }, `All learners · ${names.size}`),
      ...[...names].sort((a, b) => a[1].localeCompare(b[1])).map(([id, name]) => h('option', { value: id, selected: id === learnerId }, name)),
    );
    render();
  }

  skillSel.addEventListener('change', () => {
    skillId = skillSel.value;
    learnerId = ALL;
    fillLearners();
  });
  learnerSel.addEventListener('change', () => {
    learnerId = learnerSel.value;
    render();
  });
  sampleChk.addEventListener('change', () => {
    showSample = sampleChk.checked;
    fillSkills();
  });

  sampleBtn.addEventListener('click', async () => {
    sampleBtn.disabled = true;
    try {
      if (all.some((r) => r.sample)) {
        await clearSampleData();
        toast('Sample class removed.');
      } else {
        sampleBtn.textContent = 'Generating…';
        await new Promise((r) => setTimeout(r, 30));
        const d = generateSampleData(demoPack(), ROD_PACK);
        await saveSampleData(d.learners, d.reps);
        showSample = sampleChk.checked = true;
        toast(`Loaded ${d.reps.length} sample reps from ${d.learners.length} simulated learners.`);
      }
      await load();
    } catch (e) {
      toast(`Could not update sample data: ${(e as Error).message}`, 'err');
    } finally {
      sampleBtn.disabled = false;
    }
  });

  csvBtn.addEventListener('click', () => {
    const reps = filtered();
    if (!reps.length) return toast('No reps to export.', 'err');
    const who = learnerId === ALL ? 'all' : (reps[0].learnerName ?? 'learner').replace(/[^\w-]+/g, '_');
    // BOM so spreadsheet apps read UTF-8 names (Chloé) correctly
    download(`mimic-${skillId}-${who}.csv`, '\ufeff' + repsToCsv(reps), 'text/csv;charset=utf-8');
    toast(`Exported ${reps.length} reps.`);
  });

  function filtered(): Rep[] {
    return visible().filter((r) => r.skillId === skillId && (learnerId === ALL || learnerKey(r) === learnerId));
  }

  // ---------------------------------------------------------------- render
  function render(): void {
    const pack = packs.find((p) => p.id === skillId);
    const reps = filtered();
    csvBtn.disabled = !reps.length;
    body.replaceChildren();
    if (!reps.length) {
      body.append(
        h(
          'section',
          { class: 'frame hi-empty' },
          h('div', { class: 'label' }, 'NO REPS YET'),
          h('p', {}, 'Learners appear here after they do a rep on the coach sheet with “Save my reps” ticked. To see what this sheet looks like with a class, load the sample class: five simulated learners run through the real coach.'),
          h('div', { class: 'row' }, h('a', { class: 'btn primary', href: '#/coach' }, 'Go to coach'), h('button', { class: 'btn', onclick: () => sampleBtn.click() }, 'Load sample class')),
        ),
      );
      return;
    }
    const sum = summarize(reps, pack?.steps.map((s) => s.label));
    if (reps.some((r) => r.sample)) body.append(h('div', { class: 'note', style: 'margin-bottom:16px' }, 'Includes the SAMPLE CLASS: simulated learners generated by running synthetic hand motion through the coach. Untick “Include sample class” to hide them.'));
    body.append(tiles(sum), insight(sum), h('div', { class: 'in-grid' }, failChart(sum), learnerTable(sum)), matrix(sum), repTable(reps, sum), exportPanel());
  }

  function tile(k: string, v: string, unit: string, note?: string, color?: string): HTMLElement {
    return h('div', { class: 'hi-tile' }, h('div', { class: 'label' }, k), h('div', { class: 'hi-tile-v num', style: color ? `color:${color}` : '' }, v, h('span', { class: 'hi-unit' }, unit)), note ? h('div', { class: 'muted', style: 'font-size:11px' }, note) : null);
  }

  function tiles(s: Summary): HTMLElement {
    const mf = s.mostFailed >= 0 ? s.steps[s.mostFailed] : null;
    return h(
      'div',
      { class: 'hi-tiles' },
      tile('Learners', String(s.learners.length), '', s.learners.filter((l) => l.sample).length ? `${s.learners.filter((l) => l.sample).length} simulated` : undefined),
      tile('Reps', String(s.reps), '', `${Math.round(s.completionRate * 100)} % reached the end`),
      tile('Mean rep total', fmtPct(s.meanTotal), '%', undefined, scoreColor(s.meanTotal)),
      mf ? tile('Most-failed step', `S${mf.index + 1}`, `${Math.round(mf.failRate * 100)} % fail`, mf.label, 'var(--attn)') : tile('Most-failed step', '—', '', 'no failures yet'),
    );
  }

  function insight(s: Summary): HTMLElement {
    if (s.mostFailed < 0) return h('p', { class: 'in-insight' }, 'No step has failed yet: every attempt finished at or above ', h('b', {}, `${FAIL_BELOW} %`), '.');
    const mf = s.steps[s.mostFailed];
    const who = s.learners.filter((l) => l.weakest === mf.index).map((l) => l.name);
    return h(
      'p',
      { class: 'in-insight' },
      h('span', { class: 'label' }, 'FINDING ▸ '),
      `Step ${mf.index + 1}, “${mf.label}”, failed in ${mf.fails} of ${mf.attempts} attempts (timed out, skipped or below ${FAIL_BELOW} %). Mean score ${fmtPct(mf.meanScore)} %.`,
      who.length ? ` It is the weakest step for ${who.join(', ').replace(/\.$/, '')}.` : '',
      ' Replay one of those reps below to see what goes wrong.',
    );
  }

  function failChart(s: Summary): HTMLElement {
    // round the scale up to a multiple of 20 % so the ticks (0, half, full) read as whole numbers
    const max = Math.min(1, Math.max(0.2, Math.ceil(Math.max(...s.steps.map((x) => x.failRate)) * 5) / 5));
    return h(
      'section',
      { class: 'frame' },
      h('div', { class: 'frame-head' }, h('span', { class: 'label' }, 'FIG. 6 — ', h('b', {}, 'Fail rate by step')), h('span', { class: 'muted', style: 'font-size:11px' }, `timed out, skipped or < ${FAIL_BELOW} %`)),
      h(
        'div',
        { class: 'in-bars', role: 'table', 'aria-label': 'Fail rate by step' },
        ...s.steps.map((st) => {
          const hot = st.index === s.mostFailed;
          return h(
            'div',
            { class: `in-bar ${hot ? 'hot' : ''}`, role: 'row', title: `${st.fails} of ${st.attempts} attempts failed · mean ${fmtPct(st.meanScore)} %` },
            h('span', { class: 'mono dim', role: 'cell' }, String(st.index + 1).padStart(2, '0')),
            h('span', { class: 'in-bar-label', role: 'cell' }, h('span', {}, st.label), hot ? h('span', { class: 'chip warn' }, 'MOST FAILED') : null),
            h('span', { class: 'in-bar-track', role: 'cell' }, h('i', { style: `width:${(st.failRate / max) * 100}%` })),
            h('span', { class: 'num', role: 'cell' }, st.attempts ? `${Math.round(st.failRate * 100)} %` : '—'),
            h('span', { class: 'mono dim', role: 'cell', style: 'font-size:11px' }, `${st.fails}/${st.attempts}`),
          );
        }),
        // scale: a dimension line under the bars, in fail-rate percent
        h(
          'div',
          { class: 'in-bar in-bar-axis', 'aria-hidden': 'true' },
          h('span'),
          h('span'),
          h('span', { class: 'in-axis' }, ...[0, 0.5, 1].map((k) => h('span', { style: `left:${k * 100}%` }, `${Math.round(k * max * 100)}`))),
          h('span', { class: 'mono dim', style: 'font-size:10px;text-align:right' }, '%'),
          h('span'),
        ),
      ),
    );
  }

  function learnerTable(s: Summary): HTMLElement {
    const row = (l: LearnerStat) => {
      const tr = h(
        'tr',
        { class: l.id === learnerId ? 'on' : '', tabindex: 0, title: 'Show only this learner' },
        h('td', {}, l.name, l.sample ? h('span', { class: 'mono dim', style: 'font-size:10px;margin-left:6px' }, 'SAMPLE') : null),
        h('td', { class: 'n' }, String(l.reps)),
        h('td', { class: 'n', style: `color:${scoreColor(l.best)}` }, fmtPct(l.best)),
        h('td', { class: 'n', style: `color:${scoreColor(l.recent)}` }, fmtPct(l.recent)),
        h('td', { class: 'n', style: `color:${l.reps < 2 ? 'var(--ink-4)' : l.trend >= 0 ? 'var(--good)' : 'var(--bad)'}` }, l.reps < 2 ? '—' : signed(l.trend)),
        h('td', {}, sparkline(l.totals)),
        h('td', { class: 'n mono', title: l.weakest >= 0 ? s.steps[l.weakest]?.label : '' }, l.weakest >= 0 ? `S${l.weakest + 1}` : '—'),
        h('td', { class: 'mono dim', style: 'font-size:11px' }, l.handed ? l.handed.toUpperCase() : '—'),
      );
      const pick = () => {
        learnerId = learnerId === l.id ? ALL : l.id;
        learnerSel.value = learnerId;
        render();
      };
      tr.addEventListener('click', pick);
      tr.addEventListener('keydown', (e) => (e.key === 'Enter' || e.key === ' ') && (e.preventDefault(), pick()));
      return tr;
    };
    return h(
      'section',
      { class: 'frame' },
      h('div', { class: 'frame-head' }, h('span', { class: 'label' }, 'SCHEDULE E — ', h('b', {}, 'Learners')), h('span', { class: 'muted', style: 'font-size:11px' }, 'click a row to filter')),
      h(
        'table',
        { class: 'spec in-learners' },
        h('thead', {}, h('tr', {}, h('th', {}, 'Learner'), h('th', { class: 'n' }, 'Reps'), h('th', { class: 'n' }, 'Best'), h('th', { class: 'n', title: 'Mean of the last 3 reps' }, 'Last 3'), h('th', { class: 'n', title: 'Later half of reps minus earlier half' }, 'Trend'), h('th', {}, 'Totals'), h('th', { class: 'n' }, 'Weakest'), h('th', {}, 'Hands'))),
        h('tbody', {}, ...s.learners.map(row)),
      ),
    );
  }

  function matrix(s: Summary): HTMLElement {
    const cols = s.steps.length;
    const grid = h('div', { class: 'in-matrix', style: `grid-template-columns: minmax(110px, 160px) repeat(${cols}, minmax(44px, 1fr))` });
    grid.append(h('div'), ...s.steps.map((st) => h('div', { class: `in-mhead mono ${st.index === s.mostFailed ? 'hot' : ''}`, title: st.label }, `S${st.index + 1}`)));
    for (const l of s.learners) {
      grid.append(h('div', { class: 'in-mname' }, l.name));
      l.stepMeans.forEach((m, i) => {
        const ok = Number.isFinite(m);
        grid.append(
          h(
            'div',
            { class: `in-mcell num ${ok ? '' : 'none'} ${i === s.mostFailed ? 'hot' : ''}`, style: ok ? `background:${rampColor(m)};color:${rampInk(m)}` : '', title: `${l.name} · ${s.steps[i].label}: ${ok ? `${fmtPct(m)} % mean` : 'not reached'}` },
            ok ? fmtPct(m) : '—',
          ),
        );
      });
    }
    return h(
      'section',
      { class: 'frame', style: 'margin-top:22px' },
      h('div', { class: 'frame-head' }, h('span', { class: 'label' }, 'FIG. 7 — ', h('b', {}, 'Mean step score, learner × step')), rampLegend()),
      grid,
    );
  }

  // ---------------------------------------------------------------- robot dataset export
  function exportPanel(): HTMLElement {
    const allSkills = h('input', { type: 'checkbox' });
    const pseudo = h('input', { type: 'checkbox', checked: true });
    const completedOnly = h('input', { type: 'checkbox' });
    const summary = h('div', { class: 'mono dim in-export-sum' }, '');
    const btn = h('button', { class: 'btn primary' }, 'Download dataset (.zip)');
    const everyBtn = h('button', { class: 'btn' }, 'Download every rep');
    const tree = h('pre', { class: 'in-tree mono' }, '');
    // a rep needs at least one landmark frame to be an episode
    const every = () => visible().filter((r) => r.frames.length >= 1);
    const pick = () => every().filter((r) => (allSkills.checked || r.skillId === skillId) && (learnerId === ALL || learnerKey(r) === learnerId) && (!completedOnly.checked || r.completed));
    const update = () => {
      const reps = pick();
      const n0 = every().length;
      everyBtn.textContent = `Download every rep (${n0})`;
      everyBtn.disabled = !n0;
      everyBtn.title = 'All skills and learners, finished or not, ignoring the filters above';
      const frames = reps.reduce((a, r) => a + Math.floor((r.frames[r.frames.length - 1].t - r.frames[0].t) * 15) + 1, 0);
      const tasks = new Set(reps.map((r) => r.skillId)).size;
      const synth = reps.filter((r) => r.sample || r.source === 'demo').length;
      summary.textContent = `${reps.length} EPISODES · ${frames} FRAMES @ 15 FPS · ${tasks} TASK${tasks === 1 ? '' : 'S'}${synth ? ` · ${synth} SYNTHETIC` : ''}`;
      btn.disabled = !reps.length;
      const n = Math.min(reps.length, 3);
      tree.textContent = [
        'mimic-dataset/',
        '├─ README.md                 dataset card',
        '├─ meta/',
        '│  ├─ info.json              features · fps · paths',
        '│  ├─ tasks.jsonl            one task per skill',
        '│  ├─ episodes.jsonl         per rep: success, learner, scores',
        '│  ├─ episodes_stats.jsonl',
        '│  ├─ stats.json',
        '│  └─ steps.json             step labels per task',
        '└─ data/chunk-000/',
        ...Array.from({ length: n }, (_, i) => `   ${i === n - 1 && reps.length <= n ? '└' : '├'}─ episode_${String(i).padStart(6, '0')}.parquet`),
        ...(reps.length > n ? [`   └─ … ${reps.length - n} more`] : []),
      ].join('\n');
    };
    for (const c of [allSkills, pseudo, completedOnly]) c.addEventListener('change', update);
    const exportZip = async (button: HTMLButtonElement, reps: Rep[], name: string, fileTag: string) => {
      const label = button.textContent;
      btn.disabled = everyBtn.disabled = true;
      button.textContent = 'Building…';
      await new Promise((r) => setTimeout(r, 20));
      try {
        const [{ buildDataset, zipDataset }, { validateDataset }] = await Promise.all([import('../core/dataset'), import('../core/datasetValidate')]);
        const d = buildDataset(reps, { name, packs: new Map(packs.map((p) => [p.id, p])), pseudonymize: pseudo.checked, appVersion: '0.2.0' });
        button.textContent = 'Checking…';
        // the same checks as `npm run validate:dataset`: never hand out a dataset that fails them
        const report = await validateDataset(new Map(d.files.map((f) => [f.path, f.data])));
        if (!report.ok) {
          const e = report.errors[0];
          toast(`Export stopped: the dataset failed validation (${report.errors.length} error${report.errors.length === 1 ? '' : 's'}; first: ${e.path} ${e.message}).`, 'err');
          return;
        }
        const zip = zipDataset(d.files, 'mimic-dataset');
        const url = URL.createObjectURL(new Blob([zip as BlobPart], { type: 'application/zip' }));
        const a = h('a', { href: url, download: `mimic-lerobot-${fileTag}.zip` });
        document.body.append(a);
        a.click();
        a.remove();
        setTimeout(() => URL.revokeObjectURL(url), 2000);
        toast(
          `Dataset: ${d.episodes} episodes (${d.successes} success, ${d.episodes - d.successes} fail), ${d.frames} frames, ${(zip.byteLength / 1024).toFixed(0)} KB. Validated.${d.skipped ? ` ${d.skipped} rep${d.skipped === 1 ? '' : 's'} without frames left out.` : ''}`,
        );
      } catch (e) {
        toast(`Export failed: ${(e as Error).message}`, 'err');
      } finally {
        button.textContent = label;
        update();
      }
    };
    btn.addEventListener('click', () => {
      const name = allSkills.checked ? 'Mimic hand demonstrations' : `Mimic hand demonstrations: ${packs.find((p) => p.id === skillId)?.name ?? skillId}`;
      void exportZip(btn, pick(), name, allSkills.checked ? 'all' : skillId);
    });
    everyBtn.addEventListener('click', () => void exportZip(everyBtn, every(), 'Mimic hand demonstrations: every rep', 'every-rep'));
    update();
    return h(
      'section',
      { style: 'margin-top:28px' },
      h('h2', { class: 'part' }, h('span', { class: 'tag' }, 'SCHEDULE G'), 'Robot learning dataset'),
      h(
        'div',
        { class: 'in-export' },
        h(
          'div',
          { class: 'stack' },
          h('p', { class: 'dim', style: 'margin:0;max-width:60ch' }, 'The reps above as a LeRobot v2.1 dataset: one Parquet file per rep with both hands’ 21 landmarks (128-d state), step labels, step scores and success / fail at 15 fps, plus info/episodes/tasks/stats and a Hugging Face dataset card. Every export is validated before it downloads (docs/dataset-schema.md). Built in this browser; nothing is uploaded.'),
          h('label', { class: 'check' }, allSkills, h('span', {}, 'All skills (not just the one selected)')),
          h('label', { class: 'check' }, completedOnly, h('span', {}, 'Only reps that reached the end')),
          h('label', { class: 'check' }, pseudo, h('span', {}, 'Pseudonymise learners (learner_01, …)')),
          summary,
          h('div', { class: 'row' }, btn, everyBtn),
        ),
        tree,
      ),
    );
  }

  function repTable(reps: Rep[], s: Summary): HTMLElement {
    const rows = [...reps].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    const LIMIT = 40;
    const tbody = h('tbody');
    const fill = (n: number) =>
      tbody.replaceChildren(
        ...rows.slice(0, n).map((r) =>
          h(
            'tr',
            {},
            h('td', {}, new Date(r.createdAt).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })),
            h('td', {}, r.learnerName ?? 'You'),
            h('td', { class: 'mono dim', style: 'font-size:11px' }, `${r.source.toUpperCase()}${r.handed === 'left' ? ' · L' : ''}${r.completed ? '' : ' · UNFINISHED'}`),
            ...s.steps.map((_, i) => {
              const st = r.steps.find((x) => x.index === i);
              return h('td', { class: `n ${i === s.mostFailed ? 'in-hotcol' : ''}`, style: st ? `color:${scoreColor(st.score)}` : '' }, st ? `${fmtPct(st.score)}${st.completed ? '' : '*'}` : '—');
            }),
            h('td', { class: 'n', style: `color:${scoreColor(r.total)};font-weight:500` }, fmtPct(r.total)),
            h('td', {}, h('button', { class: 'btn small', disabled: !r.frames.length, title: r.frames.length ? 'Replay with the expert ghost' : 'No frames recorded for this rep', onclick: () => openReplay(r) }, 'Replay')),
          ),
        ),
      );
    fill(LIMIT);
    const more = rows.length > LIMIT ? h('button', { class: 'btn small', onclick: () => (fill(rows.length), more?.remove()) }, `Show all ${rows.length}`) : null;
    return h(
      'section',
      { style: 'margin-top:24px' },
      h('h2', { class: 'part' }, h('span', { class: 'tag' }, 'SCHEDULE F'), 'Reps'),
      h(
        'div',
        { class: 'hi-table-wrap' },
        h(
          'table',
          { class: 'spec' },
          h('thead', {}, h('tr', {}, h('th', {}, 'When'), h('th', {}, 'Learner'), h('th', {}, 'Source'), ...s.steps.map((st) => h('th', { class: `n ${st.index === s.mostFailed ? 'in-hotcol' : ''}`, title: st.label }, `S${st.index + 1}`)), h('th', { class: 'n' }, 'Total'), h('th', {}, ''))),
          tbody,
        ),
      ),
      h('div', { class: 'row', style: 'margin-top:10px' }, more, h('span', { class: 'muted', style: 'font-size:12px' }, '* step timed out or skipped · L = coached as the mirror image (left-handed)')),
    );
  }

  // ---------------------------------------------------------------- replay
  function openReplay(r: Rep): void {
    replayCleanup?.();
    const base = packs.find((p) => p.id === r.skillId) ?? null;
    const pack: SkillPack | null = base && r.handed === 'left' ? mirrorPack(base) : base;
    const aspect = r.aspect ?? 4 / 3;
    const mirror = getPrefs().mirror;
    const frames = r.frames;
    const dur = frames[frames.length - 1]?.t ?? 0;
    let t = 0;
    let speed = 1;
    let playing = true;
    let ghostOn = true;
    let raf = 0;
    let anchor: Anchor | null = null;
    let lastIdx = -1;
    // frame the learner's hands: one fixed zoom for the whole rep, applied to learner and ghost alike
    const zoom = handsZoom(frames);
    const Z = (lm: ArrayLike<number>) => Array.from(lm, (x, j) => (j % 3 === 0 ? (x - zoom.cx) * zoom.k + 0.5 : j % 3 === 1 ? (x - zoom.cy) * zoom.k + 0.5 : x * zoom.k));

    const canvas = h('canvas', { class: 'in-replay-canvas', role: 'img', 'aria-label': 'Rep replay: learner hands in white, expert ghost in cyan' });
    canvas.style.aspectRatio = String(aspect);
    const playBtn = h('button', { class: 'btn small' }, 'Pause');
    const scrub = h('input', { type: 'range', min: 0, max: Math.max(1, Math.round(dur * 100)), step: 1, value: 0, 'aria-label': 'Replay position' });
    const timeEl = h('span', { class: 'mono dim', style: 'font-size:11px;min-width:92px' }, '');
    const speedSeg = segButtons(['0.5×', '1×', '2×'], '1×', (v) => (speed = parseFloat(v)));
    const ghostChk = h('input', { type: 'checkbox', checked: true });
    ghostChk.addEventListener('change', () => ((ghostOn = ghostChk.checked), draw()));
    const stepsBody = h('tbody');
    const closeBtn = h('button', { class: 'btn small', 'aria-label': 'Close replay' }, 'Close ✕');
    // where each step sits in the rep, drawn like a dimension chain; click a segment to jump there
    const spans: { s: number; t0: number; t1: number }[] = [];
    for (const f of frames) {
      const last = spans[spans.length - 1];
      if (last && last.s === (f.s ?? 0)) last.t1 = f.t;
      else spans.push({ s: f.s ?? 0, t0: f.t, t1: f.t });
    }
    const stepStrip = h(
      'div',
      { class: 'in-strip' },
      ...spans.map((sp, k) => {
        const end = spans[k + 1]?.t0 ?? dur;
        const st = r.steps.find((x) => x.index === sp.s);
        const seg = h(
          'button',
          { class: 'in-strip-seg', 'data-s': sp.s, style: `flex:${Math.max(0.001, end - sp.t0)}`, title: `Step ${sp.s + 1}: ${(end - sp.t0).toFixed(1)} s${st ? ` · ${fmtPct(st.score)} %` : ''}` },
          h('span', { class: 'mono' }, `S${sp.s + 1}`),
          h('span', { class: 'mono dim' }, `${(end - sp.t0).toFixed(1)}s`),
        );
        seg.addEventListener('click', () => {
          t = sp.t0;
          draw();
        });
        return seg;
      }),
    );
    const steps = (pack?.steps ?? []).length ? pack!.steps.map((s) => s.label) : [...new Set(r.steps.map((s) => s.label))];
    stepsBody.replaceChildren(
      ...steps.map((label, i) => {
        const st = r.steps.find((x) => x.index === i);
        return h('tr', { 'data-i': i }, h('td', { class: 'n mono' }, String(i + 1).padStart(2, '0')), h('td', {}, label), h('td', { class: 'n', style: st ? `color:${scoreColor(st.score)}` : '' }, st ? `${fmtPct(st.score)}${st.completed ? '' : '*'}` : '—'));
      }),
    );

    const dlg = h(
      'dialog',
      { class: 'in-dialog', 'aria-label': 'Rep replay' },
      h(
        'div',
        { class: 'in-dialog-head' },
        h('span', { class: 'label' }, 'DETAIL B — ', h('b', {}, `Replay · ${r.learnerName ?? 'You'} · ${new Date(r.createdAt).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })}`)),
        h('span', { class: 'num', style: `color:${scoreColor(r.total)}` }, `${fmtPct(r.total)} %`),
        h('span', { style: 'flex:1' }),
        closeBtn,
      ),
      h(
        'div',
        { class: 'in-replay' },
        h('div', { class: 'stage in-replay-stage' }, canvas),
        h(
          'div',
          { class: 'stack' },
          h('table', { class: 'spec in-replay-steps' }, h('thead', {}, h('tr', {}, h('th', { class: 'n' }, 'No.'), h('th', {}, 'Step'), h('th', { class: 'n' }, 'Score'))), stepsBody),
          h('div', { class: 'legend' }, h('span', { class: 'ex' }, h('i'), 'expert ghost'), h('span', { class: 'le' }, h('i'), 'learner')),
          !pack ? h('div', { class: 'note' }, 'The pack for this rep was deleted, so there is no expert ghost.') : null,
        ),
      ),
      stepStrip,
      h('div', { class: 'row in-replay-controls' }, playBtn, scrub, timeEl, speedSeg.el, h('label', { class: 'check' }, ghostChk, h('span', {}, 'Ghost'))),
    );
    document.body.append(dlg);
    dlg.showModal();

    function frameAt(tt: number): number {
      let lo = 0;
      let hi = frames.length - 1;
      while (lo < hi) {
        const mid = (lo + hi + 1) >> 1;
        if (frames[mid].t <= tt) lo = mid;
        else hi = mid - 1;
      }
      return lo;
    }

    function draw(): void {
      const i = frameAt(t);
      const f = frames[i];
      if (Math.abs(i - lastIdx) > 2) anchor = null; // jumped: don't smooth across it
      lastIdx = i;
      const v = fitCanvas(canvas, aspect, mirror);
      const ctx = canvas.getContext('2d')!;
      ctx.fillStyle = COLORS.paper;
      ctx.fillRect(0, 0, v.w, v.h);
      drawGrid(ctx, v, 24);
      drawRulers(ctx, { ...v, mirror: false });
      const si = f.s ?? 0;
      const step = pack?.steps[si];
      if (ghostOn && pack && f.e !== undefined && pack.frames[f.e]) {
        const ef = pack.frames[f.e];
        const shared = sharedSides(ef.hands, f.hands);
        const ua = shared.length ? anchorOf(f.hands, aspect, 'facing', shared) : null;
        anchor = smoothAnchor(anchor, ua, 0.35);
        const ghost = placeGhost({ expert: ef.hands, expertAspect: packAspect(pack), expertView: pack.source.view, learner: f.hands, learnerAspect: aspect, learnerAnchor: shared.length ? anchor : null });
        for (const g of ghost) drawHand(ctx, Z(g.lm), v, { color: COLORS.expert, width: 1.6, dash: [5, 4], alpha: 0.9 });
      }
      for (const hd of f.hands) drawHand(ctx, Z(hd.lm), v, { color: COLORS.ink, width: 2, fill: true });
      if (step?.angle && f.a !== undefined) {
        // the measured bend, drawn as a schematic rod at the centre
        const th = (f.a * Math.PI) / 180;
        const L = 0.28;
        const vx: [number, number] = [0.5, 0.58];
        const endA: [number, number] = [0.5 - L / aspect, 0.58];
        const endB: [number, number] = [0.5 + (L * Math.cos(th)) / aspect, 0.58 - L * Math.sin(th)];
        const within = Math.abs(f.a - step.angle.target) <= step.angle.tol;
        drawBend(ctx, { ...v, mirror: false }, { vertex: vx, endA, endB, angle: f.a, target: step.angle.target, tol: step.angle.tol, within, hold: 0 });
      }
      const label = step ? step.label : r.steps.find((x) => x.index === si)?.label ?? '';
      tag(ctx, { ...v, mirror: false }, 10 * v.dpr, 20 * v.dpr, `STEP ${si + 1} · ${label.toUpperCase()}`, COLORS.expert, 10);
      if (!f.hands.length && !(step?.angle && f.a !== undefined)) tag(ctx, { ...v, mirror: false }, 10 * v.dpr, v.h - 14 * v.dpr, 'NO HANDS IN VIEW', COLORS.attn, 10);
      stepsBody.querySelectorAll('tr').forEach((tr) => tr.classList.toggle('on', Number(tr.getAttribute('data-i')) === si));
      stepStrip.querySelectorAll<HTMLElement>('.in-strip-seg').forEach((el) => el.classList.toggle('on', Number(el.dataset.s) === si));
      timeEl.textContent = `${t.toFixed(1)} / ${dur.toFixed(1)} s`;
      scrub.value = String(Math.round(t * 100));
    }

    let last = performance.now();
    const loop = (now: number) => {
      const dt = Math.min(0.1, (now - last) / 1000);
      last = now;
      if (playing) {
        t += dt * speed;
        if (t > dur) t = 0;
        draw();
      }
      raf = requestAnimationFrame(loop);
    };
    raf = requestAnimationFrame(loop);

    playBtn.addEventListener('click', () => {
      playing = !playing;
      playBtn.textContent = playing ? 'Pause' : 'Play';
    });
    scrub.addEventListener('input', () => {
      t = Number(scrub.value) / 100;
      draw();
    });
    const onResize = () => draw();
    window.addEventListener('resize', onResize);
    closeBtn.addEventListener('click', () => dlg.close());
    dlg.addEventListener('click', (e) => e.target === dlg && dlg.close());
    dlg.addEventListener('close', () => replayCleanup?.());
    replayCleanup = () => {
      cancelAnimationFrame(raf);
      window.removeEventListener('resize', onResize);
      if (dlg.open) dlg.close();
      dlg.remove();
      replayCleanup = null;
    };
    draw();
  }

  await load();
  return () => replayCleanup?.();
}

function handsZoom(frames: Rep['frames']): { cx: number; cy: number; k: number } {
  // 3rd–97th percentile box of every landmark, so a stray detection doesn't zoom the replay out
  const xs: number[] = [];
  const ys: number[] = [];
  for (const f of frames)
    for (const hd of f.hands)
      for (let j = 0; j < 21; j++) {
        xs.push(hd.lm[j * 3]);
        ys.push(hd.lm[j * 3 + 1]);
      }
  if (xs.length < 21) return { cx: 0.5, cy: 0.5, k: 1 };
  xs.sort((a, b) => a - b);
  ys.sort((a, b) => a - b);
  const q = (v: number[], p: number) => v[Math.min(v.length - 1, Math.max(0, Math.round(p * (v.length - 1))))];
  const [x0, x1, y0, y1] = [q(xs, 0.03), q(xs, 0.97), q(ys, 0.03), q(ys, 0.97)];
  return { cx: (x0 + x1) / 2, cy: (y0 + y1) / 2, k: Math.max(1, Math.min(3, 0.7 / Math.max(x1 - x0, y1 - y0, 0.05))) };
}
