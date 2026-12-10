/**
 * SHEET 04 — Live coach.
 * Webcam (or a synthetic demo learner) → MediaPipe Hands → 1€ filter → CoachEngine
 * (streaming DTW per step) → ghost hands, match %, spoken tips, rep log.
 */
import { angleTip, type AngleSample } from '../core/angle';
import type { Calibration } from '../core/calibration';
import { renderRodScene, rodDemoAngle } from '../core/rodScene';
import { drawBend, drawBendTarget } from '../ui/drawAngle';
import { handPrior, measureBend, toGray } from '../vision/rodDetector';
import type { CoachEvent, CoachUpdate } from '../core/coachEngine';
import { calibrationFrames, learnerFixture, perturbFrames } from '../core/fixture';
import { anchorOf, placeGhost, sharedSides, smoothAnchor, type Anchor } from '../core/ghost';
import { tipArrow } from '../core/arrow';
import type { Diagnosis } from '../core/tips';
import { SideConvention } from '../core/handAssign';
import { HandedCoach, type Handedness } from '../core/handedCoach';
import { retargetPack } from '../core/retarget';
import { hasAngleSteps, mirrorFrames, packAspect, stepDuration } from '../core/skillpack';
import { HandTracking, type TrackResult } from '../core/tracking';
import type { HandFrame, HandObs, Rep, RepFrame, SkillPack } from '../core/types';
import { activePack, allPacks, chooseActive, demoPack, ROD_PACK } from '../packs';
import { TOUR_SEC, TourBar } from '../ui/tour';
import { ViewEstimator } from '../core/view';
import { ConsentError, currentLearner, getMedia, getPrefs, hasConsent, listLearners, saveLearner, saveRep, setCalibration, setConsent, setActivePackId, setCurrentLearnerId, setPrefs, type Learner, type Prefs } from '../store/db';
import { uid } from '../core/skillpack';
import { CalibrationPanel } from '../ui/calibrationPanel';
import { ExpertClip } from '../ui/expertClip';
import { fmtPct, h, scoreColor, segButtons, toast } from '../ui/dom';
import { setHidden, setStyle, setText, SizeCache } from '../ui/patch';
import { cachedLayer, COLORS, drawCorrection, drawDimension, drawGrid, drawHand, drawHandBox, drawJointAngles, drawRulers, fitCanvas, interWristPU, px, type View } from '../ui/draw';
import { speak, speechAvailable, stopSpeaking } from '../ui/speech';
import type { HandTracker } from '../vision/handTracker';
import { lanInfo, newRoomId, PhoneReceiver, phoneUrl, recallRoom, rememberRoom } from '../net/phoneLink';
import { LatencyMeter } from '../core/latency';
import { HandSource } from '../vision/handSource';
import type { DetectResult, WorkerBend } from '../vision/workerProtocol';
import type { RawHand } from '../core/handAssign';
import qrcode from 'qrcode-generator';

type Mode = 'idle' | 'starting' | 'camera' | 'demo';
type DemoKind = 'good' | 'mistakes' | 'sloppy' | 'wrong' | 'lefty';
const DEMO_KINDS: DemoKind[] = ['good', 'mistakes', 'sloppy', 'wrong', 'lefty'];

const REC_FPS = 15;
/** landmark recording stops after this long (scores continue); keeps a rep under ~2 MB */
const REC_MAX_SEC = 180;

