/**
 * SHEET 03 — Skill pack editor. Rename a pack and its steps, drag step boundaries on the
 * timeline, set each step's tolerance (pose: match tolerance + pass mark; angle: target ±
 * degrees + hold) and the tip spoken when a learner struggles. Import / export JSON.
 */
import { FIXTURE_ASPECT } from '../core/fixture';
import { addAngleStep, DEFAULT_C50, DEFAULT_PASS, deleteStep, mergeNext, moveBoundary, moveStep, setCheckKind, splitStep, toleranceWord, validateSteps } from '../core/packEdit';
import { motionEnergy } from '../core/segment';
import { compactFrames, PackError, packAspect, parsePack, uid } from '../core/skillpack';
import { exportPack, keepVideo, readPackFile, type PackVideo } from '../store/packFile';
import type { SkillPack, Step } from '../core/types';
import { activePack, allPacks, chooseActive, isBuiltIn } from '../packs';
import { getPack, savePack } from '../store/db';
import { downloadBlob, fmtTime, h, segButtons, toast } from '../ui/dom';
import { COLORS, drawGrid, drawRulers, drawHand, fitCanvas, MONO, tag } from '../ui/draw';
import { drawBendTarget } from '../ui/drawAngle';

const HANDLE_PX = 7;
const DRAFT_KEY = 'mimic.editDraft';

function clone(p: SkillPack): SkillPack {
  return JSON.parse(JSON.stringify(p)) as SkillPack;
}

