/**
 * SHEET 05 — Rep log. Improvement over reps for one skill: stat tiles, total-score line with
 * a least-squares trend, a step × rep heat matrix, and the full table (which doubles as the
 * accessible table view of both charts).
 */
import { mulberry32 } from '../core/fixture';
import { linearFit, repStats } from '../core/stats';
import type { Rep } from '../core/types';
import { activePack, allPacks } from '../packs';
import { currentLearner, deleteRep, getCurrentLearnerId, hasConsent, listReps } from '../store/db';
import { learnerKey } from '../core/instructor';
import { download, esc, fmtPct, h, scoreColor, toast } from '../ui/dom';
import { rampColor, rampLegend } from '../ui/ramp';

const SVGNS = 'http://www.w3.org/2000/svg';
function s<K extends keyof SVGElementTagNameMap>(tag: K, attrs: Record<string, string | number> = {}, ...kids: (SVGElement | string)[]): SVGElementTagNameMap[K] {
  const el = document.createElementNS(SVGNS, tag);
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, String(v));
  for (const c of kids) el.append(typeof c === 'string' ? document.createTextNode(c) : c);
  return el;
}

export async function mount(root: HTMLElement): Promise<() => void> {
  const packs = await allPacks();
  const active = await activePack();
  let skillId = active.id;
  let sample = false;
  let learnerId = getCurrentLearnerId();
  const me = await currentLearner();

  const skillSel = h('select', { 'aria-label': 'Skill' });
  const learnerSel = h('select', { 'aria-label': 'Learner' });
  const body = h('div');
  const tooltip = h('div', { class: 'hi-tip', role: 'tooltip', hidden: true });

  root.append(
    h('h1', { class: 'sheet-title' }, h('span', { class: 'no' }, 'SHEET 05'), 'Rep log'),
    h('p', { class: 'lede' }, 'Every saved attempt, and whether you are getting better. Stored only in this browser; nothing is recorded unless the consent box on the coach sheet is ticked.'),
    h(
      'div',
      { class: 'row hi-filters' },
      h('label', { class: 'field', style: 'width:min(380px,100%)' }, h('span', { class: 'label' }, 'Skill'), skillSel),
      h('label', { class: 'field', style: 'width:min(240px,100%)' }, h('span', { class: 'label' }, 'Learner'), learnerSel),
    ),
    body,
    tooltip,
  );

  async function fillSkills(): Promise<void> {
    const reps = await listReps().catch(() => [] as Rep[]);
    const ids = new Map<string, string>();
    for (const p of packs) ids.set(p.id, p.name);
    for (const r of reps) if (!ids.has(r.skillId)) ids.set(r.skillId, `${r.skillName} (deleted pack)`);
    const counts = new Map<string, number>();
    for (const r of reps) counts.set(r.skillId, (counts.get(r.skillId) ?? 0) + 1);
    skillSel.replaceChildren(...[...ids].map(([id, name]) => h('option', { value: id, selected: id === skillId }, `${name} · ${counts.get(id) ?? 0} reps`)));
  }
  skillSel.addEventListener('change', () => {
    skillId = skillSel.value;
    sample = false;
    void render();
  });
  learnerSel.addEventListener('change', () => {
    learnerId = learnerSel.value;
    sample = false;
    void render();
  });

  /** Learners with reps for this skill; the current learner is always offered. */
  function fillLearners(all: Rep[]): void {
    const names = new Map<string, string>();
    names.set(me.id, me.name);
    for (const r of all) names.set(learnerKey(r), r.learnerName ?? 'You');
    if (!names.has(learnerId)) learnerId = getCurrentLearnerId();
    learnerSel.replaceChildren(...[...names].map(([id, name]) => h('option', { value: id, selected: id === learnerId }, `${name}${all.some((r) => r.sample && learnerKey(r) === id) ? ' (sample)' : ''} · ${all.filter((r) => learnerKey(r) === id).length}`)));
  }

  async function render(): Promise<void> {
    const pack = packs.find((p) => p.id === skillId);
    const skillReps = await listReps(skillId).catch(() => [] as Rep[]);
    fillLearners(skillReps);
    let reps = sample ? sampleReps(skillId, pack?.steps.map((x) => x.label) ?? []) : skillReps.filter((r) => learnerKey(r) === learnerId);
    reps = reps.filter((r) => Number.isFinite(r.total));
    body.replaceChildren();
    if (!reps.length) {
      body.append(
        h(
          'section',
          { class: 'frame hi-empty' },
          h('div', { class: 'label' }, 'NO REPS RECORDED FOR THIS SKILL'),
          h(
            'p',
            {},
            hasConsent()
              ? 'Do a rep on the coach sheet and it will appear here.'
              : 'Saving is off. Tick “Save my reps on this device” on the coach sheet, then do a rep.',
          ),
          h('div', { class: 'row' }, h('a', { class: 'btn primary', href: '#/coach' }, 'Go to coach'), h('button', { class: 'btn', onclick: () => ((sample = true), void render()) }, 'Preview with sample data')),
        ),
      );
      return;
    }
    const stepLabels = pack?.steps.map((x) => x.label) ?? [...new Map(reps.flatMap((r) => r.steps.map((x) => [x.index, x.label] as const))).values()];
    const st = repStats(reps, stepLabels.length);

    if (sample) body.append(h('div', { class: 'note', style: 'margin-bottom:16px' }, 'SAMPLE DATA — simulated reps to preview this sheet. Nothing here is yours and nothing was saved. ', h('button', { class: 'linkish', onclick: () => ((sample = false), void render()) }, 'Back to my reps')));

    body.append(
      h(
        'div',
        { class: 'hi-tiles' },
        tile('Reps', String(st.count), `${st.completed} completed`),
        tile('Best', `${fmtPct(st.best)}`, '%', scoreColor(st.best)),
        tile('Last', `${fmtPct(st.last)}`, '%', scoreColor(st.last)),
        st.count < 2
          ? tile('First 3 → last 3', '—', '', undefined, 'needs 2+ reps')
          : tile(`First ${Math.min(3, Math.floor(st.count / 2))} → last ${Math.min(3, Math.floor(st.count / 2))}`, signed(st.delta), 'points', st.delta >= 0 ? 'var(--good)' : 'var(--bad)'),
        st.count < 3 ? tile('Trend', '—', '', undefined, 'needs 3+ reps') : tile('Trend', signed(st.slope), 'points / rep'),
      ),
      h(
        'div',
        { class: 'hi-grid' },
        h('section', { class: 'frame' }, h('div', { class: 'frame-head' }, h('span', { class: 'label' }, 'FIG. 4 — ', h('b', {}, 'Rep total over reps')), reps.length >= 3 ? h('span', { class: 'legend' }, h('span', { class: 'le' }, h('i'), 'total'), h('span', { class: 'ex' }, h('i'), 'least-squares trend')) : null), lineChart(reps)),
        h(
          'section',
          { class: 'frame' },
          h('div', { class: 'frame-head' }, h('span', { class: 'label' }, 'FIG. 5 — ', h('b', {}, 'Step × rep match')), rampLegend()),
          heatmap(reps, stepLabels),
          h('div', { class: 'hi-stepmeans' }, ...stepLabels.map((l, i) => h('div', {}, h('span', { class: 'mono dim' }, String(i + 1).padStart(2, '0')), h('span', {}, l), h('span', { class: 'num', style: `color:${scoreColor(st.stepMeans[i])}` }, st.stepMeans[i] ? fmtPct(st.stepMeans[i]) : '—')))),
        ),
      ),
      repTable(reps, stepLabels),
    );
  }

  function tile(k: string, v: string, unit: string, color?: string, note?: string): HTMLElement {
    return h('div', { class: 'hi-tile' }, h('div', { class: 'label' }, k), h('div', { class: 'hi-tile-v num', style: color ? `color:${color}` : '' }, v, h('span', { class: 'hi-unit' }, unit)), note ? h('div', { class: 'muted', style: 'font-size:11px' }, note) : null);
  }

  // ---------------------------------------------------------------- tooltip
  function showTip(e: { clientX: number; clientY: number }, html: string): void {
    tooltip.innerHTML = html;
    tooltip.hidden = false;
    const r = tooltip.getBoundingClientRect();
    let x = e.clientX + 14;
    let y = e.clientY + 14;
    if (x + r.width > innerWidth - 8) x = e.clientX - r.width - 14;
    if (y + r.height > innerHeight - 8) y = e.clientY - r.height - 14;
    tooltip.style.left = `${x}px`;
    tooltip.style.top = `${y}px`;
  }
  const hideTip = () => (tooltip.hidden = true);

  function repTipHtml(r: Rep, n: number): string {
    return `<div class="label">REP ${n}</div><div><b class="num">${fmtPct(r.total)} %</b> ${r.completed ? '' : '· unfinished'}</div><div class="dim">${esc(new Date(r.createdAt).toLocaleString())} · ${r.source} · ${r.durationSec.toFixed(0)} s</div>`;
  }

  // ---------------------------------------------------------------- line chart
  function lineChart(reps: Rep[]): SVGSVGElement {
    const W = 640;
    const H = 260;
    const m = { l: 40, r: 64, t: 14, b: 34 };
    const n = reps.length;
    const X = (i: number) => m.l + (n === 1 ? (W - m.l - m.r) / 2 : (i / (n - 1)) * (W - m.l - m.r));
    const Y = (v: number) => m.t + (1 - v / 100) * (H - m.t - m.b);
    const svg = s('svg', { viewBox: `0 0 ${W} ${H}`, class: 'hi-chart', role: 'img', 'aria-label': `Rep totals for ${n} reps; see the table below for values` });
    for (const v of [0, 25, 50, 75, 100]) {
      svg.append(s('line', { x1: m.l, x2: W - m.r, y1: Y(v), y2: Y(v), class: v === 0 ? 'axis' : 'grid' }));
      svg.append(s('text', { x: m.l - 8, y: Y(v) + 3, class: 'tick', 'text-anchor': 'end' }, String(v)));
    }
    const step = Math.max(1, Math.ceil(n / 12));
    for (let i = 0; i < n; i += step) {
      svg.append(s('line', { x1: X(i), x2: X(i), y1: Y(0), y2: Y(0) + 4, class: 'axis' }));
      svg.append(s('text', { x: X(i), y: Y(0) + 16, class: 'tick', 'text-anchor': 'middle' }, String(i + 1)));
    }
    svg.append(s('text', { x: W - m.r, y: H - 4, class: 'tick', 'text-anchor': 'end' }, 'REP →'));
    svg.append(s('text', { x: 4, y: m.t - 2, class: 'tick' }, '%'));
    const last = reps[n - 1];
    const lastY = Y(last.total) + 4;
    if (n >= 3) {
      const f = linearFit(reps.map((r) => r.total));
      const y0 = Math.max(0, Math.min(100, f.intercept));
      const y1 = Math.max(0, Math.min(100, f.intercept + f.slope * (n - 1)));
      svg.append(s('line', { x1: X(0), y1: Y(y0), x2: X(n - 1), y2: Y(y1), class: 'trend' }));
      // keep the two end labels apart
      let ty = Y(y1) + 4;
      if (Math.abs(ty - lastY) < 13) ty = lastY + (ty >= lastY ? 13 : -13);
      svg.append(s('text', { x: X(n - 1) + 10, y: ty, class: 'endlabel trendlabel' }, 'TREND'));
    }
    if (n > 1) svg.append(s('polyline', { points: reps.map((r, i) => `${X(i)},${Y(r.total)}`).join(' '), class: 'series' }));
    svg.append(s('text', { x: X(n - 1) + 10, y: lastY, class: 'endlabel' }, `${fmtPct(last.total)} %`));
    reps.forEach((r, i) => svg.append(s('circle', { cx: X(i), cy: Y(r.total), r: 4, class: r.completed ? 'dot' : 'dot open' })));
    // hover: crosshair snaps to the nearest rep
    const cross = s('line', { y1: m.t, y2: Y(0), class: 'cross', visibility: 'hidden' });
    const ring = s('circle', { r: 7, class: 'ring', visibility: 'hidden' });
    const hit = s('rect', { x: m.l - 10, y: 0, width: W - m.l - m.r + 20, height: H, fill: 'transparent', tabindex: 0 });
    svg.append(cross, ring, hit);
    let focusIdx = n - 1;
    const show = (i: number, ev: { clientX: number; clientY: number }) => {
      cross.setAttribute('x1', String(X(i)));
      cross.setAttribute('x2', String(X(i)));
      cross.setAttribute('visibility', 'visible');
      ring.setAttribute('cx', String(X(i)));
      ring.setAttribute('cy', String(Y(reps[i].total)));
      ring.setAttribute('visibility', 'visible');
      showTip(ev, repTipHtml(reps[i], i + 1));
    };
    hit.addEventListener('pointermove', (e) => {
      const pt = svg.createSVGPoint();
      pt.x = e.clientX;
      pt.y = e.clientY;
      const p = pt.matrixTransform(svg.getScreenCTM()!.inverse());
      const i = n === 1 ? 0 : Math.max(0, Math.min(n - 1, Math.round(((p.x - m.l) / (W - m.l - m.r)) * (n - 1))));
      show(i, e);
    });
    const hide = () => {
      cross.setAttribute('visibility', 'hidden');
      ring.setAttribute('visibility', 'hidden');
      hideTip();
    };
    hit.addEventListener('pointerleave', hide);
    hit.addEventListener('blur', hide);
    hit.addEventListener('keydown', (e) => {
      if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
      e.preventDefault();
      focusIdx = Math.max(0, Math.min(n - 1, focusIdx + (e.key === 'ArrowRight' ? 1 : -1)));
      const r = svg.getBoundingClientRect();
      show(focusIdx, { clientX: r.left + (X(focusIdx) / W) * r.width, clientY: r.top + (Y(reps[focusIdx].total) / H) * r.height });
    });
    return svg;
  }

  // ---------------------------------------------------------------- heat matrix
  function heatmap(reps: Rep[], labels: string[]): HTMLElement {
    const shown = reps.slice(-30);
    const offset = reps.length - shown.length;
    const grid = h('div', { class: 'hi-heat', style: `grid-template-columns: 34px repeat(${shown.length}, minmax(10px, 44px))` });
    labels.forEach((_, si) => {
      grid.append(h('div', { class: 'hi-heat-row mono dim' }, String(si + 1).padStart(2, '0')));
      shown.forEach((r, ri) => {
        const stp = r.steps.find((x) => x.index === si);
        const cell = h('div', {
          class: `hi-cell ${stp ? '' : 'none'}`,
          tabindex: 0,
          style: stp ? `background:${rampColor(stp.score)}` : '',
          'aria-label': `Rep ${offset + ri + 1}, step ${si + 1}: ${stp ? `${fmtPct(stp.score)} percent` : 'not reached'}`,
        });
        const html = `<div class="label">REP ${offset + ri + 1} · STEP ${si + 1}</div><div>${esc(labels[si])}</div><div><b class="num">${stp ? `${fmtPct(stp.score)} %` : 'not reached'}</b>${stp && !stp.completed ? ' · skipped/timed out' : ''}</div>`;
        cell.addEventListener('pointermove', (e) => showTip(e, html));
        cell.addEventListener('pointerleave', hideTip);
        cell.addEventListener('focus', () => {
          const b = cell.getBoundingClientRect();
          showTip({ clientX: b.right, clientY: b.bottom }, html);
        });
        cell.addEventListener('blur', hideTip);
        grid.append(cell);
      });
    });
    grid.append(h('div'));
    shown.forEach((_, ri) => grid.append(h('div', { class: 'hi-heat-x mono dim' }, (offset + ri + 1) % 5 === 0 || shown.length <= 10 ? String(offset + ri + 1) : '')));
    return h('div', {}, grid, reps.length > shown.length ? h('div', { class: 'muted', style: 'font-size:11px;margin-top:4px' }, `Showing the last ${shown.length} of ${reps.length} reps.`) : null);
  }

  // ---------------------------------------------------------------- table
  function repTable(reps: Rep[], labels: string[]): HTMLElement {
    const rows = [...reps].reverse();
    return h(
      'section',
      { style: 'margin-top:24px' },
      h('h2', { class: 'part' }, h('span', { class: 'tag' }, 'SCHEDULE D'), 'All reps'),
      h(
        'div',
        { class: 'hi-table-wrap' },
        h(
          'table',
          { class: 'spec' },
          h(
            'thead',
            {},
            h('tr', {}, h('th', { class: 'n' }, 'Rep'), h('th', {}, 'When'), h('th', {}, 'Source'), h('th', { class: 'n' }, 'Time'), ...labels.map((_, i) => h('th', { class: 'n', title: labels[i] }, `S${i + 1}`)), h('th', { class: 'n' }, 'Total'), h('th', {}, '')),
          ),
          h(
            'tbody',
            {},
            ...rows.map((r, k) =>
              h(
                'tr',
                {},
                h('td', { class: 'n mono' }, String(reps.length - k)),
                h('td', {}, new Date(r.createdAt).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })),
                h('td', { class: 'mono dim', style: 'font-size:11px' }, r.source.toUpperCase() + (r.completed ? '' : ' · UNFINISHED')),
                h('td', { class: 'n' }, `${r.durationSec.toFixed(0)} s`),
                ...labels.map((_, i) => {
                  const stp = r.steps.find((x) => x.index === i);
                  return h('td', { class: 'n', style: stp ? `color:${scoreColor(stp.score)}` : '' }, stp ? `${fmtPct(stp.score)}${stp.completed ? '' : '*'}` : '—');
                }),
                h('td', { class: 'n', style: `color:${scoreColor(r.total)};font-weight:500` }, fmtPct(r.total)),
                h(
                  'td',
                  {},
                  sample || r.id == null
                    ? null
                    : h(
                        'button',
                        {
                          class: 'btn small danger',
                          onclick: async () => {
                            await deleteRep(r.id!);
                            toast('Rep deleted.');
                            void render();
                            void fillSkills();
                          },
                        },
                        'Del',
                      ),
                ),
              ),
            ),
          ),
        ),
      ),
      h(
        'div',
        { class: 'row', style: 'margin-top:12px' },
        h('button', { class: 'btn', onclick: () => download(`mimic-reps-${skillId}.json`, JSON.stringify(reps)) }, 'Export JSON'),
        sample
          ? null
          : h(
              'button',
              {
                class: 'btn danger',
                onclick: async () => {
                  const who = learnerSel.selectedOptions[0]?.textContent?.replace(/ ·.*$/, '') ?? 'this learner';
                  if (!confirm(`Delete all ${reps.length} reps of ${who} for this skill? This cannot be undone.`)) return;
                  for (const r of reps) if (r.id != null) await deleteRep(r.id);
                  toast(`Deleted ${reps.length} reps.`);
                  void render();
                  void fillSkills();
                },
              },
              'Delete these reps',
            ),
        h('span', { class: 'muted', style: 'font-size:12px' }, '* step skipped or timed out'),
      ),
    );
  }

  await fillSkills();
  await render();
  return () => tooltip.remove();
}

