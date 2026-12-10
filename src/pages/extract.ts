/**
 * SHEET 02 — Expert extractor.
 * Load a tutorial video → sample frames → MediaPipe Hands (+ scene-cut detection) → clean up →
 * split into steps (at pauses, by a step count, or at the author's marks) → label → save the
 * skill pack, with the video kept on this device for the coach.
 */
import { CutDetector, findCuts, THUMB_H, THUMB_W, toLuma } from '../core/cuts';
import { expertFixture, FIXTURE_ASPECT } from '../core/fixture';
import { HandSideStabilizer } from '../core/handAssign';
import { segmentAtMarks, segmentByCount, segmentByPauses, stepQuality, type Segmentation } from '../core/segment';
import { compactFrames, stepsFromSegments, uid } from '../core/skillpack';
import { fillGaps, smoothFrames } from '../core/smooth';
import type { ExpertView, HandFrame, SkillPack, Step } from '../core/types';
import { chooseActive } from '../packs';
import { saveMedia, savePack } from '../store/db';
import { download, fmtTime, h, segButtons, toast } from '../ui/dom';
import { COLORS, drawGrid, drawHand, drawHandBox, drawJointAngles, fitCanvas, MONO, tag } from '../ui/draw';
import type { HandTracker } from '../vision/handTracker';

interface Source {
  name: string;
  url: string | null; // null for the synthetic sample
  file: File | null;
  width: number;
  height: number;
  duration: number;
}

type SplitMode = 'auto' | 'count' | 'marks';

const STEP_TINTS = ['rgba(95,208,255,0.16)', 'rgba(231,240,250,0.10)'];
/** videos larger than this are not kept by default (the coach still works without them) */
const KEEP_VIDEO_MAX = 400 * 1024 * 1024;