export async function mount(root: HTMLElement): Promise<() => void> {
  const wanted = new URLSearchParams(location.hash.split('?')[1] ?? '').get('id');
  let packs = await allPacks();
  let p: SkillPack = clone((wanted && packs.find((x) => x.id === wanted)) || (await activePack()));
  let saved = JSON.stringify(p);
  let readOnly = isBuiltIn(p.id);
  let sel = 0;
  let ph = p.steps[0]?.start ?? 0; // playhead frame
  let playing = false;
  let raf = 0;
  let energy: Float32Array = new Float32Array(0);
  let drag: { i: number; edge: 'start' | 'end' } | null = null;
  let box: { cx: number; cy: number; zoom: number } | null = null;

  // ---------------------------------------------------------------- elements
  const packSel = h('select', { 'aria-label': 'Pack to edit' });
  const dupBtn = h('button', { class: 'btn' }, 'Duplicate');
  const importIn = h('input', { type: 'file', accept: 'application/json,.json,application/zip,.zip', hidden: true });
  const importBtn = h('button', { class: 'btn', title: 'Open a .mimic.json, or a .mimic.zip with its video' }, 'Import…');
  const exportBtn = h('button', { class: 'btn', title: 'Download this pack (with its video as a .zip, when this device has the video)' }, 'Export');
  /** the video of an imported zip, stored when the pack is saved (so an unsaved import leaves nothing behind) */
  let pendingVideo: { id: string; video: PackVideo } | null = null;
  const saveBtn = h('button', { class: 'btn primary' }, 'Save');
  const coachBtn = h('a', { class: 'btn', href: '#/coach' }, 'Coach with it');
  const statusChip = h('span', { class: 'chip' }, '');

  const stage = h('canvas', { class: 'ed-stage', role: 'img', 'aria-label': 'Expert hands at the playhead' });
  const playBtn = h('button', { class: 'btn small', title: 'Play / pause (space)' }, 'Play');
  const frameRead = h('span', { class: 'mono dim', style: 'font-size:11px' }, '');
  const timeline = h('canvas', { class: 'timeline ed-timeline', tabindex: 0, 'aria-label': 'Timeline. Drag the step edges to move boundaries. Arrow keys move the playhead; [ and ] set the selected step start and end.' });
  const tlWrap = h('div', { class: 'frame', style: 'padding:10px 12px 8px' });

  const nameIn = h('input', { type: 'text', 'aria-label': 'Pack name' });
  const descIn = h('textarea', { rows: 3, 'aria-label': 'Description' });
  const detail = h('div', { class: 'ed-detail' });
  const stepsBody = h('tbody');
  const issuesEl = h('div', { class: 'ed-issues' });
  const addAngleBtn = h('button', { class: 'btn small' }, '+ Angle step');

  root.append(
    h('h1', { class: 'sheet-title' }, h('span', { class: 'no' }, 'SHEET 03'), 'Pack editor'),
    h('p', { class: 'lede' }, 'Fine-tune a skill pack: name the steps, drag their boundaries on the timeline, set how strict each one is and what the coach says when a learner gets stuck.'),
    h(
      'div',
      { class: 'row ed-bar' },
      h('label', { class: 'field', style: 'width:min(360px,100%)' }, h('span', { class: 'label' }, 'Pack'), packSel),
      h('span', { style: 'flex:1' }),
      statusChip,
      dupBtn,
      importBtn,
      exportBtn,
      coachBtn,
      saveBtn,
      importIn,
    ),
    h(
      'div',
      { class: 'ed-grid' },
      h(
        'div',
        { class: 'stack' },
        h('div', { class: 'stage ed-stage-wrap' }, stage),
        h('div', { class: 'row', style: 'gap:10px' }, playBtn, frameRead),
        tlWrap,
      ),
      h(
        'div',
        { class: 'stack' },
        h(
          'section',
          { class: 'frame' },
          h('div', { class: 'frame-head' }, h('span', { class: 'label' }, 'A · ', h('b', {}, 'Pack'))),
          h('label', { class: 'field' }, h('span', { class: 'label' }, 'Name'), nameIn),
          h('label', { class: 'field', style: 'margin-top:10px' }, h('span', { class: 'label' }, 'Description'), descIn),
        ),
        h('section', { class: 'frame' }, h('div', { class: 'frame-head' }, h('span', { class: 'label' }, 'B · ', h('b', {}, 'Selected step'))), detail),
      ),
    ),
    h(
      'section',
      { style: 'margin-top:22px' },
      h('h2', { class: 'part' }, h('span', { class: 'tag' }, 'SCHEDULE B'), 'Steps'),
      h(
        'table',
        { class: 'spec ed-table' },
        h('thead', {}, h('tr', {}, h('th', { class: 'n' }, 'No.'), h('th', {}, 'Name'), h('th', {}, 'Check'), h('th', {}, 'Tip (spoken when stuck)'), h('th', { class: 'n' }, 'In'), h('th', { class: 'n' }, 'Out'), h('th', { class: 'n' }, 'Tolerance'))),
        stepsBody,
      ),
      h('div', { class: 'row', style: 'margin-top:10px' }, addAngleBtn, h('span', { class: 'dim', style: 'font-size:12px' }, 'Angle steps grade a measured rod bend instead of hand poses.')),
      issuesEl,
    ),
  );

  // ---------------------------------------------------------------- state helpers
  function aspect(): number {
    return p.frames.length ? packAspect(p) : FIXTURE_ASPECT;
  }

  function dirty(): boolean {
    return JSON.stringify(p) !== saved;
  }

  function changed(): void {
    renderStatus();
    renderIssues();
  }

  function setSteps(steps: Step[]): void {
    p.steps = steps;
    sel = Math.max(0, Math.min(sel, steps.length - 1));
    renderAll();
    changed();
  }

  function load(next: SkillPack, asSaved = true): void {
    p = clone(next);
    box = null;
    if (asSaved) saved = JSON.stringify(p);
    readOnly = isBuiltIn(p.id);
    sel = 0;
    ph = p.steps[0]?.start ?? 0;
    energy = p.frames.length ? motionEnergy(p.frames, { fps: p.fps, aspect: aspect(), view: p.source.view }) : new Float32Array(0);
    nameIn.value = p.name;
    descIn.value = p.description;
    renderAll();
    changed();
  }

  function renderStatus(): void {
    const d = dirty();
    statusChip.textContent = readOnly ? 'BUILT-IN · READ ONLY' : d ? 'UNSAVED CHANGES' : 'SAVED';
    statusChip.className = `chip ${readOnly ? '' : d ? 'warn' : 'ok'}`;
    saveBtn.disabled = readOnly || !d || validateSteps(p).length > 0;
    for (const el of [nameIn, descIn, addAngleBtn]) (el as HTMLInputElement).disabled = readOnly;
    coachBtn.toggleAttribute('hidden', d);
    // built-ins can't be changed: make the way forward the obvious button
    dupBtn.className = `btn ${readOnly ? 'primary' : ''}`;
    dupBtn.title = readOnly ? 'Built-in packs are read-only: make an editable copy' : 'Make a copy of this pack';
    saveBtn.hidden = readOnly;
  }

  function renderIssues(): void {
    const issues = validateSteps(p);
    issuesEl.replaceChildren(...issues.map((x) => h('div', { class: 'note err' }, x)));
  }

  async function fillPacks(): Promise<void> {
    packs = await allPacks();
    const list = packs.some((x) => x.id === p.id) ? packs : [p, ...packs];
    packSel.replaceChildren(...list.map((x) => h('option', { value: x.id, selected: x.id === p.id }, `${x.name}${isBuiltIn(x.id) ? ' (built-in)' : ''}`)));
  }

  // ---------------------------------------------------------------- steps table + detail
  function renderAll(): void {
    renderTable();
    renderDetail();
    draw();
  }

  function tolSummary(s: Step): string {
    if (s.angle) return `${s.angle.target}° ±${s.angle.tol}° · hold ${s.angle.holdSec}s`;
    const c = s.c50 ?? p.scoring?.c50 ?? DEFAULT_C50;
    return `${toleranceWord(c)} · pass ${s.pass ?? DEFAULT_PASS}%`;
  }

  function renderTable(): void {
    stepsBody.replaceChildren(
      ...p.steps.map((s, i) => {
        const name = h('input', { type: 'text', value: s.label, 'aria-label': `Step ${i + 1} name`, disabled: readOnly });
        name.addEventListener('input', () => {
          p.steps[i].label = name.value;
          if (i === sel) renderDetail();
          draw();
          changed();
        });
        const tip = h('input', { type: 'text', value: s.tip ?? '', placeholder: 'optional', 'aria-label': `Step ${i + 1} tip`, disabled: readOnly });
        tip.addEventListener('input', () => {
          p.steps[i].tip = tip.value || undefined;
          changed();
        });
        const pose = !s.angle || s.end > s.start;
        const row = h(
          'tr',
          { class: i === sel ? 'on' : '' },
          h('td', { class: 'n mono' }, String(i + 1).padStart(2, '0')),
          h('td', { style: 'min-width:200px' }, name),
          h('td', { class: 'mono dim', style: 'font-size:11px' }, s.angle ? 'ANGLE' : 'POSE'),
          h('td', { style: 'min-width:220px' }, tip),
          h('td', { class: 'n' }, pose && p.frames.length ? fmtTime(p.frames[s.start]?.t ?? 0) : '—'),
          h('td', { class: 'n' }, pose && p.frames.length ? fmtTime(p.frames[Math.max(0, s.end - 1)]?.t ?? 0) : '—'),
          h('td', { class: 'n mono', style: 'font-size:12px' }, tolSummary(s)),
        );
        row.addEventListener('click', (e) => {
          if ((e.target as HTMLElement).tagName === 'INPUT') {
            if (sel !== i) select(i, false);
            return;
          }
          select(i, true);
        });
        return row;
      }),
    );
  }

  function select(i: number, seek: boolean): void {
    sel = i;
    const s = p.steps[i];
    if (seek && s && s.end > s.start) ph = s.start;
    stepsBody.querySelectorAll('tr').forEach((tr, k) => tr.classList.toggle('on', k === i));
    renderDetail();
    draw();
  }

  function num(label: string, value: number, min: number, max: number, step: number, unit: string, onChange: (v: number) => void): HTMLElement {
    const input = h('input', { type: 'number', min, max, step, value, disabled: readOnly, 'aria-label': label });
    input.addEventListener('change', () => {
      const v = Math.max(min, Math.min(max, Number(input.value)));
      if (!Number.isFinite(v)) return;
      input.value = String(v);
      onChange(v);
    });
    return h('label', { class: 'field ed-num' }, h('span', { class: 'label' }, label), h('span', { class: 'row', style: 'gap:6px;flex-wrap:nowrap' }, input, h('span', { class: 'dim mono', style: 'font-size:11px' }, unit)));
  }

  function renderDetail(): void {
    const s = p.steps[sel];
    if (!s) {
      detail.replaceChildren(h('p', { class: 'dim' }, 'No steps.'));
      return;
    }
    const pose = !s.angle || s.end > s.start;
    const kind = segButtons(['pose', 'angle'], s.angle ? 'angle' : 'pose', (v) => setSteps(setCheckKind(p.steps, sel, v as 'pose' | 'angle')));
    kind.el.querySelectorAll('button').forEach((b) => ((b as HTMLButtonElement).disabled = readOnly || (b.textContent === 'pose' && !pose)));
    const parts: HTMLElement[] = [
      h('div', { class: 'ed-detail-head' }, h('span', { class: 'mono', style: 'color:var(--expert)' }, `STEP ${String(sel + 1).padStart(2, '0')}`), h('b', {}, s.label || '(unnamed)')),
      h('div', { class: 'row', style: 'gap:10px' }, h('span', { class: 'label' }, 'Graded on'), kind.el),
    ];
    if (s.angle) {
      const a = s.angle;
      parts.push(
        h(
          'div',
          { class: 'ed-nums' },
          num('Target', a.target, 0, 150, 0.5, 'deg', (x) => ((a.target = x), refresh())),
          num('Tolerance ±', a.tol, 0.5, 45, 0.5, 'deg', (x) => ((a.tol = x), refresh())),
          num('Hold', a.holdSec, 0, 30, 0.1, 's', (x) => ((a.holdSec = x), refresh())),
        ),
        h('p', { class: 'dim ed-explain' }, `Passes when the measured bend stays within ${Math.max(0, a.target - a.tol)}°–${a.target + a.tol}° for ${a.holdSec} s. Score: 100 on target, 75 at the edge of the tolerance.`),
      );
    } else {
      const c = s.c50 ?? p.scoring?.c50 ?? DEFAULT_C50;
      const tolIn = h('input', { type: 'range', min: 0.12, max: 0.7, step: 0.01, value: c, disabled: readOnly, 'aria-label': 'Match tolerance' });
      const tolVal = h('span', { class: 'num dim' }, `${toleranceWord(c)} · ${c.toFixed(2)}`);
      tolIn.addEventListener('input', () => {
        const x = Number(tolIn.value);
        s.c50 = Math.abs(x - (p.scoring?.c50 ?? DEFAULT_C50)) < 0.005 ? undefined : x;
        tolVal.textContent = `${toleranceWord(x)} · ${x.toFixed(2)}`;
        refresh(false);
      });
      const pass = s.pass ?? DEFAULT_PASS;
      const passIn = h('input', { type: 'range', min: 10, max: 95, step: 1, value: pass, disabled: readOnly, 'aria-label': 'Pass mark' });
      const passVal = h('span', { class: 'num dim' }, `${pass} %`);
      passIn.addEventListener('input', () => {
        const x = Number(passIn.value);
        s.pass = x === DEFAULT_PASS ? undefined : x;
        passVal.textContent = `${x} %`;
        refresh(false);
      });
      parts.push(
        h(
          'div',
          { class: 'ex-form' },
          h('span', { class: 'label' }, 'Match tolerance'),
          h('div', { class: 'row', style: 'flex-wrap:nowrap' }, tolIn, tolVal),
          h('span', { class: 'label' }, 'Pass mark'),
          h('div', { class: 'row', style: 'flex-wrap:nowrap' }, passIn, passVal),
        ),
        h('p', { class: 'dim ed-explain' }, 'Tolerance is how far a learner can drift from the expert’s pose and still score 50 %. The step only counts as done at or above the pass mark; below it, it eventually times out.'),
      );
    }
    parts.push(
      h(
        'div',
        { class: 'row', style: 'margin-top:12px' },
        h('button', { class: 'btn small', disabled: readOnly || !pose, title: 'Split this step at the playhead', onclick: () => doSplit() }, 'Split at playhead'),
        h('button', { class: 'btn small', disabled: readOnly || !pose || !p.steps[sel + 1] || !!(p.steps[sel + 1].angle && p.steps[sel + 1].end <= p.steps[sel + 1].start), title: 'Merge with the next pose step', onclick: () => setSteps(mergeNext(p.steps, sel)) }, 'Merge ↓'),
        h('button', { class: 'btn small', disabled: readOnly || sel === 0, title: 'Move up (angle steps)', onclick: () => moveIdx(-1) }, '↑'),
        h('button', { class: 'btn small', disabled: readOnly || sel >= p.steps.length - 1, title: 'Move down (angle steps)', onclick: () => moveIdx(1) }, '↓'),
        h('button', { class: 'btn small danger', disabled: readOnly || p.steps.length <= 1, onclick: () => setSteps(deleteStep(p.steps, sel)) }, 'Delete'),
      ),
    );
    detail.replaceChildren(...parts);
  }

  function moveIdx(dir: -1 | 1): void {
    const before = p.steps[sel];
    const next = moveStep(p.steps, sel, dir);
    const ni = next.findIndex((x) => x.label === before.label && x.angle === before.angle);
    const moved = ni !== sel;
    sel = ni >= 0 ? ni : sel;
    setSteps(next);
    if (!moved) toast('Pose steps follow the video’s order. Only angle steps can be moved.');
  }

  function refresh(rerenderDetail = true): void {
    renderTable();
    if (rerenderDetail) renderDetail();
    draw();
    changed();
  }

  function doSplit(): void {
    const before = p.steps.length;
    const next = splitStep(p.steps, sel, ph);
    if (next.length === before) {
      toast('Move the playhead inside the selected step, away from its edges, to split it.');
      return;
    }
    setSteps(next);
  }

  addAngleBtn.addEventListener('click', () => {
    setSteps(addAngleStep(p.steps));
    select(p.steps.length - 1, false);
  });

  // ---------------------------------------------------------------- pack-level fields & file actions
  nameIn.addEventListener('input', () => {
    p.name = nameIn.value;
    changed();
  });
  descIn.addEventListener('input', () => {
    p.description = descIn.value;
    changed();
  });

  packSel.addEventListener('change', async () => {
    if (dirty() && !confirm('Discard unsaved changes?')) {
      packSel.value = p.id;
      return;
    }
    const next = packs.find((x) => x.id === packSel.value) ?? (await getPack(packSel.value));
    if (next) load(next);
    history.replaceState(null, '', `#/edit?id=${encodeURIComponent(packSel.value)}`);
  });

  dupBtn.addEventListener('click', () => {
    const copy = clone(p);
    copy.id = uid();
    copy.name = `${p.name} (copy)`;
    copy.createdAt = new Date().toISOString();
    copy.version = 2;
    load(copy, false);
    saved = '';
    void fillPacks();
    toast('Editing a copy. Save to keep it.');
  });

  importBtn.addEventListener('click', () => importIn.click());
  importIn.addEventListener('change', async () => {
    const f = importIn.files?.[0];
    importIn.value = '';
    if (!f) return;
    try {
      const { pack: next, video } = await readPackFile(f);
      if (isBuiltIn(next.id) || (await getPack(next.id))) {
        next.id = uid();
        next.name = `${next.name} (copy)`;
      }
      pendingVideo = null;
      if (video) {
        next.source.mediaId = next.source.mediaId ?? uid('media');
        pendingVideo = { id: next.source.mediaId, video };
      }
      load(next, false);
      saved = '';
      void fillPacks();
      toast(`Imported “${next.name}”${video ? ' with its video' : ''}: review it, then Save.`);
    } catch (e) {
      toast(e instanceof PackError ? e.message : `Could not read that file: ${(e as Error).message}`, 'err', 6000);
    }
  });

  exportBtn.addEventListener('click', async () => {
    const out: SkillPack = { ...p, version: 2, frames: compactFrames(p.frames) };
    exportBtn.disabled = true;
    try {
      const x = await exportPack(out);
      downloadBlob(x.name, x.blob);
      if (x.withVideo) toast(`Exported with its video (${(x.blob.size / 1048576).toFixed(1)} MB zip).`);
    } catch (e) {
      toast(`Could not export: ${(e as Error).message}`, 'err', 6000);
    } finally {
      exportBtn.disabled = false;
    }
  });

  saveBtn.addEventListener('click', async () => {
    const issues = validateSteps(p);
    if (issues.length) return toast(issues[0], 'err');
    try {
      p.version = 2;
      p.name = p.name.trim() || 'Untitled skill';
      p.steps = p.steps.map((s, i) => ({ ...s, index: i, label: s.label.trim() || `Step ${i + 1}` }));
      const clean = parsePack(JSON.parse(JSON.stringify(p)));
      clean.id = p.id;
      if (pendingVideo && clean.source.mediaId === pendingVideo.id) {
        clean.source.mediaId = await keepVideo(clean, pendingVideo.video);
        pendingVideo = null;
      }
      await savePack(clean);
      p = clean;
      saved = JSON.stringify(p);
      chooseActive(p.id);
      await fillPacks();
      renderAll();
      changed();
      toast(`Saved “${p.name}”.`);
    } catch (e) {
      toast(`Could not save: ${(e as Error).message}`, 'err');
    }
  });

  const onUnload = (e: BeforeUnloadEvent) => {
    if (dirty()) e.preventDefault();
  };
  window.addEventListener('beforeunload', onUnload);

  // ---------------------------------------------------------------- drawing
  function stepAtFrame(f: number): number {
    return p.steps.findIndex((s) => s.end > s.start && f >= s.start && f < s.end);
  }

  function draw(): void {
    drawStage();
    drawTimeline();
    const n = p.frames.length;
    const si = stepAtFrame(ph);
    frameRead.textContent = n ? `FRAME ${ph + 1}/${n} · ${fmtTime(p.frames[ph]?.t ?? 0)}${si >= 0 ? ` · STEP ${si + 1}` : ''}` : 'NO EXPERT MOTION · ANGLE STEPS ONLY';
    playBtn.disabled = !n;
    playBtn.hidden = !n;
    tlWrap.hidden = !n;
  }

  function drawStage(): void {
    const a = aspect();
    stage.style.aspectRatio = String(p.frames.length ? a : 4 / 3);
    const vw = fitCanvas(stage, p.frames.length ? a : 4 / 3, false);
    const ctx = stage.getContext('2d')!;
    ctx.fillStyle = COLORS.paper;
    ctx.fillRect(0, 0, vw.w, vw.h);
    drawGrid(ctx, vw, 24);
    drawRulers(ctx, { ...vw, mirror: false });
    const s = p.steps[sel];
    if (!p.frames.length || (s && s.angle && s.end <= s.start)) {
      if (s?.angle) drawBendTarget(ctx, vw, s.angle.target, s.angle.tol, s.angle.holdSec);
      return;
    }
    const f = p.frames[Math.min(ph, p.frames.length - 1)];
    const si = stepAtFrame(ph);
    // frame every hand in the recording, so the preview is zoomed but steady
    if (!box) box = handsBox(p);
    const b = box;
    for (const hd of f?.hands ?? []) {
      const lm = hd.lm.map((x, j) => (j % 3 === 0 ? (x - b.cx) * b.zoom + 0.5 : j % 3 === 1 ? (x - b.cy) * b.zoom + 0.5 : x));
      drawHand(ctx, lm, vw, { color: si >= 0 ? COLORS.expert : COLORS.ink3, width: 1.8, fill: true });
    }
    tag(ctx, vw, 10 * vw.dpr, 20 * vw.dpr, si >= 0 ? `STEP ${si + 1} · ${p.steps[si].label.toUpperCase()}` : 'BETWEEN STEPS (NOT COACHED)', si >= 0 ? COLORS.expert : COLORS.ink3, 10);
  }

  function frameX(f: number, W: number): number {
    return (f / Math.max(1, p.frames.length - 1)) * W;
  }

  function drawTimeline(): void {
    const n = p.frames.length;
    if (!n) return;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const cssW = timeline.clientWidth || 600;
    const cssH = 150;
    timeline.width = Math.round(cssW * dpr);
    timeline.height = Math.round(cssH * dpr);
    const W = timeline.width;
    const H = timeline.height;
    const ctx = timeline.getContext('2d')!;
    ctx.clearRect(0, 0, W, H);
    const top = 18 * dpr;
    const bottom = H - 22 * dpr;
    const view = { w: W, h: H, dpr, mirror: false };
    // time axis
    ctx.strokeStyle = 'rgba(205,225,248,0.35)';
    ctx.fillStyle = 'rgba(205,225,248,0.55)';
    ctx.font = `${9 * dpr}px ${MONO}`;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(0, bottom + 0.5);
    ctx.lineTo(W, bottom + 0.5);
    ctx.stroke();
    const dur = p.frames[n - 1].t || 1;
    const tick = dur > 60 ? 10 : dur > 20 ? 5 : 1;
    for (let t = 0; t <= dur + 1e-6; t += tick) {
      const x = Math.round((t / dur) * W) + 0.5;
      ctx.beginPath();
      ctx.moveTo(x, bottom);
      ctx.lineTo(x, bottom + 6 * dpr);
      ctx.stroke();
      ctx.fillText(`${Math.round(t)}s`, x + 2 * dpr, bottom + 15 * dpr);
    }
    // bands + handles
    p.steps.forEach((s, i) => {
      if (s.end <= s.start) return;
      const x0 = frameX(s.start, W);
      const x1 = frameX(s.end - 1, W);
      const on = i === sel;
      ctx.fillStyle = on ? 'rgba(95,208,255,0.24)' : i % 2 ? 'rgba(231,240,250,0.08)' : 'rgba(95,208,255,0.11)';
      ctx.fillRect(x0, top, Math.max(1, x1 - x0), bottom - top);
      ctx.strokeStyle = on ? COLORS.expert : 'rgba(95,208,255,0.6)';
      ctx.lineWidth = (on ? 2 : 1) * dpr;
      for (const x of [x0, x1]) {
        ctx.beginPath();
        ctx.moveTo(Math.round(x) + 0.5, top - 6 * dpr);
        ctx.lineTo(Math.round(x) + 0.5, bottom);
        ctx.stroke();
        // grip
        ctx.fillStyle = on ? COLORS.expert : 'rgba(95,208,255,0.7)';
        ctx.fillRect(x - 3 * dpr, top - 8 * dpr, 6 * dpr, 8 * dpr);
      }
      tag(ctx, view, x0 + 5 * dpr, top + 13 * dpr, `${String(i + 1).padStart(2, '0')}${s.angle ? ' ∠' : ''}`, COLORS.expert, 9);
    });
    // motion energy
    if (energy.length) {
      let max = 0;
      for (const e of energy) max = Math.max(max, e);
      max = max || 1;
      ctx.strokeStyle = COLORS.ink;
      ctx.lineWidth = 1.2 * dpr;
      ctx.beginPath();
      for (let i = 0; i < energy.length; i++) {
        const x = frameX(i, W);
        const y = bottom - (energy[i] / max) * (bottom - top - 18 * dpr);
        if (i) ctx.lineTo(x, y);
        else ctx.moveTo(x, y);
      }
      ctx.stroke();
    }
    // playhead
    const x = Math.round(frameX(ph, W)) + 0.5;
    ctx.strokeStyle = COLORS.attn;
    ctx.lineWidth = 1.5 * dpr;
    ctx.beginPath();
    ctx.moveTo(x, 0);
    ctx.lineTo(x, bottom);
    ctx.stroke();
  }

  // ---------------------------------------------------------------- timeline interaction
  function frameFromEvent(e: PointerEvent): number {
    const r = timeline.getBoundingClientRect();
    const n = p.frames.length;
    return Math.max(0, Math.min(n - 1, Math.round(((e.clientX - r.left) / r.width) * (n - 1))));
  }

  function hitEdge(e: PointerEvent): { i: number; edge: 'start' | 'end' } | null {
    const r = timeline.getBoundingClientRect();
    const x = e.clientX - r.left;
    let best: { i: number; edge: 'start' | 'end'; d: number } | null = null;
    p.steps.forEach((s, i) => {
      if (s.end <= s.start) return;
      for (const edge of ['start', 'end'] as const) {
        const f = edge === 'start' ? s.start : s.end - 1;
        const d = Math.abs((f / Math.max(1, p.frames.length - 1)) * r.width - x);
        if (d <= HANDLE_PX && (!best || d < best.d)) best = { i, edge, d };
      }
    });
    return best ? { i: (best as { i: number }).i, edge: (best as { edge: 'start' | 'end' }).edge } : null;
  }

  timeline.addEventListener('pointerdown', (e) => {
    if (!p.frames.length) return;
    timeline.setPointerCapture(e.pointerId);
    const edge = readOnly ? null : hitEdge(e);
    if (edge) {
      drag = edge;
      if (sel !== edge.i) select(edge.i, false);
      return;
    }
    ph = frameFromEvent(e);
    const si = stepAtFrame(ph);
    if (si >= 0 && si !== sel) select(si, false);
    draw();
  });
  timeline.addEventListener('pointermove', (e) => {
    if (drag) {
      const f = frameFromEvent(e);
      p.steps = moveBoundary(p.steps, drag.i, drag.edge, drag.edge === 'end' ? f + 1 : f, p.frames.length);
      ph = f;
      renderTable();
      draw();
      changed();
      return;
    }
    if (e.buttons & 1) {
      ph = frameFromEvent(e);
      draw();
      return;
    }
    timeline.style.cursor = !readOnly && hitEdge(e) ? 'ew-resize' : 'pointer';
  });
  timeline.addEventListener('pointerup', () => {
    if (drag) renderDetail();
    drag = null;
  });

  timeline.addEventListener('keydown', (e) => {
    const n = p.frames.length;
    if (!n) return;
    if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') {
      e.preventDefault();
      ph = Math.max(0, Math.min(n - 1, ph + (e.key === 'ArrowRight' ? 1 : -1) * (e.shiftKey ? p.fps : 1)));
      draw();
    } else if ((e.key === '[' || e.key === ']') && !readOnly) {
      p.steps = moveBoundary(p.steps, sel, e.key === '[' ? 'start' : 'end', e.key === '[' ? ph : ph + 1, n);
      refresh();
    } else if (e.key === ' ') {
      e.preventDefault();
      togglePlay();
    }
  });

  function togglePlay(): void {
    playing = !playing;
    playBtn.textContent = playing ? 'Pause' : 'Play';
    if (!playing) return;
    let last = performance.now();
    let acc = 0;
    const loop = (now: number) => {
      if (!playing) return;
      acc += ((now - last) / 1000) * p.fps;
      last = now;
      if (acc >= 1) {
        ph = (ph + Math.floor(acc)) % Math.max(1, p.frames.length);
        acc -= Math.floor(acc);
        draw();
      }
      raf = requestAnimationFrame(loop);
    };
    raf = requestAnimationFrame(loop);
  }
  playBtn.addEventListener('click', () => togglePlay());

  const onResize = () => draw();
  window.addEventListener('resize', onResize);

  tlWrap.append(
    h(
      'div',
      { class: 'frame-head', style: 'margin:0 0 6px' },
      h('span', { class: 'label' }, 'FIG. 3 — ', h('b', {}, 'Steps on the expert timeline')),
      h('span', { class: 'legend' }, h('span', { class: 'le' }, h('i'), 'motion'), h('span', { class: 'ex' }, h('i'), 'step · drag edges'), h('span', { class: 'at' }, h('i'), 'playhead')),
    ),
    timeline,
  );
  load(p);
  // unsaved edits survive switching sheets (the router cannot stop a tab change)
  try {
    const d = JSON.parse(sessionStorage.getItem(DRAFT_KEY) ?? 'null') as { saved: string; pack: SkillPack } | null;
    if (d && (!wanted || wanted === d.pack.id)) {
      load(d.pack, false);
      saved = d.saved;
      changed();
      toast('Restored your unsaved edits.');
    }
  } catch {
    /* no draft */
  }
  sessionStorage.removeItem(DRAFT_KEY);
  await fillPacks();

  return () => {
    if (dirty()) sessionStorage.setItem(DRAFT_KEY, JSON.stringify({ saved, pack: p }));
    playing = false;
    cancelAnimationFrame(raf);
    window.removeEventListener('resize', onResize);
    window.removeEventListener('beforeunload', onUnload);
  };
}

function handsBox(p: SkillPack): { cx: number; cy: number; zoom: number } {
  let x0 = 1;
  let y0 = 1;
  let x1 = 0;
  let y1 = 0;
  for (const f of p.frames)
    for (const hd of f.hands)
      for (let j = 0; j < 21; j++) {
        x0 = Math.min(x0, hd.lm[j * 3]);
        x1 = Math.max(x1, hd.lm[j * 3]);
        y0 = Math.min(y0, hd.lm[j * 3 + 1]);
        y1 = Math.max(y1, hd.lm[j * 3 + 1]);
      }
  if (x1 <= x0) return { cx: 0.5, cy: 0.5, zoom: 1 };
  return { cx: (x0 + x1) / 2, cy: (y0 + y1) / 2, zoom: Math.min(4, 0.8 / Math.max(x1 - x0, y1 - y0)) };
}