function signed(x: number): string {
  return `${x >= 0 ? '+' : '−'}${Math.abs(x).toFixed(1)}`;
}

/** Simulated improving learner, for previewing the sheet (clearly labelled in the UI). */
function sampleReps(skillId: string, labels: string[]): Rep[] {
  const rand = mulberry32(42);
  const n = 14;
  const steps = labels.length || 5;
  return Array.from({ length: n }, (_, i) => {
    const base = 48 + 40 * (1 - Math.exp(-i / 5));
    const ss = Array.from({ length: steps }, (_, k) => Math.max(5, Math.min(99, base + (rand() - 0.5) * 18 - (k === 3 ? 12 : 0))));
    const total = ss.reduce((a, b) => a + b, 0) / steps;
    return {
      id: i + 1,
      skillId,
      skillName: 'sample',
      createdAt: new Date(Date.now() - (n - i) * 86400000 * 0.6).toISOString(),
      durationSec: 30 - i * 0.8 + rand() * 6,
      total: Math.round(total * 10) / 10,
      completed: i !== 2,
      steps: ss.map((score, k) => ({ index: k, label: labels[k] ?? `Step ${k + 1}`, score: Math.round(score * 10) / 10, durationSec: 4, completed: !(i === 2 && k === 4) })),
      frames: [],
      source: 'demo' as const,
    };
  });
}