export async function mount(root: HTMLElement): Promise<() => void> {
  let prefs: Prefs = getPrefs();
  /** this tab was coaching from a phone before a reload: wait for it again on the same code */
  const resumePhone = recallRoom();
  /** the selected pack as stored; the engine coaches against it (retargeted to the learner, mirrored for left-handers) */
  let base: SkillPack = await activePack();
  let learner: Learner = await currentLearner();
  const conv = new SideConvention();
  if (learner.calibration) conv.preset(learner.calibration.swapped);
  /** camera-angle estimators, kept across reps of one pack from one camera */
  let views: [ViewEstimator, ViewEstimator] = [new ViewEstimator(), new ViewEstimator()];
  let viewsFor = '';
  let engine = makeEngine();
  /** what the learner is coached against right now (follows the handedness decision) */
  const P = (): SkillPack => engine.pack;
  function makeEngine(): HandedCoach {
    if (viewsFor !== base.id) {
      viewsFor = base.id;
      views = [new ViewEstimator(), new ViewEstimator()];
    }
    const e = new HandedCoach(base, { handedness: prefs.handedness, prepare: (p) => retargetPack(p, learner.calibration?.bones), views });
    e.tipCtx = { sideWord: (s) => conv.word(s) };
    return e;
  }
  let mode: Mode = 'idle';
  let demoKind: DemoKind = 'good';
  let aspect = 4 / 3;
  let disposed = false;

  // camera (local, or a phone streaming over WebRTC)
  let stream: MediaStream | null = null;
  let phoneStream: MediaStream | null = null;
  let receiver: PhoneReceiver | null = null;
  let phoneWatch = 0;
  /** when the phone's video was lost mid-rep (the rep is paused until it reconnects) */
  let suspendedAt = 0;
  let lastFrameWall = 0;
  let lastPhoneStatus = 0;
  /** MediaPipe in a worker (preferred); `tracker` is the main-thread fallback */
  let source: HandSource | null = null;
  let tracker: HandTracker | null = null;
  let vfcHandle = 0;
  let rafHandle = 0;
  let lastVideoTime = -1;
  // demo
  let demoFrames: HandFrame[] = [];
  /** the self-running 60-second demo (knot with the mistakes learner → rod bend → end card) */
  let tour: { ui: TourBar; t0: number; phase: 'knot' | 'knot-done' | 'rod' | 'end'; timer: number; fixStep: number } | null = null;
  /** set while the tour itself restarts the demo, so stopAll() leaves the tour running */
  let tourOwns = false;
  /** the closed-loop "mistakes" demo learner (shipped square-knot demo only) */
  let demoLearner: import('../sim/demoLearner').DemoLearner | null = null;
  let demoStart = 0;
  let demoIdx = 0;
  // per-frame state
  let clock0 = performance.now();
  let lastUpdate: CoachUpdate | null = null;
  let lastHands: HandObs[] = [];
  /** the tip on screen: its arrow stays on the stage for a few seconds; a named mistake also replays the step on the ghost */
  let activeTip: { tip: Diagnosis; step: number; at: number } | null = null;
  const TIP_SHOW_MS = 4500;
  const REPLAY_KINDS = new Set(['not-started', 'incomplete', 'wrong-way', 'ahead', 'previous', 'off-track', 'swapped-roles']);
  let lastTrack: TrackResult | null = null;
  let anchor: Anchor | null = null;
  let anchorKey = '';
  const tracking = new HandTracking();
  // calibration
  let calPanel: CalibrationPanel | null = null;
  const lumaCanvas = document.createElement('canvas');
  lumaCanvas.width = 32;
  lumaCanvas.height = 24;
  let lastLuma: number | undefined;
  let repFrames: RepFrame[] = [];
  // object (rod) measurement
  const grayCanvas = document.createElement('canvas');
  let lastBend: { norm: { vertex: [number, number]; endA: [number, number]; endB: [number, number] } } | null = null;
  let rodDemo = false;
  let lastRecT = -Infinity;
  let repSaved = false;
  // perf
  let fps = 0;
  let detMs = 0;
  let matchMs = 0;
  let lastFrameAt = 0;
  let warm = 0; // frames processed this session; the first few include MediaPipe warm-up
  // the expert's clip (DETAIL A) and Watch (on the stage); coaching time stops while watching
  let mediaUrl: string | null = null;
  let mediaKey = '';
  let watching = false;
  /** performance.now() when coaching time was paused, 0 while it runs */
  let pausedAt = 0;
  /** frame-to-feedback: camera capture → overlay and HUD drawn in a rendering update */
  const latency = new LatencyMeter(600);
  const detLat = new LatencyMeter(600);
  /** capture → detection start (frame delivery + queueing) */
  const waitLat = new LatencyMeter(600);
  /** main-thread time per camera frame (result handling + paint) */
  const mainLat = new LatencyMeter(600);
  /** main-thread time per paint (overlay + side panel) */
  const paintLat = new LatencyMeter(600);
  let lastCamT = -Infinity;
  /** what the last worker result carried besides hands (profiling / tests) */
  let lastExtras: { bend?: boolean; luma?: number } = {};
  // dev-only profiling aid: synthetic hands when MediaPipe sees none (`#/coach?start=camera&bench=hands`)
  let benchHands: ((t: number) => RawHand[]) | null = null;
  if (import.meta.env.DEV && new URLSearchParams(location.hash.split('?')[1] ?? '').get('bench') === 'hands') {
    const { learnerFixture } = await import('../core/fixture');
    const fr = learnerFixture('good', 3, { scale: 1.45 }).frames.filter((f) => f.hands.length);
    const dur = fr[fr.length - 1].t - fr[0].t;
    benchHands = (t) => {
      const k = fr[Math.min(fr.length - 1, Math.floor(((t % dur) / dur) * fr.length))];
      return k.hands.map((x) => ({ side: x.side, score: 0.95, lm: x.lm.slice() }));
    };
  }
  /** dev-only: `&delegate=cpu` forces MediaPipe's CPU delegate (a laptop without a usable GPU) */
  const devQ = new URLSearchParams(location.hash.split('?')[1] ?? '');
  const forceCpu = import.meta.env.DEV && devQ.get('delegate') === 'cpu';
  /** dev-only: `&worker=0` keeps MediaPipe on the main thread (for comparison) */
  const noWorker = import.meta.env.DEV && devQ.get('worker') === '0';
  const devDelegates = (): ('GPU' | 'CPU')[] | undefined => (forceCpu ? ['CPU'] : undefined);
  (window as unknown as { __mimicPerf?: () => unknown }).__mimicPerf = () => ({
    mode,
    path: source?.path ?? (tracker ? 'main' : null),
    delegate: source?.delegate ?? tracker?.delegate,
    fps,
    latency: latency.stats(),
    detect: detLat.stats(),
    wait: waitLat.stats(),
    main: mainLat.stats(),
    paint: paintLat.stats(),
    extras: lastExtras,
    match: matchMs,
    reset: () => [latency, detLat, waitLat, mainLat, paintLat].forEach((m) => m.reset()),
  });

  // ---------------------------------------------------------------- elements
  const video = h('video', { class: 'co-video', muted: true, playsinline: true, autoplay: true });
  const overlay = h('canvas', { class: 'co-overlay', role: 'img', 'aria-label': 'Your hands (white) with the expert ghost hands (cyan) overlaid' });
  const sceneCanvas = h('canvas', { class: 'co-scene', hidden: true, 'aria-hidden': 'true' });
  const hudL = h('span', {}, 'IDLE');
  const hudR = h('span', {}, '');
  const legend = h('div', { class: 'legend co-legend' }, h('span', { class: 'ex' }, h('i'), 'expert ghost'), h('span', { class: 'le' }, h('i'), 'you'), h('span', { class: 'at' }, h('i'), 'angles / spacing'));

  const packSelect = h('select', { 'aria-label': 'Skill pack' });
  const learnerSelect = h('select', { 'aria-label': 'Learner' });
  const onDemoKind = (v: string) => {
    demoKind = v as DemoKind;
    demoSeg.set(v);
    demoSeg2.set(v);
    if (mode === 'demo') void restart();
  };
  const demoSeg = segButtons(DEMO_KINDS, 'good', onDemoKind);
  const demoSeg2 = segButtons(DEMO_KINDS, 'good', onDemoKind);
  const demoRow = h('span', { class: 'row co-demorow', hidden: true }, h('span', { class: 'label' }, 'Demo learner'), demoSeg2.el);
  const camBtn = h('button', { class: 'btn primary' }, 'Start camera');
  const phoneBtn = h('button', { class: 'btn', title: 'Stream a phone camera over your Wi-Fi (WebRTC, nothing leaves the network)' }, 'Use phone camera');
  const qrPanel = h('div', { class: 'co-qr', hidden: true });
  const demoBtn = h('button', { class: 'btn' }, 'Run demo learner');
  const calBtn = h('button', { class: 'btn', title: 'Measure your hands and camera (3 s)' }, 'Calibrate');
  const calDemoBtn = h('button', { class: 'btn small', title: 'Calibrate with synthetic hands (no camera)' }, 'Demo calibration');
  const calChip = h('span', { class: 'chip' }, '');
  const calBtn2 = h('button', { class: 'btn small', title: 'Measure your hands and camera (3 s)' }, 'Calibrate');
  const startMsg = h('div', { class: 'dim', style: 'font-size:12px;max-width:44ch' }, 'Camera frames are processed on this device and never uploaded.');
  const empty = h(
    'div',
    { class: 'stage-empty co-empty' },
    h('div', { class: 'label' }, 'APPARATUS READY'),
    h('div', { class: 'co-empty-title' }, 'Hold both hands in view, then follow the cyan ghost.'),
    h('div', { class: 'row', style: 'justify-content:center' }, camBtn, phoneBtn, calBtn),
    h('div', { class: 'row', style: 'justify-content:center' }, demoBtn, demoSeg.el),
    h('div', { class: 'row', style: 'justify-content:center' }, calDemoBtn),
    startMsg,
  );
  const result = h('div', { class: 'co-result', hidden: true });
  const sizes = new SizeCache();
  // Watch: the current step played large on the stage
  const stageClip = new ExpertClip({ grid: 24, skeleton: prefs.clipBones, speed: prefs.clipSpeed, label: 'The expert performing this step' });
  const watchCap = h('div', { class: 'co-watch-cap' });
  const watchLayer = h('div', { class: 'co-watch', hidden: true, title: 'Click to return to coaching' }, stageClip.el, watchCap);
  const stage = h('div', { class: 'stage co-stage' }, video, sceneCanvas, overlay, h('div', { class: 'stage-hud' }, hudL, hudR), empty, qrPanel, result, watchLayer);

  const tipText = h('span', { class: 'co-tip-text' }, 'Tips appear here when you drift from the expert.');
  const tipBar = h('div', { class: 'co-tip', 'aria-live': 'polite' }, h('span', { class: 'label' }, 'NOTE ▸'), tipText);

  const restartBtn = h('button', { class: 'btn', title: 'Restart the rep (R)' }, 'Restart rep ', h('span', { class: 'k' }, 'R'));
  const skipBtn = h('button', { class: 'btn', title: 'Skip this step (N)' }, 'Skip step ', h('span', { class: 'k' }, 'N'));
  const stopBtn = h('button', { class: 'btn' }, 'Stop');
  const toggles = {
    voice: check('Voice tips', prefs.voice && speechAvailable(), (v) => (prefs = setPrefs({ voice: v })), 'V'),
    ghost: check('Ghost', prefs.ghost, (v) => (prefs = setPrefs({ ghost: v })), 'G'),
    labels: check('Angles', prefs.labels, (v) => (prefs = setPrefs({ labels: v }))),
    mirror: check('Mirror view', prefs.mirror, (v) => {
      prefs = setPrefs({ mirror: v });
      video.classList.toggle('mirrored', v);
      sceneCanvas.classList.toggle('mirrored', v);
    }),
  };
  const handSeg = segButtons(['auto', 'right', 'left'], prefs.handedness, (v) => {
    prefs = setPrefs({ handedness: v as Handedness });
    void endRep().then(() => {
      newEngine();
      if (mode === 'demo') startDemo();
      toast(v === 'auto' ? 'Handedness: detected from your first step.' : v === 'left' ? 'Coaching the mirror image of the expert (left-handed).' : 'Coaching the expert as recorded.');
    });
  });
  const handField = h(
    'span',
    { class: 'row co-hands', title: 'Auto compares you with the expert and with its mirror image during step 1 and keeps the better fit. A left-handed square knot is still a square knot.' },
    h('span', { class: 'label' }, 'Hands'),
    handSeg.el,
  );
  if (!speechAvailable()) (toggles.voice.querySelector('input') as HTMLInputElement).disabled = true;
  const consent = check('Save my reps on this device (hand landmarks + scores, IndexedDB). Off = nothing is stored.', hasConsent(), (v) => {
    setConsent(v);
    toast(v ? 'Reps will be saved in this browser.' : 'Reps will not be saved.');
  });
  consent.classList.add('co-consent');

  const stepNo = h('div', { class: 'co-stepno' }, 'STEP — / —');
  const stepLabel = h('div', { class: 'co-steplabel' }, '—');
  const stepMeter = h('div', { class: 'meter expert co-progress' }, h('i'));
  const liveNum = h('span', { class: 'co-live-num num' }, '—');
  const liveCaption = h('div', { class: 'label' }, 'Live match');
  const pctEl = h('span', { class: 'co-pct' }, '%');
  const gauge = h('div', { class: 'co-gauge' }, h('i'), ...[0, 25, 50, 75, 100].map((x) => h('span', { style: `left:${x}%` }, String(x))));
  const stepScoreEl = h('span', { class: 'num' }, '—');
  const stepScoreBox = h('div', { class: 'co-stepscore', title: 'What this step scores if it ends now: the whole attempt so far against the expert. Live match is this moment only.' }, h('div', { class: 'label' }, 'Step score so far'), stepScoreEl);
  const angleRow = h('div', { class: 'co-angle', hidden: true });
  const expertCanvas = h('canvas', { class: 'co-expert', role: 'img', 'aria-label': 'The target bend for the current step', hidden: true });
  const expertCap = h('span', { class: 'label' }, 'DETAIL A — ', h('b', {}, 'Expert, this step'));
  const clip = new ExpertClip({ grid: 16, skeleton: prefs.clipBones, speed: prefs.clipSpeed, label: 'The expert performing the current step, looped' });
  clip.el.classList.add('co-clip');
  const clipSrc = h('span', { class: 'label' }, '');
  const speedSeg = segButtons(['1×', '½×'], prefs.clipSpeed === 0.5 ? '½×' : '1×', (v) => {
    prefs = setPrefs({ clipSpeed: v === '½×' ? 0.5 : 1 });
    clip.setSpeed(prefs.clipSpeed);
    stageClip.setSpeed(prefs.clipSpeed);
  });
  speedSeg.el.setAttribute('aria-label', 'Clip speed');
  const bonesToggle = check('Bones', prefs.clipBones, (v) => {
    prefs = setPrefs({ clipBones: v });
    clip.setSkeleton(v);
    stageClip.setSkeleton(v);
  });
  const watchBtn = h('button', { class: 'btn small', title: 'Play this step large on the stage; coaching waits (W)' }, 'Watch ', h('span', { class: 'k' }, 'W'));
  const clipControls = h('div', { class: 'row co-clipctl' }, speedSeg.el, bonesToggle, h('span', { style: 'flex:1' }), watchBtn);
  const scoreBody = h('tbody');
  const totalEl = h('span', { class: 'num co-total' }, '—');
  const repStatus = h('div', { class: 'mono dim', style: 'font-size:11px' }, '');

  root.append(
    h(
      'div',
      { class: 'co-head' },
      h('h1', { class: 'sheet-title' }, h('span', { class: 'no' }, 'SHEET 04'), 'Live coach'),
      h(
        'div',
        { class: 'row co-headfields' },
        h('label', { class: 'field co-learner', title: 'Reps and calibration are filed under this learner (see the instructor sheet)' }, h('span', { class: 'label' }, 'Learner'), learnerSelect),
        h('label', { class: 'field co-pack' }, h('span', { class: 'label' }, 'Skill pack'), packSelect),
      ),
    ),
    h(
      'div',
      { class: 'co-grid' },
      h(
        'div',
        { class: 'stack' },
        stage,
        tipBar,
        h('div', { class: 'row co-controls' }, restartBtn, skipBtn, stopBtn, demoRow, h('span', { style: 'flex:1' }), calChip, calBtn2),
        h('div', { class: 'row co-controls' }, handField, h('span', { style: 'flex:1' }), toggles.voice, toggles.ghost, toggles.labels, toggles.mirror),
        h('div', { class: 'row', style: 'justify-content:space-between;align-items:flex-start' }, consent, legend),
      ),
      h(
        'div',
        { class: 'stack' },
        h(
          'section',
          { class: 'frame' },
          stepNo,
          stepLabel,
          stepMeter,
          h('div', { class: 'co-live' }, h('div', {}, liveCaption, h('div', {}, liveNum, pctEl)), stepScoreBox),
          gauge,
          angleRow,
        ),
        h('section', { class: 'frame' }, h('div', { class: 'frame-head' }, expertCap, clipSrc), clip.el, expertCanvas, clipControls),
        h(
          'section',
          { class: 'frame' },
          h('div', { class: 'frame-head' }, h('span', { class: 'label' }, 'SCHEDULE C — ', h('b', {}, 'Step scores'))),
          h('table', { class: 'spec co-scores' }, h('thead', {}, h('tr', {}, h('th', { class: 'n' }, 'No.'), h('th', {}, 'Step'), h('th', { class: 'n' }, 'Exp.'), h('th', { class: 'n' }, 'Match'))), scoreBody),
          h('div', { class: 'co-totalrow' }, h('span', { class: 'label' }, 'Rep total (duration-weighted)'), totalEl),
          repStatus,
        ),
      ),
    ),
  );
  video.classList.toggle('mirrored', prefs.mirror);
  sceneCanvas.classList.toggle('mirrored', prefs.mirror);
  sizes.observe(overlay);
  sizes.observe(expertCanvas);

  // ---------------------------------------------------------------- pack selection
  async function fillPacks(): Promise<void> {
    const packs = await allPacks();
    packSelect.replaceChildren(...packs.map((p) => h('option', { value: p.id, selected: p.id === base.id }, `${p.name} · ${p.steps.length} steps`)));
  }
  packSelect.addEventListener('change', () => chooseActive(packSelect.value));

  /** Loads the tutorial video kept with the pack (if any) into both clips. */
  async function loadMedia(): Promise<void> {
    const id = base.source.mediaId;
    const key = `${base.id}:${id ?? ''}`;
    if (key === mediaKey) return;
    mediaKey = key;
    let url: string | null = null;
    let missing = false;
    if (id) {
      const m = await getMedia(id).catch(() => undefined);
      if (mediaKey !== key || disposed) return; // the pack changed meanwhile
      if (m) url = URL.createObjectURL(m.blob);
      else missing = true;
    }
    if (mediaUrl) URL.revokeObjectURL(mediaUrl);
    mediaUrl = url;
    clip.setSource(base, url);
    stageClip.setSource(base, url);
    clipSrc.textContent = url ? 'video · loop' : missing ? 'skeleton · video not on this device' : 'skeleton · loop';
  }

  // ---------------------------------------------------------------- learner
  const NEW = '__new__';
  async function fillLearners(): Promise<void> {
    const list = await listLearners().catch(() => [] as Learner[]);
    const real = list.filter((l) => !l.sample);
    if (!real.some((l) => l.id === learner.id)) real.unshift(learner);
    learnerSelect.replaceChildren(...real.map((l) => h('option', { value: l.id, selected: l.id === learner.id }, l.name)), h('option', { value: NEW }, '+ New learner…'));
  }
  learnerSelect.addEventListener('change', async () => {
    let id = learnerSelect.value;
    if (id === NEW) {
      const name = prompt('Learner name (stored only in this browser):')?.trim();
      if (!name) {
        learnerSelect.value = learner.id;
        return;
      }
      id = uid('learner');
      await saveLearner({ id, name: name.slice(0, 60), createdAt: new Date().toISOString() });
    }
    setCurrentLearnerId(id);
  });
  const onLearner = async () => {
    await endRep();
    learner = await currentLearner();
    conv.reset();
    if (learner.calibration) conv.preset(learner.calibration.swapped);
    newEngine();
    renderCalChip();
    await fillLearners();
    toast(`Coaching ${learner.name}.`);
    if (mode === 'demo') startDemo();
  };
  window.addEventListener('mimic:learner', onLearner);
  const onActive = async () => {
    const next = await activePack();
    if (next.id === base.id) return;
    await endRep();
    if (watching) stopWatch();
    base = next;
    newEngine();
    await fillPacks();
    await loadMedia();
    if (mode === 'demo') startDemo();
  };
  window.addEventListener('mimic:active-pack', onActive);

  function newEngine(): void {
    engine = makeEngine();
    resetRepState();
  }

  function renderCalChip(): void {
    const c = learner.calibration;
    calChip.textContent = c ? `CALIBRATED · ${learner.name.toUpperCase()}` : 'NOT CALIBRATED';
    calChip.classList.toggle('ok', !!c);
    calChip.title = c ? `Calibrated ${new Date(c.at).toLocaleString()}: the expert is retargeted to your hand proportions.` : 'Calibrate to score your pose rather than your anatomy.';
  }

  function resetRepState(): void {
    repFrames = [];
    lastRecT = -Infinity;
    repSaved = false;
    lastUpdate = null;
    result.hidden = true;
    tipText.textContent = 'Tips appear here when you drift from the expert.';
    tipBar.classList.remove('hot');
    activeTip = null;
    renderScores();
    renderSide(true);
  }

  // ---------------------------------------------------------------- camera
  camBtn.addEventListener('click', () => void startCamera());
  /**
   * Starts coaching from the laptop webcam, or from `src` (a phone stream that is already
   * connected). `resume` picks up a rep that was paused when the phone dropped out.
   */
  async function startCamera(src?: MediaStream, resume = false): Promise<void> {
    if (mode === 'starting') return;
    stopAll(!!src);
    mode = 'starting';
    camBtn.disabled = true;
    startMsg.textContent = src ? 'Phone connected…' : 'Requesting camera…';
    try {
      if (src) stream = src;
      else {
        if (!navigator.mediaDevices?.getUserMedia) throw new Error('This browser has no camera API here. Open the app on http://localhost or https.');
        stream = await navigator.mediaDevices.getUserMedia({ video: { width: { ideal: 960 }, height: { ideal: 720 }, frameRate: { ideal: 30 }, facingMode: 'user' }, audio: false });
      }
      phoneStream = src ?? null;
      if (disposed) return stopAll();
      video.srcObject = stream;
      await video.play();
      aspect = video.videoWidth && video.videoHeight ? video.videoWidth / video.videoHeight : 4 / 3;
      startMsg.textContent = 'Loading MediaPipe Hands…';
      if (!source && !tracker) {
        try {
          if (noWorker) throw new Error('worker disabled (dev)');
          source = await HandSource.create({ delegates: devDelegates() });
          if (disposed) {
            source.close();
            source = null;
          }
        } catch (e) {
          console.warn('[mimic] hand tracking worker unavailable; running MediaPipe on the main thread.', e);
          const { HandTracker } = await import('../vision/handTracker');
          tracker = await HandTracker.create({ delegates: devDelegates() });
        }
      }
      if (disposed || !stream) return stopAll();
      mode = 'camera';
      empty.hidden = true;
      qrPanel.hidden = true;
      video.hidden = false;
      if (src) {
        // a phone that vanishes (page closed, screen locked, Wi-Fi gone) stops sending frames long
        // before WebRTC reports a failure: treat 3 s without a frame as lost
        lastFrameWall = performance.now();
        const rx = receiver;
        phoneWatch = window.setInterval(() => {
          if (mode !== 'camera' || receiver !== rx || !rx) return;
          if (performance.now() - lastFrameWall > 3000) lostPhone(rx, 'Lost the phone’s video. Waiting for it to reconnect on the same code; the rep is paused.');
        }, 1000);
      }
      if (resume && suspendedAt && engine.state === 'active') resumeSession();
      else beginSession();
      suspendedAt = 0;
      if (source) source.start(video, stream, onDetection);
      else scheduleCamera();
    } catch (e) {
      const err = e as DOMException;
      const msg =
        err.name === 'NotAllowedError'
          ? 'Camera permission was denied. Allow it in the address bar, or try the demo learner.'
          : err.name === 'NotFoundError'
            ? 'No camera found. Try the demo learner.'
            : `Could not start: ${err.message}`;
      startMsg.textContent = msg;
      toast(msg, 'err', 6000);
      stopAll();
    } finally {
      camBtn.disabled = false;
    }
  }

  // A phone turned between portrait and landscape mid-session sends frames of a new shape (a
  // webcam can too, when the browser renegotiates). The stage, the overlay and the tracker's
  // isotropic scaling must follow the stream's real aspect, or the hands are stretched and the
  // pose features distorted. Filters and the ghost anchor hold old-frame positions: reset them.
  video.addEventListener('resize', () => {
    if ((mode !== 'camera' && mode !== 'starting') || !video.videoWidth || !video.videoHeight) return;
    const a = video.videoWidth / video.videoHeight;
    if (Math.abs(a - aspect) < 0.01) return;
    aspect = a;
    tracking.reset();
    lastTrack = null;
    anchor = null;
    lastBend = null;
    drawStage();
  });

  // ---------------------------------------------------------------- phone camera (WebRTC over the LAN)
  phoneBtn.addEventListener('click', () => void startPhone());

  /**
   * The phone's video is gone (page closed, screen locked, Wi-Fi blip). Pause the rep, ask the
   * phone to offer again if it can still hear us, and wait for it on the same code.
   */
  function lostPhone(rx: PhoneReceiver, why: string): void {
    if (receiver !== rx || !phoneStream) return;
    toast(why, 'err', 6000);
    // the rep clock stops at the last frame that arrived
    suspendedAt = lastFrameWall || performance.now();
    void startPhone(rx.room, true);
  }

  /**
   * Shows the QR code and waits for a phone. `room` reuses a code (this tab keeps its code, so a
   * phone can reconnect without a new scan); `lost` keeps the rep paused for a phone coming back.
   */
  async function startPhone(room?: string, lost = false): Promise<void> {
    if (lost) {
      receiver?.close('reconnect');
      receiver = null;
    } else await endRep();
    if (calPanel) closeCalibration();
    stopAll();
    empty.hidden = true;
    result.hidden = true;
    // the HUD's own nodes (paintHud) say "WAITING FOR THE PHONE" while a receiver waits
    hudR.textContent = '';
    renderSide(true);
    const rx = new PhoneReceiver(room ?? recallRoom()?.room);
    receiver = rx;
    rememberRoom(rx.room, true);
    const lan = await lanInfo();
    if (receiver !== rx) return;
    const codeEl = h('div', { class: 'co-qr-code' });
    const urlEl = h('a', { class: 'co-qr-url mono', target: '_blank', rel: 'noopener' });
    const drawCode = (ip?: string) => {
      const url = phoneUrl(rx.room, lan, ip);
      const qr = qrcode(0, 'M');
      qr.addData(url);
      qr.make();
      codeEl.innerHTML = qr.createSvgTag({ cellSize: 4, margin: 2, scalable: true });
      urlEl.href = url;
      urlEl.textContent = url;
    };
    drawCode();
    // several interfaces (Wi-Fi + VPN, Ethernet…): let the user pick the one the phone can reach
    const ips = lan?.ips ?? [];
    const netSel = h('select', { 'aria-label': 'Network address for the phone' }, ...ips.map((ip) => h('option', { value: ip }, ip)));
    netSel.addEventListener('change', () => drawCode(netSel.value));
    const netRow = ips.length > 1 ? h('label', { class: 'co-qr-net mono dim' }, 'ADDRESS', netSel, h('span', {}, 'pick the one on your Wi-Fi')) : null;
    const state = h('div', { class: 'co-qr-state mono' }, lost ? 'WAITING FOR THE PHONE TO COME BACK…' : 'WAITING FOR THE PHONE…');
    const cancel = h('button', { class: 'btn small' }, 'Cancel');
    const fresh = h('button', { class: 'btn small', title: 'Stop accepting the old code and show a new one' }, 'New code');
    const notes: string[] = [];
    if (!lan) notes.push('The signalling endpoint is not running. Start the app with “npm run phone” (or npm run dev) on this laptop.');
    else {
      if (!lan.ips.length) notes.push('No network address found. Connect this laptop to Wi-Fi.');
      if (!lan.https) notes.push('Phones only allow the camera over HTTPS. Restart with “npm run phone”, which serves HTTPS with a local certificate.');
      if (['localhost', '127.0.0.1'].includes(location.hostname) && lan.ips.length === 1) notes.push(`The QR code points at ${lan.ips[0]}; the phone must be on the same Wi-Fi.`);
    }
    qrPanel.replaceChildren(
      h('div', { class: 'label' }, 'PHONE CAMERA · SCAN TO CONNECT'),
      codeEl,
      urlEl,
      ...(netRow ? [netRow] : []),
      h(
        'ol',
        { class: 'co-qr-steps' },
        h('li', {}, 'Phone on the same Wi-Fi as this laptop.'),
        h('li', {}, 'Scan the code with the phone’s camera and open the link.'),
        h('li', {}, 'Accept the certificate warning (it is this laptop’s own local certificate), then tap Start camera.'),
        h('li', {}, 'Prop the phone up facing your hands, about an arm’s length away.'),
      ),
      ...notes.map((n) => h('div', { class: 'note warn' }, n)),
      ...(lost && suspendedAt && engine.state === 'active' ? [h('div', { class: 'note' }, 'The rep is paused. It picks up where it stopped when the phone reconnects (the phone retries by itself).')] : []),
      h('div', { class: 'row', style: 'justify-content:center' }, state, fresh, cancel),
    );
    qrPanel.hidden = false;
    cancel.addEventListener('click', async () => {
      await endRep();
      stopAll();
      empty.hidden = false;
    });
    fresh.addEventListener('click', () => void startPhone(newRoomId()));
    try {
      const s = await rx.connect((st) => {
        const label: Record<string, string> = { waiting: 'WAITING FOR THE PHONE…', connecting: 'PHONE FOUND · CONNECTING…', connected: '● CONNECTED' };
        state.textContent = label[st] ?? st.toUpperCase();
        if (st === 'disconnected' && phoneStream && receiver === rx) toast('Phone connection interrupted…', 'err');
        // the link is gone: stop coaching a frozen frame and wait for the phone on the same code
        if (st === 'failed' || st === 'closed') lostPhone(rx, 'Lost the phone. Waiting for it to reconnect on the same code; the rep is paused.');
      });
      if (receiver !== rx || disposed) return;
      await startCamera(s, lost);
      if ((mode as Mode) === 'camera') toast('Phone camera connected.');
    } catch (e) {
      if (receiver !== rx) return;
      const msg = (e as Error).message;
      if (msg !== 'cancelled') {
        state.textContent = msg.toUpperCase();
        toast(msg, 'err', 6000);
      }
    }
  }

  function sendPhoneStatus(): void {
    if (!receiver || !phoneStream) return;
    const now = performance.now();
    if (now - lastPhoneStatus < 250) return;
    lastPhoneStatus = now;
    const n = engine.stepCount;
    const done = engine.state === 'done';
    const i = Math.min(engine.step, n - 1);
    const live = done ? engine.total() : lastUpdate && engine.state === 'active' ? lastUpdate.live : undefined;
    receiver.status({ step: done ? 'Rep complete' : `${i + 1}/${n} · ${P().steps[i]?.label ?? ''}`, live: live !== undefined && Number.isFinite(live) ? live : undefined, state: engine.state });
  }

  function scheduleCamera(): void {
    if (mode !== 'camera') return;
    if ('requestVideoFrameCallback' in video) vfcHandle = video.requestVideoFrameCallback(onCameraFrame);
    else rafHandle = requestAnimationFrame(() => onCameraFrame());
  }

  function onCameraFrame(_now?: number, meta?: VideoFrameCallbackMetadata): void {
    if (mode !== 'camera' || !tracker) return;
    if (pausedAt) return scheduleCamera();
    if (video.currentTime !== lastVideoTime && video.readyState >= 2) {
      lastVideoTime = video.currentTime;
      lastFrameWall = performance.now();
      const now = performance.now();
      const captured = meta?.captureTime ?? meta?.presentationTime ?? now;
      let raw = tracker.detect(video, now);
      const det = performance.now() - now;
      if (warm > 3) {
        detLat.add(det);
        waitLat.add(now - captured);
      }
      if (benchHands && !raw.length) raw = benchHands((now - clock0) / 1000);
      if (warm > 3) detMs = detMs ? detMs * 0.9 + det * 0.1 : det;
      const t = camTime(captured);
      if (calPanel && warm % 5 === 0) lastLuma = sampleLuma();
      const tr = tracking.process(raw, t, aspect);
      const sample = !calPanel && engine.isAngleStep ? measureFromVideo(tr.hands) : undefined;
      process(tr, t, now, sample, captured);
      // requestVideoFrameCallback runs inside the rendering update: draw now, it shows this frame
      flushPaint();
      if (warm > 3) mainLat.add(performance.now() - now);
    }
    scheduleCamera();
  }

  /** Session time (s) of a camera frame, from its capture time; strictly increasing. */
  function camTime(captured: number): number {
    let t = (captured - clock0) / 1000;
    if (t <= lastCamT) t = lastCamT + 1e-4;
    lastCamT = t;
    return t;
  }

  /** A detection result from the worker. */
  function onDetection(r: DetectResult): void {
    if (mode !== 'camera') return;
    if (pausedAt) return; // Watch / countdown: coaching time is stopped
    const now = performance.now();
    lastFrameWall = now;
    const det = r.detEnd - r.detStart;
    if (warm > 3) {
      detLat.add(det);
      waitLat.add(r.detStart - r.captured);
      detMs = detMs ? detMs * 0.9 + det * 0.1 : det;
    }
    // the stream's own size (a phone turned sideways changes it mid-session)
    if (r.width && r.height && Math.abs(r.width / r.height - aspect) > 0.01) aspect = r.width / r.height;
    let raw = r.hands;
    if (benchHands && !raw.length) raw = benchHands((now - clock0) / 1000);
    const t = camTime(r.captured);
    lastExtras = { bend: r.bend !== undefined, luma: r.luma };
    if (calPanel && r.luma !== undefined) lastLuma = r.luma;
    const tr = tracking.process(raw, t, aspect);
    const sample = !calPanel && engine.isAngleStep ? (r.bend !== undefined ? fromWorkerBend(r.bend) : measureFromVideo(tr.hands)) : undefined;
    process(tr, t, now, sample, r.captured);
    source?.setExtras({ rod: !calPanel && engine.isAngleStep, luma: !!calPanel });
    if (warm > 3) mainLat.add(performance.now() - now);
  }

  function fromWorkerBend(b: WorkerBend | null): AngleSample {
    if (!b) {
      lastBend = null;
      return { value: null };
    }
    lastBend = { norm: { vertex: b.vertex, endA: b.endA, endB: b.endB } };
    return { value: b.angle, confidence: b.confidence };
  }

  /** Runs the bend detector on a 320-px-wide grayscale copy of the camera frame. */
  function measureFromVideo(hands: HandObs[]): AngleSample {
    const gw = 320;
    const gh = Math.round(gw / aspect);
    if (grayCanvas.width !== gw || grayCanvas.height !== gh) {
      grayCanvas.width = gw;
      grayCanvas.height = gh;
    }
    const c = grayCanvas.getContext('2d', { willReadFrequently: true })!;
    c.drawImage(video, 0, 0, gw, gh);
    const img = toGray(c.getImageData(0, 0, gw, gh).data, gw, gh);
    return measureImage(img, hands);
  }

  function measureImage(img: { w: number; h: number; data: Uint8Array | Uint8ClampedArray }, hands: HandObs[]): AngleSample {
    const m = measureBend(img, handPrior(hands, img.w, img.h));
    if (!m) {
      lastBend = null;
      return { value: null };
    }
    const n = (p: [number, number]): [number, number] => [p[0] / img.w, p[1] / img.h];
    lastBend = { ...m, norm: { vertex: n(m.vertex), endA: n(m.endA), endB: n(m.endB) } };
    return { value: m.angle, confidence: m.confidence };
  }

  /** Mean luma (0..255) of the camera image, from a 32×24 thumbnail. */
  function sampleLuma(): number | undefined {
    try {
      const c = lumaCanvas.getContext('2d', { willReadFrequently: true })!;
      c.drawImage(video, 0, 0, 32, 24);
      const d = c.getImageData(0, 0, 32, 24).data;
      let sum = 0;
      for (let i = 0; i < d.length; i += 4) sum += 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2];
      return sum / (d.length / 4);
    } catch {
      return undefined;
    }
  }

  // ---------------------------------------------------------------- calibration
  function openCalibration(source: 'camera' | 'demo'): void {
    calPanel?.el.remove();
    calPanel = new CalibrationPanel({
      pack: base,
      source,
      onCancel: () => closeCalibration(),
      onUse: (c) => void useCalibration(c),
    });
    stage.append(calPanel.el);
    result.hidden = true;
    lastLuma = undefined;
  }

  function closeCalibration(): void {
    calPanel?.el.remove();
    calPanel = null;
    if (mode === 'demo' && demoCal) {
      demoCal = false;
      stopAll();
      empty.hidden = false;
      renderSide(true);
    }
    engine.reset();
    resetRepState();
    drawStage();
  }

  async function useCalibration(c: Calibration): Promise<void> {
    const where = await setCalibration(learner, c);
    learner = { ...learner, calibration: c };
    conv.preset(c.swapped);
    newEngine();
    renderCalChip();
    toast(where === 'saved' ? 'Calibration saved to your profile.' : 'Calibration kept for this session (tick the consent box to remember it).');
    closeCalibration();
  }

  async function startCalibration(): Promise<void> {
    await endRep();
    if (mode === 'camera') openCalibration('camera');
    else {
      await startCamera();
      if ((mode as Mode) === 'camera') openCalibration('camera');
    }
  }
  calBtn.addEventListener('click', () => void startCalibration());
  calBtn2.addEventListener('click', () => void startCalibration());

  let demoCal = false;
  calDemoBtn.addEventListener('click', () => {
    stopAll();
    demoCal = true;
    demoFrames = calibrationFrames(1 + Math.floor(Math.random() * 1000));
    aspect = 4 / 3;
    demoIdx = 0;
    mode = 'demo';
    empty.hidden = true;
    video.hidden = true;
    beginSession();
    openCalibration('demo');
    demoStart = performance.now();
    const tick = () => {
      if (mode !== 'demo' || !demoCal) return;
      const now = performance.now();
      const el = (now - demoStart) / 1000;
      while (demoIdx < demoFrames.length && demoFrames[demoIdx].t <= el) {
        const f = demoFrames[demoIdx++];
        process(tracking.process(f.hands, f.t, aspect), f.t, now);
      }
      flushPaint();
      if (demoIdx < demoFrames.length) rafHandle = requestAnimationFrame(tick);
    };
    rafHandle = requestAnimationFrame(tick);
  });

  // ---------------------------------------------------------------- demo
  demoBtn.addEventListener('click', () => startDemo());
  function makeDemo(): { frames: HandFrame[]; aspect: number } {
    const seed = 1 + Math.floor(Math.random() * 1000);
    const lefty = demoKind === 'lefty';
    if (base.source.synthetic && base.id.startsWith('demo-')) {
      // a bit larger than the expert so the demo reads like someone close to a laptop camera
      const frames = learnerFixture(lefty ? 'good' : (demoKind as Exclude<DemoKind, 'lefty' | 'mistakes'>), seed, { scale: 1.45, mirror: lefty }).frames;
      return { frames, aspect: 4 / 3 };
    }
    const pack = base;
    const a = packAspect(pack);
    const first = pack.steps[0].start;
    const last = pack.steps[pack.steps.length - 1].end;
    let src = pack.frames.slice(Math.max(0, first - pack.fps), Math.min(pack.frames.length, last + pack.fps));
    if (pack.source.view === 'pov') {
      // a webcam learner faces the camera: show them the 180°-turned expert
      src = src.map((f) => ({ t: f.t, hands: f.hands.map((x) => ({ ...x, lm: x.lm.map((v, j) => (j % 3 === 0 ? 1 - v : j % 3 === 2 ? -v : v)) })) }));
    }
    if (demoKind === 'wrong' || demoKind === 'mistakes') src = src.map((f, i) => ({ t: f.t, hands: src[src.length - 1 - i].hands }));
    const frames = perturbFrames(src, {
      fps: 30,
      aspect: a,
      seed,
      noise: demoKind === 'sloppy' ? 0.007 : 0.0025,
      speedJitter: demoKind === 'sloppy' ? 0.5 : 0.3,
      offset: [0.04, 0.03],
      scale: 0.9,
    });
    return { frames: lefty ? mirrorFrames(frames) : frames, aspect: a };
  }

  function startDemo(): void {
    stopAll();
    demoCal = false;
    calPanel?.el.remove();
    calPanel = null;
    demoLearner = null;
    if (hasAngleSteps(base)) return startRodDemo();
    if (demoKind === 'mistakes' && base.source.synthetic && base.id.startsWith('demo-')) return void startMistakesDemo();
    const d = makeDemo();
    demoFrames = d.frames;
    aspect = d.aspect;
    demoIdx = 0;
    mode = 'demo';
    demoRow.hidden = false;
    empty.hidden = true;
    video.hidden = true;
    beginSession();
    demoStart = performance.now();
    const tick = () => {
      if (mode !== 'demo') return;
      if (pausedAt) {
        rafHandle = requestAnimationFrame(tick);
        return;
      }
      const now = performance.now();
      const el = (now - demoStart) / 1000;
      let pushed = false;
      while (demoIdx < demoFrames.length && demoFrames[demoIdx].t <= el) {
        // the demo goes through the same tracking clean-up as the camera
        const f = demoFrames[demoIdx];
        process(tracking.process(f.hands, f.t, aspect), f.t, now);
        demoIdx++;
        pushed = true;
      }
      if (!pushed && demoIdx >= demoFrames.length && engine.state !== 'done' && demoFrames.length) {
        // learner holds the final pose until the engine finishes or times out
        process(tracking.process(demoFrames[demoFrames.length - 1].hands, el, aspect), el, now);
      }
      flushPaint();
      rafHandle = requestAnimationFrame(tick);
    };
    rafHandle = requestAnimationFrame(tick);
  }

  // ---------------------------------------------------------------- 60-second demo
  /** Makes `id` the coached pack right away (without waiting for the active-pack event). */
  async function usePack(id: string): Promise<void> {
    if (base.id === id) return;
    await endRep();
    if (watching) stopWatch(false);
    base = id === ROD_PACK.id ? ROD_PACK : demoPack();
    newEngine();
    chooseActive(id); // tells the rest of the app; onActive sees base already switched
    await fillPacks();
    await loadMedia();
  }

  function setDemoKind(k: DemoKind): void {
    demoKind = k;
    demoSeg.set(k);
    demoSeg2.set(k);
  }

  async function tourDemo(packId: string, kind: DemoKind): Promise<void> {
    tourOwns = true;
    try {
      await usePack(packId);
      setDemoKind(kind);
      result.hidden = true;
      startDemo();
    } finally {
      tourOwns = false;
    }
  }

  async function startTour(): Promise<void> {
    stopTour();
    const ui = new TourBar(() => void endTour(false));
    stage.append(ui.el);
    const t: NonNullable<typeof tour> = { ui, t0: performance.now(), phase: 'knot', timer: 0, fixStep: -1 };
    tour = t;
    ui.show('1 / 3', 'One expert video, one learner', 'Cyan dashed hands: the expert, taken from one tutorial video. White: a learner tying a square knot (simulated, so no camera is needed). Watch what the coach says when they go wrong.');
    t.timer = window.setInterval(() => {
      if (tour !== t || t.phase === 'end') return;
      const sec = (performance.now() - t.t0) / 1000;
      ui.tick(sec);
      if (sec > TOUR_SEC + 4) void finishTour();
    }, 200);
    await tourDemo(demoPack().id, 'mistakes');
  }

  function tourEvent(ev: CoachEvent): void {
    const t = tour!;
    if (t.phase === 'knot') {
      if (ev.type === 'tip' && ev.tip.mistake && ev.tip.mistake !== 'refine') {
        t.fixStep = ev.step;
        t.ui.show('2 / 3', `Step ${ev.step + 1}: what went wrong`, `The coach names the mistake, “${ev.tip.text}”, points at the fix with the amber arrow and replays the step on the ghost. One tip at a time, spoken if Voice tips is on.`);
      } else if (ev.type === 'step-complete' && ev.result.index === t.fixStep) {
        t.ui.show('2 / 3', `Step ${ev.result.index + 1}: fixed`, `The learner took the tip: step ${ev.result.index + 1} passed at ${fmtPct(ev.result.score)} % on the next try. Every step is matched with time warping, so speed doesn’t matter, only shape.`);
        t.fixStep = -1;
      } else if (ev.type === 'rep-complete') {
        t.phase = 'knot-done';
        setTimeout(() => {
          if (tour !== t) return;
          t.phase = 'rod';
          t.ui.show('3 / 3', 'Second skill: bend a rod to 45°, then 90°', 'Object-aware: a line detector finds the rod in the camera image and measures the bend live. Each target must be held within ±3°; overshoot and the coach says so.');
          void tourDemo(ROD_PACK.id, 'sloppy').then(() => {
            // if the tab is closed during the demo, the next visit opens on the knot, not the rod
            if (tour === t) setActivePackId(demoPack().id);
          });
        }, 2600);
      }
    } else if (t.phase === 'rod' && ev.type === 'rep-complete') {
      setTimeout(() => {
        if (tour === t) void finishTour();
      }, 1800);
    }
  }

  async function finishTour(): Promise<void> {
    const t = tour;
    if (!t || t.phase === 'end') return;
    t.phase = 'end';
    result.hidden = true; // the end card replaces the rep panel
    t.ui.tick(TOUR_SEC);
    t.ui.end('One expert video in, a live coach out.', 'Point your webcam at your hands to try the square knot yourself: the 3-second calibration measures your hands first. Or extract a new skill from any tutorial video on sheet 02.', [
      { label: 'Try it with your camera', primary: true, on: () => void endTour(true) },
      { label: 'Watch again', on: () => void startTour() },
      { label: 'Close', on: () => void endTour(false) },
    ]);
  }

  /** Leaves the demo: back to the knot, and the camera if asked. */
  async function endTour(camera: boolean): Promise<void> {
    if (!tour) return;
    stopTour();
    tourOwns = true;
    try {
      stopAll();
      await usePack(demoPack().id);
      setDemoKind('good');
      result.hidden = true;
      empty.hidden = false;
      renderSide(true);
      drawStage();
    } finally {
      tourOwns = false;
    }
    if (camera) await startCalibration();
  }

  function stopTour(): void {
    if (!tour) return;
    clearInterval(tour.timer);
    tour.ui.el.remove();
    tour = null;
  }

  /**
   * The "mistakes" demo: a simulated learner makes a real mistake on most steps, the coach names
   * it (tip, arrow, ghost replay), and the learner takes the tip on the next attempt.
   */
  async function startMistakesDemo(): Promise<void> {
    const { DemoLearner } = await import('../sim/demoLearner');
    const dl = new DemoLearner(1 + Math.floor(Math.random() * 1000));
    demoLearner = dl;
    aspect = dl.camera.cam.aspect;
    mode = 'demo';
    demoRow.hidden = false;
    empty.hidden = true;
    video.hidden = true;
    beginSession();
    demoStart = performance.now();
    let next = 0;
    const tick = () => {
      if (mode !== 'demo' || demoLearner !== dl) return;
      if (pausedAt) {
        rafHandle = requestAnimationFrame(tick);
        return;
      }
      const now = performance.now();
      const el = (now - demoStart) / 1000;
      while (next <= el && engine.state !== 'done') {
        const raw = dl.frame(next, engine.step, false);
        process(tracking.process(raw, next, aspect), next, now);
        next = dl.camera.nextFrame(next);
      }
      flushPaint();
      if (engine.state !== 'done') rafHandle = requestAnimationFrame(tick);
    };
    rafHandle = requestAnimationFrame(tick);
  }

  /** Camera-free rod demo: synthetic camera frames go through the real bend detector. */
  function startRodDemo(): void {
    rodDemo = true;
    aspect = 4 / 3;
    mode = 'demo';
    demoRow.hidden = false;
    empty.hidden = true;
    video.hidden = true;
    sceneCanvas.hidden = false;
    sceneCanvas.width = 320;
    sceneCanvas.height = 240;
    beginSession();
    demoStart = performance.now();
    const seed = 1 + Math.floor(Math.random() * 1000);
    const sctx = sceneCanvas.getContext('2d')!;
    const rgba = sctx.createImageData(320, 240);
    const lefty = demoKind === 'lefty';
    let lastT = -1;
    const tick = () => {
      if (mode !== 'demo' || !rodDemo) return;
      if (pausedAt) {
        rafHandle = requestAnimationFrame(tick);
        return;
      }
      const now = performance.now();
      const t = (now - demoStart) / 1000;
      if (t - lastT >= 1 / 30) {
        lastT = t;
        const bend = rodDemoAngle(demoKind === 'mistakes' ? 'sloppy' : demoKind, t);
        const sc = renderRodScene({
          w: 320,
          h: 240,
          bend,
          dir: (lefty ? 0 : 180) + 4 * Math.sin(t * 0.4),
          sign: lefty ? 1 : -1,
          vertex: [160 + 6 * Math.sin(t * 0.3), 150 + 4 * Math.cos(t * 0.5)],
          armA: 0.5,
          armB: 0.48,
          noise: 5,
          clutter: 7,
          hands: true,
          seed,
        });
        // blueprint-tinted monochrome "camera"
        const d = rgba.data;
        for (let i = 0, j = 0; j < sc.gray.length; i += 4, j++) {
          const g = sc.gray[j] / 255;
          d[i] = 7 + g * 180;
          d[i + 1] = 26 + g * 205;
          d[i + 2] = 46 + g * 209;
          d[i + 3] = 255;
        }
        sctx.putImageData(rgba, 0, 0);
        const hands = sc.hands.map((x) => ({ ...x, lm: x.lm.slice() }));
        const tr = tracking.process(hands, t, aspect);
        process(tr, t, now, measureImage({ w: 320, h: 240, data: sc.gray }, tr.hands));
      }
      flushPaint();
      rafHandle = requestAnimationFrame(tick);
    };
    rafHandle = requestAnimationFrame(tick);
  }

  // ---------------------------------------------------------------- session
  function beginSession(): void {
    clock0 = performance.now();
    pausedAt = watching ? performance.now() : 0;
    tracking.reset();
    lastTrack = null;
    anchor = null;
    lastFrameAt = 0;
    fps = 0;
    detMs = 0;
    matchMs = 0;
    warm = 0;
    lastCamT = -Infinity;
    paintCapture = -Infinity;
    engine.reset();
    resetRepState();
  }

  /** Picks a paused rep back up after the phone reconnected: same engine and rep, fresh filters. */
  function resumeSession(): void {
    // the rep clock skips the time the phone was away, so no step times out over the gap
    clock0 += performance.now() - suspendedAt;
    tracking.reset();
    lastTrack = null;
    anchor = null;
    lastFrameAt = 0;
    warm = 0;
  }

  /** Stops every source. `keepPhone` keeps the WebRTC link (used when its stream takes over). */
  function stopAll(keepPhone = false): void {
    if (watching) stopWatch(false);
    clearInterval(phoneWatch);
    phoneWatch = 0;
    if (!keepPhone) {
      // any other source (or none) ends the phone session; the code itself is kept for this tab
      const was = recallRoom();
      if (was?.active) rememberRoom(was.room, false);
      receiver?.close();
      receiver = null;
      phoneStream = null;
      qrPanel.hidden = true;
    }
    source?.stop();
    if (vfcHandle && 'cancelVideoFrameCallback' in video) video.cancelVideoFrameCallback(vfcHandle);
    cancelAnimationFrame(rafHandle);
    vfcHandle = 0;
    rafHandle = 0;
    if (stream !== phoneStream || !keepPhone) stream?.getTracks().forEach((t) => t.stop());
    stream = null;
    video.srcObject = null;
    mode = 'idle';
    demoRow.hidden = true;
    rodDemo = false;
    viewsFor = ''; // another source next time: learn its camera afresh
    if (!tourOwns) stopTour();
    sceneCanvas.hidden = true;
    lastBend = null;
    stopSpeaking();
  }

  stopBtn.addEventListener('click', async () => {
    await endRep();
    calPanel?.el.remove();
    calPanel = null;
    demoCal = false;
    stopAll();
    empty.hidden = false;
    result.hidden = true;
    renderSide(true);
    hudR.textContent = '';
    drawStage();
  });
  restartBtn.addEventListener('click', () => void restart());
  skipBtn.addEventListener('click', () => {
    if (mode === 'idle') return;
    if (watching) stopWatch();
    handleEvents(engine.skip());
    renderScores();
  });

  async function restart(): Promise<void> {
    if (watching) stopWatch();
    await endRep();
    engine.reset();
    resetRepState();
    if (mode === 'demo') startDemo();
  }

  /** Saves an unfinished rep when the learner bails out mid-way (if they did anything). */
  async function endRep(): Promise<void> {
    suspendedAt = 0; // a deliberate end: a phone that comes back starts a new rep
    if (repSaved || engine.state !== 'active') return;
    if (!engine.results.length && engine.lastT - engine.repStartT < 3) return;
    await persistRep(false);
  }

  async function persistRep(completed: boolean): Promise<void> {
    repSaved = true;
    if (!hasConsent()) {
      repStatus.textContent = 'Not saved — tick the consent box to keep a rep log.';
      return;
    }
    const rep: Rep = {
      skillId: base.id,
      skillName: base.name,
      learnerId: learner.id,
      learnerName: learner.name,
      handed: engine.handed ?? undefined,
      createdAt: new Date().toISOString(),
      durationSec: Math.round((engine.lastT - engine.repStartT) * 10) / 10,
      total: engine.total(),
      completed,
      steps: engine.results.map((r) => ({ ...r, durationSec: Math.round(r.durationSec * 100) / 100 })),
      frames: repFrames,
      source: mode === 'demo' ? 'demo' : phoneStream ? 'phone' : 'camera',
      aspect: Math.round(aspect * 1000) / 1000,
    };
    try {
      const id = await saveRep(rep);
      repStatus.textContent = `Saved as rep #${id}${completed ? '' : ' (unfinished)'}.`;
    } catch (e) {
      repStatus.textContent = e instanceof ConsentError ? 'Not saved — consent is off.' : `Save failed: ${(e as Error).message}`;
    }
  }

  // ---------------------------------------------------------------- per frame
  function process(tr: TrackResult, t: number, now: number, angle?: AngleSample, captured?: number): void {
    if (captured !== undefined && warm > 3) paintCapture = Math.max(paintCapture, captured);
    const hands = tr.hands;
    lastTrack = tr;
    if (lastFrameAt && ++warm > 3) {
      const inst = 1000 / Math.max(1, now - lastFrameAt);
      fps = fps ? fps * 0.9 + inst * 0.1 : inst;
    }
    lastFrameAt = now;
    if (calPanel) {
      calPanel.push(hands, t, aspect, mode === 'camera' ? lastLuma : undefined);
      lastHands = hands;
      requestPaint(false);
      return;
    }
    conv.observe(hands);
    const m0 = performance.now();
    const u = engine.push({ t, hands, jitter: tracking.jitter }, aspect, angle);
    const m = performance.now() - m0;
    matchMs = matchMs ? matchMs * 0.9 + m * 0.1 : m;
    if (engine.state === 'active' && t - lastRecT >= 1 / REC_FPS - 1e-3 && t - engine.repStartT <= REC_MAX_SEC) {
      lastRecT = t;
      const st = P().steps[Math.min(u.step, P().steps.length - 1)];
      repFrames.push({
        t: Math.round((t - engine.repStartT) * 1000) / 1000,
        hands: hands.map((x) => ({ side: x.side, score: Math.round(x.score * 100) / 100, lm: x.lm.map((v) => Math.round(v * 1e4) / 1e4) })),
        s: u.step,
        e: st.end > st.start ? Math.min(st.end - 1, st.start + u.stepFrame) : undefined,
        a: u.angle && Number.isFinite(u.angle.value) ? Math.round(u.angle.value * 10) / 10 : undefined,
      });
    }
    lastUpdate = u;
    lastHands = hands;
    if (u.events.length) handleEvents(u.events);
    requestPaint(u.events.length > 0);
  }

  // ---------------------------------------------------------------- paint (once per display frame)
  let paintRaf = 0;
  let paintDirty = false;
  let paintForce = false;
  /** newest camera capture time whose feedback has not been painted yet (-Infinity = none) */
  let paintCapture = -Infinity;

  /** Coalesces any number of processed frames into one draw in the next rendering update. */
  function requestPaint(force: boolean): void {
    paintDirty = true;
    paintForce ||= force;
    if (!paintRaf) paintRaf = requestAnimationFrame(paint);
  }

  /** Paints now if anything is pending (called from inside a rendering update). */
  function flushPaint(): void {
    if (!paintDirty) return;
    cancelAnimationFrame(paintRaf);
    paint();
  }

  function paint(): void {
    paintRaf = 0;
    if (!paintDirty) return;
    paintDirty = false;
    const force = paintForce;
    paintForce = false;
    const p0 = performance.now();
    drawStage();
    renderSide(force);
    if (mode !== 'idle' && warm > 3) paintLat.add(performance.now() - p0);
    if (paintCapture > -Infinity) {
      latency.add(performance.now() - paintCapture);
      paintCapture = -Infinity;
    }
  }

  function handleEvents(events: CoachEvent[]): void {
    for (const ev of events) {
      if (tour) tourEvent(ev);
      switch (ev.type) {
        case 'rep-start':
          repStatus.textContent = 'Rep in progress…';
          break;
        case 'step-complete':
        case 'step-timeout':
          renderScores(ev.result.index);
          if (ev.type === 'step-timeout') setTip(`Step ${ev.result.index + 1} timed out — moving on.`, false);
          else {
            // an old tip must not linger once the step is done: say how it went and what is next
            const nextStep = base.steps[ev.result.index + 1];
            setNote(`Step ${ev.result.index + 1} done · ${fmtPct(ev.result.score)} %.${nextStep ? ` Next: ${nextStep.label}.` : ''}`);
          }
          break;
        case 'tip':
          setTip(ev.tip.text, true);
          activeTip = { tip: ev.tip, step: ev.step, at: performance.now() };
          // the demo learner takes a named mistake to heart on its next attempt
          if (demoLearner && ev.tip.mistake && ev.tip.mistake !== 'refine') demoLearner.heard(ev.step);
          break;
        case 'rep-complete':
          setNote(`Rep complete · ${fmtPct(ev.total)} %.`);
          renderScores();
          showResult(ev.total);
          void persistRep(true);
          break;
      }
    }
  }

  /** A quiet status line in the note bar (not a tip: no highlight, not spoken). */
  function setNote(text: string): void {
    tipText.textContent = text;
    tipBar.classList.remove('hot');
  }

  function setTip(text: string, say: boolean): void {
    tipText.textContent = text;
    tipBar.classList.remove('hot');
    void tipBar.offsetWidth; // restart the highlight animation
    tipBar.classList.add('hot');
    if (say && prefs.voice) speak(text);
  }

  // ---------------------------------------------------------------- side panel
  // side panel and HUD nodes that change every frame are built once and patched in place
  const angVal = h('div', { class: 'co-angle-val num' }, '—');
  const angTarget = h('div', { class: 'num' }, '—');
  const angDelta = h('div', { class: 'num' }, '—');
  const angHold = h('div', { class: 'num' }, '—');
  angleRow.append(
    h('div', {}, h('div', { class: 'label' }, 'Bend'), angVal),
    h('div', {}, h('div', { class: 'label' }, 'Target'), angTarget),
    h('div', {}, h('div', { class: 'label' }, 'Δ'), angDelta),
    h('div', {}, h('div', { class: 'label' }, 'Hold'), angHold),
  );
  const hudOn = h('span', { class: 'on' }, '');
  const hudMode = document.createTextNode('IDLE');
  const hudStats = document.createTextNode('');
  hudL.replaceChildren(hudOn, hudMode, hudStats);
  let liveCell: HTMLElement | null = null;
  let liveCellIdx = -1;
  let lastHudStats = 0;

  /** Updates the side panel and HUD. Writes only what changed; HUD timings refresh at 4 Hz. */
  function renderSide(force: boolean): void {
    const now = performance.now();
    const pack = P();
    const n = engine.stepCount;
    const done = engine.state === 'done';
    const i = Math.min(engine.step, n - 1);
    setText(stepNo, done ? `REP COMPLETE · ${n} / ${n}` : `STEP ${String(i + 1).padStart(2, '0')} / ${String(n).padStart(2, '0')}`);
    setText(stepLabel, done ? 'Well done — see the scores below.' : pack.steps[i].label);
    const u = lastUpdate;
    const prog = done ? 1 : u && engine.state === 'active' ? u.progress : 0;
    setStyle(stepMeter.firstElementChild as HTMLElement, 'width', `${(prog * 100).toFixed(1)}%`);
    const live = u && engine.state === 'active' ? u.live : NaN;
    const liveText = engine.state === 'waiting' ? '—' : done ? fmtPct(engine.total()) : fmtPct(live);
    setText(liveNum, liveText);
    setHidden(pctEl, liveText === '—');
    setStyle(liveNum, 'color', done ? scoreColor(engine.total()) : scoreColor(live));
    setText(liveCaption, done ? 'Rep total' : engine.state === 'waiting' ? 'Waiting for hands' : 'Live match');
    setStyle(gauge.firstElementChild as HTMLElement, 'left', `${Math.max(0, Math.min(100, done ? engine.total() : Number.isFinite(live) ? live : 0)).toFixed(1)}%`);
    setHidden(stepScoreBox, done);
    setText(stepScoreEl, u && engine.state === 'active' && Number.isFinite(u.dtw?.fullCost ?? NaN) && u.progress > 0.5 ? `${fmtPct(u.stepScore)} %` : '—');
    if (liveCellIdx !== i || (liveCell && !liveCell.isConnected)) {
      liveCell = scoreBody.querySelector<HTMLElement>(`tr[data-i="${i}"] .live`);
      liveCellIdx = i;
    }
    if (liveCell && !done && engine.state === 'active') {
      setText(liveCell, fmtPct(live));
      setStyle(liveCell, 'color', scoreColor(live));
    }
    const ang = u?.angle;
    setHidden(angleRow, !engine.isAngleStep || done);
    if (!angleRow.hidden) {
      const chk = pack.steps[i].angle!;
      const val = ang && Number.isFinite(ang.value) ? ang.value : NaN;
      const delta = val - chk.target;
      setText(angVal, Number.isFinite(val) ? `${val.toFixed(1)}°` : '—');
      setStyle(angVal, 'color', Number.isFinite(val) ? (ang!.within ? 'var(--good)' : 'var(--attn)') : 'var(--ink-4)');
      setText(angTarget, `${chk.target}° ±${chk.tol}`);
      setText(angDelta, Number.isFinite(delta) ? `${delta >= 0 ? '+' : '−'}${Math.abs(delta).toFixed(1)}°` : '—');
      setText(angHold, `${((ang?.hold ?? 0) * chk.holdSec).toFixed(1)} / ${chk.holdSec.toFixed(1)} s`);
      // a bend tip must not outlive the bend it was about: within tolerance, the note says hold
      if (activeTip && ['more', 'less', 'straighten'].includes(activeTip.tip.key)) {
        if (ang?.within) {
          activeTip = null;
          setNote(`On target: hold it there for ${chk.holdSec.toFixed(1)} s.`);
        } else if (Number.isFinite(val)) {
          // the written tip follows the live reading (it was spoken once, when it was given)
          const now = angleTip(val, chk.target, chk.tol);
          if (now) setText(tipText, now.text);
        }
      }
    }
    setText(totalEl, engine.results.length ? `${fmtPct(done ? engine.total() : engine.runningTotal())} %` : '—');
    setText(hudOn, mode === 'camera' ? `● ${phoneStream ? 'PHONE' : 'CAM'}` : mode === 'demo' ? '● DEMO' : '');
    setText(hudMode, mode === 'camera' ? (calPanel ? ' CALIBRATION' : '') : mode === 'demo' ? ` ${calPanel ? 'CALIBRATION' : demoKind.toUpperCase()}` : receiver ? 'WAITING FOR THE PHONE' : 'IDLE');
    if (force || now - lastHudStats >= 250) {
      lastHudStats = now;
      const det = mode === 'camera' ? ` · DET ${detMs.toFixed(1)} MS` : '';
      const lat = mode === 'camera' && latency.count ? ` · LAT ${latency.stats().p50.toFixed(0)} MS` : '';
      setText(hudStats, mode === 'idle' ? '' : ` · ${fps.toFixed(1)} FPS${det}${lat} · MATCH ${matchMs.toFixed(2)} MS`);
    }
    // in words: "AUTO…" read as clipped text and "AUTO→RIGHT" as a code
    const hd = engine.handed ? `${engine.handed.toUpperCase()}-HANDED${engine.mode === 'auto' ? '' : ' (SET)'}` : 'CHECKING HANDEDNESS';
    const ungraded = lastUpdate?.graded === false && engine.state === 'active';
    // the camera turn the coach has learned and grades through (shown once it is noticeable)
    const vw = engine.engine.view;
    const deg = (r: number) => Math.round((r * 180) / Math.PI);
    const turns = (
      [
        ['ROLL', vw.roll],
        ['TILT', vw.tilt],
        ['YAW', vw.yaw],
      ] as const
    )
      .filter(([, r]) => Math.abs(deg(r)) >= 3)
      .map(([k, r]) => `${k} ${-deg(r)}°`);
    const turn = turns.length ? ` · CAMERA ${turns.join(' ')}` : '';
    // a jittery stream (dim light, a poor webcam) is smoothed harder; say so, and what helps
    const jit = mode === 'camera' && tracking.jitter > tracking.opts.jitterLo ? ' · JITTERY: MORE LIGHT HELPS' : '';
    setText(hudR, `${ungraded ? 'NOT GRADED · TRACKING UNSURE · ' : ''}HANDS ${lastHands.length}/2 · ${hd}${conv.swapped ? ' · L/R SWAPPED' : ''}${turn}${jit}`);
    hudR.classList.toggle('warn', ungraded);
    sendPhoneStatus();
  }

  function renderScores(flash = -1): void {
    const pack = P();
    const n = pack.steps.length;
    scoreBody.replaceChildren(
      ...pack.steps.map((s, i) => {
        const r = engine.results.find((x) => x.index === i);
        const isCur = !r && i === engine.step && engine.state !== 'done';
        const scoreCell = r
          ? h('td', { class: 'n', style: `color:${scoreColor(r.score)}` }, `${fmtPct(r.score)}${r.completed ? '' : '*'}`)
          : h('td', { class: 'n live dim' }, isCur ? '…' : '—');
        return h(
          'tr',
          { 'data-i': i, class: `${isCur ? 'on' : ''} ${i === flash ? 'flash' : ''}` },
          h('td', { class: 'n mono dim' }, String(i + 1).padStart(2, '0')),
          h('td', {}, s.label),
          h('td', { class: 'n dim' }, s.angle ? `${s.angle.target}°±${s.angle.tol}` : `${stepDuration(pack, i).toFixed(1)}s`),
          scoreCell,
        );
      }),
    );
    if (!n) scoreBody.replaceChildren();
  }

  function showResult(total: number): void {
    const rows = engine.results.map((r) =>
      h(
        'div',
        { class: 'co-res-row' },
        h('span', { class: 'mono dim' }, String(r.index + 1).padStart(2, '0')),
        h('span', {}, r.label),
        h('span', { class: 'co-res-bar' }, h('i', { style: `width:${r.score}%;background:${scoreColor(r.score)}` })),
        h('span', { class: 'num', style: `color:${scoreColor(r.score)}` }, `${fmtPct(r.score)}${r.completed ? '' : '*'}`),
      ),
    );
    result.replaceChildren(
      h(
        'div',
        { class: 'co-res-panel frame' },
        h('div', { class: 'label' }, 'REP COMPLETE'),
        h('div', { class: 'co-res-total num', style: `color:${scoreColor(total)}` }, `${fmtPct(total)}`, h('span', {}, '%')),
        ...rows,
        engine.results.some((r) => !r.completed) ? h('div', { class: 'muted', style: 'font-size:12px' }, '* skipped or timed out') : null,
        h(
          'div',
          { class: 'row', style: 'margin-top:12px' },
          h('button', { class: 'btn primary', onclick: () => void restart() }, 'Another rep'),
          h('a', { class: 'btn', href: '#/history' }, 'Rep log'),
        ),
      ),
    );
    result.hidden = false;
  }

  // ---------------------------------------------------------------- drawing
  function drawStage(): void {
    if (stage.dataset.aspect !== String(aspect)) {
      stage.dataset.aspect = String(aspect);
      stage.style.aspectRatio = String(aspect);
      // keep the whole stage on screen: width limited by the viewport height
      stage.style.width = `min(100%, calc((100vh - 300px) * ${aspect.toFixed(4)}))`;
    }
    const v = fitCanvas(overlay, aspect, prefs.mirror, sizes.get(overlay));
    const ctx = overlay.getContext('2d')!;
    ctx.clearRect(0, 0, v.w, v.h);
    const paper = mode !== 'camera' && !rodDemo;
    ctx.drawImage(
      cachedLayer(paper ? 'coach-paper' : 'coach-cam', v.w, v.h, (c) => {
        if (paper) {
          c.fillStyle = COLORS.paper;
          c.fillRect(0, 0, v.w, v.h);
          drawGrid(c, v, 24);
        } else drawGrid(c, v, 48, 0.55);
        drawRulers(c, v);
      }),
      0,
      0,
    );
    if (mode === 'idle') return;

    if (calPanel) {
      for (const hd of lastHands) drawHand(ctx, hd.lm, v, { color: COLORS.ink, width: 1.8, alpha: 0.95 });
      calPanel.draw(ctx, v);
      return;
    }

    // ghost
    const pack = P();
    let arrowToDraw: import('../core/arrow').Arrow | null = null;
    const u = lastUpdate;
    if (engine.isAngleStep && engine.state !== 'done') {
      const a = u?.angle;
      const chk = pack.steps[Math.min(engine.step, pack.steps.length - 1)].angle!;
      if (lastBend && a) drawBend(ctx, v, { ...lastBend.norm, angle: a.value, target: a.target, tol: a.tol, within: a.within, hold: a.hold });
      else {
        ctx.save();
        ctx.font = `500 ${12 * v.dpr}px "IBM Plex Mono", monospace`;
        ctx.fillStyle = COLORS.attn;
        ctx.textAlign = 'center';
        ctx.fillText(`NO ROD FOUND · TARGET ${chk.target}° ±${chk.tol}`, v.w / 2, v.h - 26 * v.dpr);
        ctx.restore();
      }
    } else if (prefs.ghost && engine.state !== 'done') {
      let gi = u ? u.ghostFrame : pack.steps[0].start;
      const tipAge = activeTip ? performance.now() - activeTip.at : Infinity;
      const tipLive = !!activeTip && activeTip.step === engine.step && tipAge < TIP_SHOW_MS;
      const st = pack.steps[Math.min(engine.step, pack.steps.length - 1)];
      // after a named mistake, the ghost plays the step once from the start: "like this"
      const replay = tipLive && REPLAY_KINDS.has(activeTip!.tip.mistake ?? '') && st.end > st.start;
      if (replay) gi = Math.min(st.end - 1, st.start + Math.floor((tipAge / 1000) * pack.fps * 0.8));
      const ef = pack.frames[gi];
      if (ef && ef.hands.length) {
        const shared = sharedSides(ef.hands, lastHands);
        const key = shared.join();
        const ua = shared.length ? anchorOf(lastHands, aspect, 'facing', shared) : null;
        anchor = key === anchorKey ? smoothAnchor(anchor, ua, 0.3) : ua;
        anchorKey = key;
        const ghost = placeGhost({ expert: ef.hands, expertAspect: packAspect(pack), expertView: pack.source.view, learner: lastHands, learnerAspect: aspect, learnerAnchor: shared.length ? anchor : null });
        for (const gh of ghost) drawHand(ctx, gh.lm, v, { color: COLORS.expert, alpha: 0.6, width: 2.4, dash: [5, 4], fill: true, joints: true });
        if (ghost.length === 2 && !tipLive) dimension(ctx, v, ghost, COLORS.expert, -1);
        if (replay) {
          ctx.save();
          ctx.font = `600 ${12 * v.dpr}px "IBM Plex Mono", monospace`;
          ctx.fillStyle = COLORS.expert;
          ctx.textAlign = 'center';
          ctx.fillText(`GHOST SHOWS STEP ${engine.step + 1} · WATCH, THEN COPY`, v.w / 2, 30 * v.dpr);
          ctx.restore();
        }
        if (tipLive) {
          const arrow = tipArrow(activeTip!.tip, lastHands, ghost, (sd) => conv.word(sd));
          if (arrow) arrowToDraw = arrow;
        }
      }
    }
    // learner
    for (const hd of lastHands) {
      drawHand(ctx, hd.lm, v, { color: COLORS.ink, width: 1.8, alpha: 0.95 });
      drawHandBox(ctx, hd, v, COLORS.ink2, `YOUR ${conv.word(hd.side).toUpperCase()}`);
      // one thing at a time: the correction arrow replaces the angle labels while it is up
      if (prefs.labels && !engine.isAngleStep && !arrowToDraw) drawJointAngles(ctx, hd, aspect, v, COLORS.attn);
    }
    if (lastHands.length === 2 && !engine.isAngleStep && !arrowToDraw) dimension(ctx, v, lastHands, COLORS.attn, 1);
    if (arrowToDraw) drawCorrection(ctx, v, arrowToDraw, ((performance.now() - (activeTip?.at ?? 0)) / 900) % 1);
    // hands that dropped out: a fading outline where they were last seen (not scored while lost)
    if (lastTrack) {
      for (const side of ['Left', 'Right'] as const) {
        const st = lastTrack.status[side];
        const last = lastTrack.last[side];
        if ((st !== 'held' && st !== 'lost') || !last) continue;
        const gap = Math.max(0, engine.lastT - last.t);
        const alpha = st === 'held' ? 0.55 : Math.max(0.12, 0.5 * (1 - gap / tracking.opts.lostSec));
        drawHand(ctx, last.hand.lm, v, { color: COLORS.attn, width: 1.2, alpha, dash: [3, 4], joints: false });
        drawHandBox(ctx, last.hand, v, COLORS.attn, st === 'held' ? `${conv.word(side).toUpperCase()} · HELD` : `${conv.word(side).toUpperCase()} · LOST ${gap.toFixed(1)} S`);
      }
    }
    if (engine.state === 'waiting' && !engine.isAngleStep) {
      ctx.save();
      ctx.font = `500 ${12 * v.dpr}px "IBM Plex Mono", monospace`;
      ctx.fillStyle = COLORS.attn;
      ctx.textAlign = 'center';
      ctx.fillText(lastHands.length ? 'HOLD STILL…' : 'SHOW YOUR HANDS TO THE CAMERA', v.w / 2, v.h - 26 * v.dpr);
      ctx.restore();
    }
  }

  function dimension(ctx: CanvasRenderingContext2D, v: View, hands: HandObs[], color: string, side: 1 | -1): void {
    const [a, b] = hands;
    const pu = interWristPU(a, b, aspect);
    if (pu < 1.6) return; // hands overlapping: a dimension line would only add clutter
    const pa = px(v, a.lm[0], a.lm[1]);
    const pb = px(v, b.lm[0], b.lm[1]);
    const [l, r] = pa[0] < pb[0] ? [pa, pb] : [pb, pa];
    drawDimension(ctx, v, l, r, `${side < 0 ? 'EXP ' : ''}Δ ${pu.toFixed(1)} PU`, color, 30 * side);
  }

  // ---------------------------------------------------------------- the expert: DETAIL A and Watch
  let insetRaf = 0;
  let insetKey = '';
  let clipRunning = false;

  /**
   * The clip is shown the way the ghost is: mirrored with the view (a first-person video already
   * has the learner's own left and right), and mirror-imaged again for a left-handed learner.
   */
  function clipFlip(): boolean {
    const facing = base.source.view !== 'pov';
    return (facing === prefs.mirror) !== (engine.handed === 'left');
  }

  /** Keeps DETAIL A on the current step: the looping clip, or the target of an angle step. */
  function drawInset(): void {
    insetRaf = requestAnimationFrame(drawInset);
    const pack = P();
    const i = Math.min(engine.step, pack.steps.length - 1);
    const s = pack.steps[i];
    const angleStep = !!s?.angle;
    clip.el.hidden = angleStep;
    clipControls.hidden = angleStep;
    expertCanvas.hidden = !angleStep;
    if (!angleStep) {
      clip.setStep(i);
      clip.setFlip(clipFlip());
      if (!clipRunning && !watching) {
        clip.loop();
        clipRunning = true;
      }
      expertCap.lastElementChild!.textContent = `Expert, step ${i + 1}`;
      return;
    }
    if (clipRunning) {
      clip.stop();
      clipRunning = false;
    }
    const key = `${pack.id}:${i}:${prefs.mirror}:${expertCanvas.clientWidth}`;
    if (key === insetKey) return;
    insetKey = key;
    const v = fitCanvas(expertCanvas, packAspect(pack), prefs.mirror, sizes.get(expertCanvas));
    const ctx = expertCanvas.getContext('2d')!;
    ctx.drawImage(
      cachedLayer('inset', v.w, v.h, (c) => {
        c.fillStyle = COLORS.paper;
        c.fillRect(0, 0, v.w, v.h);
        drawGrid(c, v, 16);
      }),
      0,
      0,
    );
    drawBendTarget(ctx, v, s.angle!.target, s.angle!.tol, s.angle!.holdSec);
    expertCap.lastElementChild!.textContent = `Target, step ${i + 1}`;
  }

  /** Stops coaching time (Watch; the guided countdown): frames are ignored meanwhile. */
  function pauseCoaching(): void {
    if (!pausedAt) pausedAt = performance.now();
  }

  function resumeCoaching(): void {
    if (!pausedAt) return;
    const d = performance.now() - pausedAt;
    pausedAt = 0;
    clock0 += d; // the camera clock: the engine sees no gap
    demoStart += d; // the demo learner waited too
  }

  /** Plays the current step once, large on the stage, while coaching waits. */
  function watch(): void {
    if (watching) return stopWatch();
    if (calPanel) return;
    const pack = P();
    const i = Math.min(engine.step, pack.steps.length - 1);
    if (pack.steps[i]?.angle) {
      toast('This step is a target angle, not a recorded motion: see DETAIL A.');
      return;
    }
    watching = true;
    if (mode !== 'idle') pauseCoaching();
    stopSpeaking();
    clip.stop();
    clipRunning = false;
    stageClip.setStep(i);
    stageClip.setFlip(clipFlip());
    watchLayer.hidden = false;
    fitWatch();
    watchCap.replaceChildren(
      h('span', { class: 'label' }, `WATCH · STEP ${String(i + 1).padStart(2, '0')} / ${String(pack.steps.length).padStart(2, '0')}`),
      h('span', { class: 'co-watch-title' }, pack.steps[i].label),
      h('span', { class: 'label' }, `${prefs.clipSpeed === 0.5 ? '½×' : '1×'}${mode === 'idle' ? '' : ' · COACHING WAITS'} · CLICK OR W TO RETURN`),
    );
    stageClip.playOnce(() => stopWatch());
  }

  function stopWatch(resume = true): void {
    if (!watching) return;
    watching = false;
    stageClip.stop();
    watchLayer.hidden = true;
    if (resume) resumeCoaching();
    else pausedAt = 0;
  }

  /** Sizes the stage clip to fit the stage at the video's own aspect. */
  function fitWatch(): void {
    const a = packAspect(base);
    const w = Math.min(stage.clientWidth, stage.clientHeight * a);
    stageClip.el.style.width = `${Math.floor(w)}px`;
    stageClip.el.style.height = `${Math.floor(w / a)}px`;
  }
  watchBtn.addEventListener('click', () => watch());
  watchLayer.addEventListener('click', () => stopWatch());

  // ---------------------------------------------------------------- keyboard & lifecycle
  const onKey = (e: KeyboardEvent) => {
    const tag = (e.target as HTMLElement)?.tagName;
    if (tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA' || e.metaKey || e.ctrlKey) return;
    if (e.key === 'r' || e.key === 'R') void restart();
    else if (e.key === 'n' || e.key === 'N' || e.key === 'ArrowRight') skipBtn.click();
    else if (e.key === 'g' || e.key === 'G') toggles.ghost.querySelector('input')!.click();
    else if (e.key === 'v' || e.key === 'V') toggles.voice.querySelector('input')!.click();
    else if (e.key === 'w' || e.key === 'W') watch();
    else if (e.key === 'Escape' && watching) stopWatch();
    else if (e.key === 'Escape' && mode !== 'idle') stopBtn.click();
  };
  window.addEventListener('keydown', onKey);
  const onResize = () => {
    drawStage();
    if (watching) fitWatch();
  };
  window.addEventListener('resize', onResize);

  await fillPacks();
  await loadMedia();
  renderCalChip();
  void fillLearners();
  renderScores();
  renderSide(true);

  // deep links from onboarding / the demo: #/coach?demo=good  ·  #/coach?start=calibrate|camera|phone
  {
    const q = new URLSearchParams(location.hash.split('?')[1] ?? '');
    const demo = q.get('demo');
    const start = q.get('start');
    if (demo || start) history.replaceState(null, '', '#/coach');
    if (demo === 'tour') void startTour();
    else if (demo && (DEMO_KINDS as string[]).includes(demo)) {
      onDemoKind(demo);
      startDemo();
    } else if (start === 'calibrate') void startCalibration();
    else if (start === 'camera') void startCamera();
    else if (start === 'phone') void startPhone();
    else if (!demo && resumePhone?.active) void startPhone(resumePhone.room);
  }
  drawStage();
  drawInset();

  return () => {
    disposed = true;
    // leaving mid-demo: the knot is the active skill again, not whatever chapter the demo was on
    if (tour) {
      stopTour();
      if (base.id !== demoPack().id) chooseActive(demoPack().id);
    }
    void endRep();
    stopAll();
    cancelAnimationFrame(insetRaf);
    clip.destroy();
    stageClip.destroy();
    if (mediaUrl) URL.revokeObjectURL(mediaUrl);
    tracker?.close();
    tracker = null;
    source?.close();
    source = null;
    cancelAnimationFrame(paintRaf);
    sizes.disconnect();
    window.removeEventListener('keydown', onKey);
    window.removeEventListener('resize', onResize);
    window.removeEventListener('mimic:active-pack', onActive);
    window.removeEventListener('mimic:learner', onLearner);
    delete (window as unknown as { __mimicPerf?: unknown }).__mimicPerf;
  };
}

function check(label: string, initial: boolean, onChange: (v: boolean) => void, key?: string): HTMLLabelElement {
  const input = h('input', { type: 'checkbox' });
  input.checked = initial;
  input.addEventListener('change', () => onChange(input.checked));
  return h('label', { class: 'check' }, input, h('span', {}, label), key ? h('span', { class: 'kbd' }, key) : null);
}