export function mount(root: HTMLElement): () => void {
  let src: Source | null = null;
  let frames: HandFrame[] = [];
  let seg: Segmentation | null = null;
  let steps: Step[] = [];
  let cuts: number[] = [];
  let marks: number[] = []; // frame indices
  let mode: SplitMode = 'auto';
  let count = 5;
  let fps = 15;
  let view: ExpertView = 'facing';
  let sensitivity = 0.3;
  let minPause = 0.4;
  let playhead = 0; // seconds
  let busy = false;
  let abort = false;
  let raf = 0;
  let tracker: HandTracker | null = null;
  /** the video already stored for this source (saving twice must not store it twice) */
  let savedMediaId: string | null = null;

  // ---------------------------------------------------------------- elements
  const video = h('video', { muted: true, playsinline: true, preload: 'auto', class: 'ex-video' });
  const overlay = h('canvas', { class: 'ex-overlay' });
  const stageEmpty = h(
    'div',
    { class: 'stage-empty' },
    h('div', { class: 'label' }, 'NO SOURCE LOADED'),
    h('div', { class: 'dim', style: 'max-width:36ch' }, 'Drop a tutorial video on the panel at right, or load the synthetic sample to explore the tools.'),
  );
  const hud = h('div', { class: 'stage-hud' }, h('span', {}, 'SRC —'), h('span', {}, 'T 0:00.0'));
  const stage = h('div', { class: 'stage ex-stage' }, video, overlay, stageEmpty, hud);
  const timeline = h('canvas', { class: 'timeline', tabindex: 0, 'aria-label': 'Timeline: motion energy, steps, scene cuts and marks. Click to seek; arrow keys step frames; M marks a step boundary.' });

  const fileIn = h('input', { type: 'file', accept: 'video/*' });
  const drop = h(
    'label',
    { class: 'file-drop' },
    fileIn,
    h('span', { class: 'label' }, 'Load tutorial video'),
    h('span', { class: 'dim', style: 'font-size:12px' }, 'Drop a file or click · stays on this device'),
  );
  const srcMeta = h('div', { class: 'mono dim', style: 'font-size:11px' }, '—');

  const fpsSeg = segButtons(['10', '15', '30'], '15', (v) => (fps = Number(v)));
  const viewSeg = segButtons(['facing', 'pov'], 'facing', (v) => {
    view = v as ExpertView;
    if (frames.length) resegment();
  });
  const extractBtn = h('button', { class: 'btn primary', disabled: true }, 'Extract landmarks');
  const cancelBtn = h('button', { class: 'btn', hidden: true }, 'Cancel');
  const sampleBtn = h('button', { class: 'btn' }, 'Load synthetic sample');
  const meter = h('div', { class: 'meter expert' }, h('i'));
  const status = h('div', { class: 'mono dim', style: 'font-size:11px;min-height:16px' }, 'Idle.');

  // C · Steps: how to split
  const modeSeg = segButtons(['auto', 'count', 'marks'], 'auto', (v) => setMode(v as SplitMode));
  const sensIn = h('input', { type: 'range', min: 0.05, max: 0.8, step: 0.01, value: sensitivity, 'aria-label': 'Pause sensitivity' });
  const sensVal = h('span', { class: 'num dim' }, sensitivity.toFixed(2));
  const pauseIn = h('input', { type: 'range', min: 0.15, max: 1.5, step: 0.05, value: minPause, 'aria-label': 'Minimum pause' });
  const pauseVal = h('span', { class: 'num dim' }, `${minPause.toFixed(2)} s`);
  const countVal = h('span', { class: 'num ex-count' }, String(count));
  const countDown = h('button', { class: 'btn small', 'aria-label': 'Fewer steps' }, '−');
  const countUp = h('button', { class: 'btn small', 'aria-label': 'More steps' }, '+');
  const markBtn = h('button', { class: 'btn small', title: 'Mark the end of a step at the playhead (M)' }, 'Mark ', h('span', { class: 'k' }, 'M'));
  const clearMarks = h('button', { class: 'btn small', disabled: true }, 'Clear marks');
  const markInfo = h('span', { class: 'dim mono', style: 'font-size:11px' }, 'no marks');
  const autoRows = [h('span', { class: 'label' }, 'Sensitivity'), h('div', { class: 'row', style: 'flex-wrap:nowrap' }, sensIn, sensVal), h('span', { class: 'label' }, 'Min pause'), h('div', { class: 'row', style: 'flex-wrap:nowrap' }, pauseIn, pauseVal)];
  const countRows = [h('span', { class: 'label' }, 'Steps'), h('div', { class: 'row', style: 'flex-wrap:nowrap' }, countDown, countVal, countUp, h('span', { class: 'dim', style: 'font-size:12px' }, 'split where motion dips most'))];
  const markRows = [h('span', { class: 'label' }, 'Marks'), h('div', { class: 'row' }, markBtn, clearMarks, markInfo)];
  const modeHelp = h('div', { class: 'dim ex-modehelp' }, '');
  const cutInfo = h('div', { class: 'mono dim', style: 'font-size:11px;margin-top:8px' }, '');
  const splitHint = h('div', { class: 'note warn ex-hint', hidden: true });

  const stepsBody = h('tbody');
  const splitBtn = h('button', { class: 'btn small', disabled: true }, 'Split at playhead');
  const nameIn = h('input', { type: 'text', value: 'Square knot', 'aria-label': 'Skill name' });
  const keepIn = h('input', { type: 'checkbox' });
  keepIn.checked = true;
  const keepLabel = h('span', {}, 'Keep the video with the pack');
  const keepRow = h('label', { class: 'check', title: 'The coach plays each step’s clip next to the live view. Stored in this browser only.', hidden: true }, keepIn, keepLabel);
  const saveBtn = h('button', { class: 'btn primary', disabled: true }, 'Save & coach');
  const editBtn = h('button', { class: 'btn', disabled: true, title: 'Save, then fine-tune boundaries, tolerances and tips in the pack editor' }, 'Save & edit');
  const dlBtn = h('button', { class: 'btn', disabled: true }, 'Download JSON');
  const summary = h('div', { class: 'mono dim', style: 'font-size:11px' }, '');

  root.append(
    h('h1', { class: 'sheet-title' }, h('span', { class: 'no' }, 'SHEET 02'), 'Expert extractor'),
    h('p', { class: 'lede' }, 'Turns one tutorial video into a skill pack: per-frame 3D hand landmarks, split into steps where the expert pauses, into a number of steps you choose, or where you mark them while watching.'),
    h(
      'div',
      { class: 'ex-grid' },
      h(
        'div',
        { class: 'stack' },
        stage,
        h(
          'div',
          { class: 'frame', style: 'padding:10px 12px 8px' },
          h(
            'div',
            { class: 'frame-head', style: 'margin:0 0 6px' },
            h('span', { class: 'label' }, 'FIG. 2 — ', h('b', {}, 'Motion energy & steps')),
            h('span', { class: 'legend' }, h('span', { class: 'le' }, h('i'), 'energy'), h('span', { class: 'ex' }, h('i'), 'step'), h('span', { class: 'at' }, h('i'), 'pause θ / mark'), h('span', { class: 'cut' }, h('i'), 'cut')),
          ),
          timeline,
        ),
      ),
      h(
        'div',
        { class: 'stack' },
        h('section', { class: 'frame' }, h('div', { class: 'frame-head' }, h('span', { class: 'label' }, 'A · ', h('b', {}, 'Source'))), drop, h('div', { style: 'margin-top:8px' }, srcMeta)),
        h(
          'section',
          { class: 'frame' },
          h('div', { class: 'frame-head' }, h('span', { class: 'label' }, 'B · ', h('b', {}, 'Extraction'))),
          h(
            'div',
            { class: 'ex-form' },
            h('span', { class: 'label' }, 'Sample rate'),
            h('div', { class: 'row' }, fpsSeg.el, h('span', { class: 'dim mono', style: 'font-size:11px' }, 'fps')),
            h('span', { class: 'label' }, 'Camera'),
            h('div', { class: 'row' }, viewSeg.el, h('span', { class: 'dim', style: 'font-size:12px' }, 'expert faces camera / first-person')),
          ),
          h('div', { class: 'row', style: 'margin:12px 0 10px' }, extractBtn, cancelBtn, sampleBtn),
          meter,
          h('div', { style: 'margin-top:6px' }, status),
        ),
        h(
          'section',
          { class: 'frame' },
          h('div', { class: 'frame-head' }, h('span', { class: 'label' }, 'C · ', h('b', {}, 'Steps'))),
          h('div', { class: 'ex-form' }, h('span', { class: 'label' }, 'Split'), h('div', { class: 'row' }, modeSeg.el), ...autoRows, ...countRows, ...markRows),
          modeHelp,
          cutInfo,
        ),
      ),
    ),
    h(
      'section',
      { style: 'margin-top:22px' },
      h('h2', { class: 'part' }, h('span', { class: 'tag' }, 'SCHEDULE B'), 'Steps'),
      splitHint,
      h(
        'table',
        { class: 'spec steps-table' },
        h(
          'thead',
          {},
          h(
            'tr',
            {},
            h('th', { class: 'n' }, 'No.'),
            h('th', {}, 'Label'),
            h('th', {}, 'Tip (spoken when stuck)'),
            h('th', { class: 'n' }, 'In'),
            h('th', { class: 'n' }, 'Out'),
            h('th', { class: 'n' }, 'Dur'),
            h('th', { class: 'n', title: 'Frames with both hands found' }, 'Hands'),
            h('th', {}, ''),
          ),
        ),
        stepsBody,
      ),
      h(
        'div',
        { class: 'row ex-save', style: 'margin-top:14px' },
        splitBtn,
        h('span', { style: 'flex:1' }),
        keepRow,
        h('label', { class: 'field', style: 'width:260px' }, h('span', { class: 'label' }, 'Skill name'), nameIn),
        h('div', { class: 'row', style: 'align-self:end' }, dlBtn, editBtn, saveBtn),
      ),
      h('div', { style: 'margin-top:8px' }, summary),
    ),
  );

  // ---------------------------------------------------------------- source loading
  function setSource(s: Source | null): void {
    if (src?.url) URL.revokeObjectURL(src.url);
    src = s;
    frames = [];
    seg = null;
    steps = [];
    cuts = [];
    marks = [];
    savedMediaId = null;
    playhead = 0;
    stageEmpty.hidden = !!s;
    extractBtn.disabled = !s || !s.url;
    srcMeta.textContent = s ? `${s.name} · ${s.width}×${s.height} · ${fmtTime(s.duration)}${s.file ? ` · ${mb(s.file.size)}` : ''}` : '—';
    hud.firstElementChild!.textContent = s ? `SRC ${s.name.toUpperCase()}` : 'SRC —';
    keepRow.hidden = !s?.file;
    if (s?.file) {
      keepIn.checked = s.file.size <= KEEP_VIDEO_MAX;
      keepLabel.textContent = `Keep the video with the pack (${mb(s.file.size)})`;
    }
    renderMode();
    renderSteps();
    drawAll();
  }

  function loadFile(f: File): void {
    if (busy) return;
    if (!f.type.startsWith('video/') && !/\.(mp4|webm|mov|m4v|ogv|mkv)$/i.test(f.name)) {
      toast('That does not look like a video file.', 'err');
      return;
    }
    const url = URL.createObjectURL(f);
    video.src = url;
    video.hidden = false;
    status.textContent = 'Reading video…';
    video.onloadedmetadata = () => {
      if (!Number.isFinite(video.duration) || video.duration <= 0) {
        toast('Could not read the video duration.', 'err');
        return;
      }
      setSource({ name: f.name, url, file: f, width: video.videoWidth, height: video.videoHeight, duration: video.duration });
      status.textContent = 'Ready. Choose a sample rate and extract.';
      nameIn.value = f.name.replace(/\.[^.]+$/, '').replace(/[-_]+/g, ' ');
    };
    video.onerror = () => toast('This browser cannot decode that video. Try an MP4 (H.264) or WebM.', 'err', 6000);
  }

  fileIn.addEventListener('change', () => fileIn.files?.[0] && loadFile(fileIn.files[0]));
  drop.addEventListener('dragover', (e) => (e.preventDefault(), drop.classList.add('over')));
  drop.addEventListener('dragleave', () => drop.classList.remove('over'));
  drop.addEventListener('drop', (e) => {
    e.preventDefault();
    drop.classList.remove('over');
    const f = e.dataTransfer?.files?.[0];
    if (f) loadFile(f);
  });

  sampleBtn.addEventListener('click', () => {
    if (busy) return;
    video.removeAttribute('src');
    video.load();
    video.hidden = true;
    const { pack } = expertFixture();
    setSource({ name: 'synthetic-square-knot', url: null, file: null, width: 1280, height: 720, duration: pack.source.durationSec });
    fps = pack.fps;
    fpsSeg.set(String(fps));
    frames = pack.frames;
    nameIn.value = 'Square knot (sample)';
    status.textContent = `Loaded ${frames.length} synthetic frames.`;
    resegment();
  });

  // ---------------------------------------------------------------- extraction
  function seek(t: number): Promise<void> {
    return new Promise((res) => {
      if (Math.abs(video.currentTime - t) < 1e-3 && video.readyState >= 2) return res();
      const done = () => {
        clearTimeout(to);
        video.removeEventListener('seeked', done);
        res();
      };
      const to = setTimeout(done, 3000);
      video.addEventListener('seeked', done);
      video.currentTime = t;
    });
  }

  const thumbCanvas = document.createElement('canvas');
  thumbCanvas.width = THUMB_W;
  thumbCanvas.height = THUMB_H;
  /** A 48 × 27 grayscale copy of the current video frame, for scene-cut detection. */
  function thumbnail(): Uint8Array | null {
    try {
      const c = thumbCanvas.getContext('2d', { willReadFrequently: true })!;
      c.drawImage(video, 0, 0, THUMB_W, THUMB_H);
      return toLuma(c.getImageData(0, 0, THUMB_W, THUMB_H).data);
    } catch {
      return null;
    }
  }

  extractBtn.addEventListener('click', async () => {
    if (!src?.url || busy) return;
    busy = true;
    abort = false;
    extractBtn.disabled = true;
    sampleBtn.disabled = true;
    cancelBtn.hidden = false;
    video.pause();
    try {
      status.textContent = 'Loading MediaPipe Hands…';
      if (!tracker) {
        const { HandTracker } = await import('../vision/handTracker');
        tracker = await HandTracker.create({ minConfidence: 0.4 });
      }
      // Exact seeks to every sample time. (Detecting on frames while the video plays is faster
      // but not reliable: in Chrome the frame MediaPipe receives from a playing video can lag or
      // differ from the one presented, and on a real tutorial it lost the second hand for 6 s.)
      const stab = new HandSideStabilizer();
      const det = new CutDetector({ fps });
      const n = Math.floor(src.duration * fps) + 1;
      const out: HandFrame[] = [];
      const t0 = performance.now();
      let withHands = 0;
      let thumbsOk = true;
      for (let i = 0; i < n && !abort; i++) {
        const t = Math.min(src.duration - 0.001, i / fps);
        await seek(t);
        const hands = stab.assign(tracker.detect(video, t * 1000));
        if (hands.length) withHands++;
        out.push({ t, hands });
        const th = thumbsOk ? thumbnail() : null;
        if (th) det.push(th, hands);
        else thumbsOk = false;
        if (i % 3 === 0 || i === n - 1) {
          const el = (performance.now() - t0) / 1000;
          (meter.firstElementChild as HTMLElement).style.width = `${((i + 1) / n) * 100}%`;
          const rate = (i + 1) / Math.max(el, 1e-3);
          const eta = Math.max(0, (n - i - 1) / rate);
          status.textContent = `Frame ${i + 1}/${n} · ${rate.toFixed(1)} fps · ~${Math.ceil(eta)} s left · hands in ${Math.round((withHands / (i + 1)) * 100)}% · ${tracker.delegate}`;
          playhead = t;
          frames = out;
          drawAll(out[out.length - 1]);
        }
      }
      if (abort) {
        status.textContent = 'Cancelled.';
        frames = [];
      } else {
        frames = smoothFrames(fillGaps(out, Math.round(fps * 0.2)), 1);
        cuts = thumbsOk ? findCuts(det.scores(), { fps }) : [];
        const pct = Math.round((withHands / Math.max(1, n)) * 100);
        const el = (performance.now() - t0) / 1000;
        status.textContent = `Done: ${n} frames in ${el.toFixed(0)} s, hands found in ${pct}% (${tracker.delegate}).`;
        if (pct < 50) toast('Hands were found in under half of the frames — results may be poor. Better lighting or a closer shot helps.', 'err', 7000);
        resegment();
        setPlayhead(0);
      }
    } catch (e) {
      console.error(e);
      status.textContent = 'Extraction failed.';
      toast(`Extraction failed: ${(e as Error).message}`, 'err', 7000);
    } finally {
      busy = false;
      extractBtn.disabled = !src?.url;
      sampleBtn.disabled = false;
      cancelBtn.hidden = true;
      drawAll();
    }
  });
  cancelBtn.addEventListener('click', () => (abort = true));

  // ---------------------------------------------------------------- segmentation & steps
  function aspect(): number {
    return src ? src.width / src.height : FIXTURE_ASPECT;
  }

  function setMode(m: SplitMode): void {
    mode = m;
    modeSeg.set(m);
    renderMode();
    resegment();
  }

  function renderMode(): void {
    for (const el of autoRows) el.hidden = mode !== 'auto';
    for (const el of countRows) el.hidden = mode !== 'count';
    for (const el of markRows) el.hidden = mode !== 'marks';
    modeHelp.textContent =
      mode === 'auto'
        ? 'A new step starts wherever the expert holds still for the minimum pause.'
        : mode === 'count'
          ? 'For tutorials without clear pauses: the boundaries go where the motion dips most, spaced out evenly.'
          : 'Play the video and press M (or Mark) where each step ends. Marks snap to the nearest moment of least motion.';
    markInfo.textContent = marks.length ? `${marks.length} mark${marks.length > 1 ? 's' : ''} · ${marks.length + 1} steps` : 'no marks yet';
    clearMarks.disabled = !marks.length;
    countVal.textContent = String(count);
    countDown.disabled = count <= 2;
    countUp.disabled = count >= 16;
    cutInfo.textContent = !frames.length ? '' : cuts.length ? `${cuts.length} scene cut${cuts.length > 1 ? 's' : ''} found (${cuts.map((c) => fmtTime(frames[c]?.t ?? c / fps)).join(', ')}) · no step spans a cut` : src?.url ? 'No scene cuts found.' : '';
  }

  function resegment(): void {
    if (!frames.length) return;
    const base = { fps, aspect: aspect(), view, cuts };
    seg =
      mode === 'count'
        ? segmentByCount(frames, { ...base, count })
        : mode === 'marks'
          ? segmentAtMarks(frames, marks, base)
          : segmentByPauses(frames, { ...base, sensitivity, minPause });
    steps = stepsFromSegments(seg.steps, steps.length === seg.steps.length ? steps : undefined, { squareKnot: !src?.url });
    renderMode();
    renderSteps();
    drawAll();
  }

  sensIn.addEventListener('input', () => {
    sensitivity = Number(sensIn.value);
    sensVal.textContent = sensitivity.toFixed(2);
    resegment();
  });
  pauseIn.addEventListener('input', () => {
    minPause = Number(pauseIn.value);
    pauseVal.textContent = `${minPause.toFixed(2)} s`;
    resegment();
  });
  countDown.addEventListener('click', () => {
    count = Math.max(2, count - 1);
    resegment();
  });
  countUp.addEventListener('click', () => {
    count = Math.min(16, count + 1);
    resegment();
  });

  function addMark(): void {
    if (!frames.length || busy) return;
    const f = Math.round(playhead * fps);
    if (marks.some((m) => Math.abs(m - f) < fps * 0.4)) return; // a double tap
    marks = [...marks, f].sort((a, b) => a - b);
    if (mode !== 'marks') setMode('marks');
    else resegment();
    toast(`Marked ${fmtTime(playhead)} · ${marks.length + 1} steps`, 'info', 1200);
  }
  markBtn.addEventListener('click', addMark);
  clearMarks.addEventListener('click', () => {
    marks = [];
    resegment();
  });

  function reindex(): void {
    steps = steps.map((s, i) => ({ ...s, index: i }));
    renderSteps();
    drawAll();
  }

  function renderSteps(): void {
    const ready = steps.length > 0;
    saveBtn.disabled = !ready;
    editBtn.disabled = !ready;
    dlBtn.disabled = !ready;
    splitBtn.disabled = !ready;
    splitHint.hidden = true;
    if (!ready) {
      const anyHands = frames.some((f) => f.hands.length);
      const msg = !frames.length
        ? 'Steps appear here after extraction.'
        : !anyHands
          ? 'No hands were detected in this video. Try a closer, brighter shot with both hands visible.'
          : mode === 'auto'
            ? 'No pauses found. Lower the sensitivity or the minimum pause, or split by a step count.'
            : 'No steps yet.';
      stepsBody.replaceChildren(h('tr', {}, h('td', { colspan: 8, class: 'dim', style: 'padding:14px 8px' }, msg)));
      summary.textContent = '';
      return;
    }
    const cur = stepAt(playhead);
    const twoHanded = frames.filter((f) => f.hands.length >= 2).length > frames.filter((f) => f.hands.length === 1).length;
    stepsBody.replaceChildren(
      ...steps.map((s, i) => {
        const label = h('input', { type: 'text', value: s.label, 'aria-label': `Step ${i + 1} label` });
        label.addEventListener('input', () => (steps[i].label = label.value));
        const tip = h('input', { type: 'text', value: s.tip ?? '', placeholder: 'optional', 'aria-label': `Step ${i + 1} tip` });
        tip.addEventListener('input', () => (steps[i].tip = tip.value || undefined));
        const q = stepQuality(frames, s, seg?.energy);
        const flag = twoHanded && q.both < 0.5 ? 'ONE HAND' : q.any < 0.5 ? 'FEW HANDS' : q.motion < 0.15 ? 'STILL' : '';
        const why = flag === 'ONE HAND' ? 'Both hands are visible in under half of this step: probably a close-up or a cut-away, not part of the skill.' : flag === 'FEW HANDS' ? 'Hands were found in under half of this step.' : flag === 'STILL' ? 'Almost no motion: the expert may be talking, not demonstrating.' : '';
        return h(
          'tr',
          { class: i === cur ? 'on' : '' },
          h('td', { class: 'n mono' }, String(i + 1).padStart(2, '0')),
          h('td', { style: 'min-width:200px' }, label),
          h('td', { style: 'min-width:200px' }, tip),
          h('td', { class: 'n' }, h('button', { class: 'linkish', onclick: () => setPlayhead(frames[s.start]?.t ?? 0) }, fmtTime(frames[s.start]?.t ?? 0))),
          h('td', { class: 'n' }, fmtTime(frames[s.end - 1]?.t ?? 0)),
          h('td', { class: 'n' }, `${((s.end - s.start) / fps).toFixed(1)} s`),
          h('td', { class: 'n', style: `color:${q.both >= 0.8 || !twoHanded ? 'var(--ink-2)' : 'var(--attn)'}` }, `${Math.round((twoHanded ? q.both : q.any) * 100)}%`),
          h(
            'td',
            {},
            h(
              'div',
              { class: 'row', style: 'justify-content:flex-end;flex-wrap:nowrap' },
              flag ? h('span', { class: 'chip warn', title: why }, flag) : null,
              h('button', { class: 'btn small', disabled: i === steps.length - 1, title: 'Merge with the next step', onclick: () => merge(i) }, 'Merge ↓'),
              h('button', { class: 'btn small danger', title: 'Delete this step', onclick: () => ((steps = steps.filter((_, k) => k !== i)), reindex()) }, 'Del'),
            ),
          ),
        );
      }),
    );
    const total = steps.reduce((a, s) => a + s.end - s.start, 0) / fps;
    summary.textContent = `${steps.length} steps · ${total.toFixed(1)} s of motion · ${frames.length} frames @ ${fps} fps`;
    // pause detection on a tutorial that never pauses gives slivers: say so, offer the count split
    if (mode === 'auto' && steps.length >= 4) {
      const short = steps.filter((s) => (s.end - s.start) / fps < 1.5).length;
      if (short >= 2 || short / steps.length > 0.3) {
        const n = Math.max(2, Math.min(8, steps.length - short));
        splitHint.replaceChildren(
          h('span', {}, `The expert rarely pauses: ${short} of ${steps.length} steps are shorter than 1.5 s. `),
          h('button', { class: 'linkish', onclick: () => ((count = n), setMode('count')) }, `Split into ${n} steps instead`),
          h('span', {}, ' or mark the steps while the video plays (M).'),
        );
        splitHint.hidden = false;
      }
    }
  }

  function merge(i: number): void {
    const a = steps[i];
    const b = steps[i + 1];
    if (!b) return;
    steps.splice(i, 2, { ...a, end: b.end });
    reindex();
  }

  splitBtn.addEventListener('click', () => {
    const f = Math.round(playhead * fps);
    const i = steps.findIndex((s) => f > s.start + 2 && f < s.end - 2);
    if (i < 0) {
      toast('Move the playhead inside a step (away from its edges) to split it.');
      return;
    }
    const s = steps[i];
    steps.splice(i, 1, { ...s, end: f }, { index: 0, label: `${s.label} (b)`, start: f, end: s.end });
    reindex();
  });

  function stepAt(t: number): number {
    const f = Math.round(t * fps);
    return steps.findIndex((s) => f >= s.start && f < s.end);
  }

  // ---------------------------------------------------------------- save
  function buildPack(mediaId?: string): SkillPack {
    return {
      format: 'mimic.skillpack',
      version: 2,
      id: uid(),
      name: nameIn.value.trim() || 'Untitled skill',
      description: `Extracted from ${src?.name ?? 'video'}`,
      createdAt: new Date().toISOString(),
      source: {
        fileName: src?.name ?? 'unknown',
        durationSec: src?.duration ?? 0,
        width: src?.width ?? 1280,
        height: src?.height ?? 720,
        view,
        synthetic: !src?.url,
        cuts: cuts.length ? [...cuts] : undefined,
        mediaId,
      },
      fps,
      frames: compactFrames(frames),
      steps: steps.map((s, i) => ({ ...s, index: i, label: s.label.trim() || `Step ${i + 1}` })),
    };
  }

  /** Stores the tutorial video once (if wanted) and returns its id. */
  async function keepVideo(): Promise<string | undefined> {
    if (!src?.file || !keepIn.checked) return undefined;
    if (savedMediaId) return savedMediaId;
    const id = uid('media');
    try {
      await saveMedia({ id, blob: src.file, name: src.name, mime: src.file.type || 'video/mp4', bytes: src.file.size, width: src.width, height: src.height, duration: src.duration, createdAt: new Date().toISOString() });
      savedMediaId = id;
      return id;
    } catch (e) {
      toast(`The pack is saved, but the video could not be kept: ${(e as Error).message}`, 'err', 6000);
      return undefined;
    }
  }

  async function save(then: 'coach' | 'edit'): Promise<void> {
    try {
      const p = buildPack(await keepVideo());
      await savePack(p);
      chooseActive(p.id);
      toast(`Saved “${p.name}”${p.source.mediaId ? ' with its video' : ''}. Opening the ${then === 'coach' ? 'coach' : 'editor'}.`);
      location.hash = then === 'coach' ? '#/coach' : `#/edit?id=${encodeURIComponent(p.id)}`;
    } catch (e) {
      toast(`Could not save: ${(e as Error).message}`, 'err');
    }
  }
  editBtn.addEventListener('click', () => void save('edit'));
  saveBtn.addEventListener('click', () => void save('coach'));
  dlBtn.addEventListener('click', () => {
    const p = buildPack();
    download(`${p.name.toLowerCase().replace(/[^a-z0-9]+/g, '-')}.mimic.json`, JSON.stringify(p));
  });

  // ---------------------------------------------------------------- playhead & drawing
  function setPlayhead(t: number): void {
    playhead = Math.max(0, Math.min(src?.duration ?? 0, t));
    if (src?.url && !busy) video.currentTime = playhead;
    renderSteps();
    drawAll();
  }

  function frameAt(t: number): HandFrame | undefined {
    if (!frames.length) return undefined;
    return frames[Math.max(0, Math.min(frames.length - 1, Math.round(t * fps)))];
  }

  function drawStage(fr?: HandFrame): void {
    const a = aspect();
    const v = fitCanvas(overlay, a, false);
    stage.style.aspectRatio = String(a);
    const ctx = overlay.getContext('2d')!;
    ctx.clearRect(0, 0, v.w, v.h);
    if (!src) return;
    if (!src.url) {
      ctx.fillStyle = COLORS.paper;
      ctx.fillRect(0, 0, v.w, v.h);
      drawGrid(ctx, v, 24);
    } else drawGrid(ctx, v, 24, 0.5);
    const f = fr ?? frameAt(playhead);
    if (f) {
      for (const hand of f.hands) {
        const col = hand.side === 'Left' ? COLORS.expert : COLORS.ink;
        drawHand(ctx, hand.lm, v, { color: col, width: 1.6, fill: true });
        drawHandBox(ctx, hand, v, col, `${hand.side === 'Left' ? 'L' : 'R'} · ${hand.score.toFixed(2)}`);
        drawJointAngles(ctx, hand, a, v, COLORS.attn);
      }
    }
    const si = stepAt(playhead);
    const hint = src.url && !busy ? (video.paused ? ' · CLICK TO PLAY · M MARKS' : ' · CLICK TO PAUSE · M MARKS') : '';
    hud.lastElementChild!.textContent = `T ${fmtTime(playhead)}${si >= 0 ? ` · STEP ${si + 1}` : ''}${hint}`;
  }

  function drawTimeline(): void {
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const cssW = timeline.clientWidth || 600;
    const cssH = 128;
    timeline.width = Math.round(cssW * dpr);
    timeline.height = Math.round(cssH * dpr);
    const W = timeline.width;
    const H = timeline.height;
    const ctx = timeline.getContext('2d')!;
    ctx.clearRect(0, 0, W, H);
    const top = 10 * dpr;
    const bottom = H - 22 * dpr;
    const dur = src?.duration || (frames.length ? frames[frames.length - 1].t : 0) || 1;
    const X = (t: number) => (t / dur) * W;
    const view = { w: W, h: H, dpr, mirror: false };
    // axis ticks
    ctx.strokeStyle = 'rgba(205,225,248,0.35)';
    ctx.fillStyle = 'rgba(205,225,248,0.55)';
    ctx.font = `${9 * dpr}px ${MONO}`;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(0, bottom + 0.5);
    ctx.lineTo(W, bottom + 0.5);
    ctx.stroke();
    const tick = dur > 60 ? 10 : dur > 20 ? 5 : 1;
    for (let t = 0; t <= dur + 1e-6; t += tick / 5) {
      const major = Math.abs(t / tick - Math.round(t / tick)) < 1e-6;
      const x = Math.round(X(t)) + 0.5;
      ctx.beginPath();
      ctx.moveTo(x, bottom);
      ctx.lineTo(x, bottom + (major ? 6 : 3) * dpr);
      ctx.stroke();
      if (major) ctx.fillText(`${Math.round(t)}s`, x + 2 * dpr, bottom + 15 * dpr);
    }
    // step bands
    steps.forEach((s, i) => {
      const x0 = X(frames[s.start]?.t ?? 0);
      const x1 = X(frames[s.end - 1]?.t ?? 0);
      ctx.fillStyle = STEP_TINTS[i % 2];
      ctx.fillRect(x0, top, Math.max(1, x1 - x0), bottom - top);
      ctx.strokeStyle = COLORS.expert;
      ctx.beginPath();
      ctx.moveTo(Math.round(x0) + 0.5, top);
      ctx.lineTo(Math.round(x0) + 0.5, bottom);
      ctx.stroke();
      tag(ctx, view, x0 + 4 * dpr, top + 12 * dpr, String(i + 1).padStart(2, '0'), COLORS.expert, 9);
    });
    // energy curve
    if (seg && seg.energy.length) {
      const e = seg.energy;
      let max = 0;
      for (const v of e) max = Math.max(max, v);
      max = max || 1;
      const Y = (v: number) => bottom - (v / max) * (bottom - top - 16 * dpr);
      ctx.strokeStyle = COLORS.ink;
      ctx.lineWidth = 1.2 * dpr;
      ctx.beginPath();
      for (let i = 0; i < e.length; i++) {
        const x = X(frames[i]?.t ?? i / fps);
        if (i) ctx.lineTo(x, Y(e[i]));
        else ctx.moveTo(x, Y(e[i]));
      }
      ctx.stroke();
      if (Number.isFinite(seg.threshold)) {
        ctx.strokeStyle = COLORS.attn;
        ctx.setLineDash([4 * dpr, 4 * dpr]);
        ctx.lineWidth = 1 * dpr;
        ctx.beginPath();
        ctx.moveTo(0, Y(seg.threshold));
        ctx.lineTo(W, Y(seg.threshold));
        ctx.stroke();
        ctx.setLineDash([]);
        tag(ctx, view, W - 90 * dpr, Y(seg.threshold) - 4 * dpr, `θ ${seg.threshold.toFixed(2)} pu/s`, COLORS.attn, 9);
      }
    } else if (busy && frames.length) {
      ctx.fillStyle = 'rgba(95,208,255,0.25)';
      ctx.fillRect(0, top, X(frames[frames.length - 1].t), bottom - top);
    } else {
      ctx.fillStyle = 'rgba(205,225,248,0.45)';
      ctx.font = `${11 * dpr}px ${MONO}`;
      ctx.fillText('— no landmarks yet —', 12 * dpr, (top + bottom) / 2);
    }
    // scene cuts: a double rule through the whole band
    for (const c of cuts) {
      const x = Math.round(X(frames[c]?.t ?? c / fps));
      ctx.strokeStyle = COLORS.bad;
      ctx.lineWidth = 1 * dpr;
      ctx.beginPath();
      ctx.moveTo(x - 1.5 * dpr, top);
      ctx.lineTo(x - 1.5 * dpr, bottom);
      ctx.moveTo(x + 1.5 * dpr, top);
      ctx.lineTo(x + 1.5 * dpr, bottom);
      ctx.stroke();
      // label on the right of the rule, or on its left near the end of the timeline
      tag(ctx, view, x + 34 * dpr > W ? x - 30 * dpr : x + 5 * dpr, bottom - 6 * dpr, 'CUT', COLORS.bad, 8);
    }
    // the author's marks: amber flags on top
    for (const m of marks) {
      const x = Math.round(X(frames[m]?.t ?? m / fps)) + 0.5;
      ctx.strokeStyle = COLORS.attn;
      ctx.fillStyle = COLORS.attn;
      ctx.lineWidth = 1 * dpr;
      ctx.setLineDash([2 * dpr, 2 * dpr]);
      ctx.beginPath();
      ctx.moveTo(x, top);
      ctx.lineTo(x, bottom);
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.beginPath();
      ctx.moveTo(x, top);
      ctx.lineTo(x + 7 * dpr, top + 4 * dpr);
      ctx.lineTo(x, top + 8 * dpr);
      ctx.fill();
    }
    // playhead
    if (src) {
      const x = Math.round(X(playhead)) + 0.5;
      ctx.strokeStyle = COLORS.attn;
      ctx.lineWidth = 1.5 * dpr;
      ctx.beginPath();
      ctx.moveTo(x, 0);
      ctx.lineTo(x, bottom);
      ctx.stroke();
      ctx.fillStyle = COLORS.attn;
      ctx.beginPath();
      ctx.moveTo(x - 5 * dpr, 0);
      ctx.lineTo(x + 5 * dpr, 0);
      ctx.lineTo(x, 7 * dpr);
      ctx.fill();
    }
  }

  function drawAll(fr?: HandFrame): void {
    drawStage(fr);
    drawTimeline();
  }

  let dragging = false;
  const seekFromEvent = (e: PointerEvent) => {
    const r = timeline.getBoundingClientRect();
    const dur = src?.duration || 1;
    setPlayhead(((e.clientX - r.left) / r.width) * dur);
  };
  timeline.addEventListener('pointerdown', (e) => {
    if (!src || busy) return;
    dragging = true;
    timeline.setPointerCapture(e.pointerId);
    seekFromEvent(e);
  });
  timeline.addEventListener('pointermove', (e) => dragging && seekFromEvent(e));
  timeline.addEventListener('pointerup', () => (dragging = false));
  timeline.addEventListener('keydown', (e) => {
    if (!src || busy) return;
    if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') {
      e.preventDefault();
      const d = (e.shiftKey ? 1 : 1 / fps) * (e.key === 'ArrowRight' ? 1 : -1);
      setPlayhead(playhead + d);
    }
  });

  // M marks a step boundary at the playhead (while playing or paused); Space plays/pauses
  const onKey = (e: KeyboardEvent) => {
    const tag = (e.target as HTMLElement)?.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || e.metaKey || e.ctrlKey || e.altKey) return;
    if (e.key === 'm' || e.key === 'M') {
      e.preventDefault();
      addMark();
    } else if (e.key === ' ' && src?.url && !busy && (tag !== 'BUTTON' || e.target === stage)) {
      e.preventDefault();
      if (video.paused) void video.play();
      else video.pause();
    }
  };
  window.addEventListener('keydown', onKey);

  // live redraw while the video plays
  const loop = () => {
    if (src?.url && !video.paused && !busy) {
      playhead = video.currentTime;
      drawAll();
    }
    raf = requestAnimationFrame(loop);
  };
  raf = requestAnimationFrame(loop);
  stage.addEventListener('click', () => {
    if (!src?.url || busy) return;
    if (video.paused) void video.play();
    else video.pause();
    drawAll();
  });
  video.addEventListener('pause', () => {
    playhead = video.currentTime;
    renderSteps();
    drawAll();
  });

  const onResize = () => drawAll();
  window.addEventListener('resize', onResize);
  setSource(null);

  return () => {
    abort = true;
    cancelAnimationFrame(raf);
    window.removeEventListener('resize', onResize);
    window.removeEventListener('keydown', onKey);
    video.pause();
    if (src?.url) URL.revokeObjectURL(src.url);
    tracker?.close();
    tracker = null;
  };
}

function mb(bytes: number): string {
  return bytes >= 1024 * 1024 ? `${(bytes / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`;
}
