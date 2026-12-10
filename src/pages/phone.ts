/**
 * Phone camera page (opened from the QR code on the laptop's coach sheet).
 * Streams this phone's camera to the laptop over WebRTC on the local network and shows the
 * coach's current step and live score sent back over a data channel.
 *
 * The link heals itself. From Start until the laptop's Stop the phone keeps it alive: when the
 * link drops (Wi-Fi blip, the laptop page reloaded, the laptop lost the video and asked for a
 * reconnect) or the page is shown again after the screen was locked, the phone offers again on
 * the same code, re-opening the camera if the system closed it.
 */
import { PhoneSender, type PhoneStatus } from '../net/phoneLink';
import { h } from '../ui/dom';

type Facing = 'user' | 'environment';
type WakeLock = { released?: boolean; release: () => Promise<void> };

/** link attempts in a row that never connect (ICE failed) before the phone stops retrying */
const MAX_FAILS = 3;
const STREAMING_MSG = 'Keep this page open. The laptop shows your hands with the coach’s ghost; your step and score appear here too.';

export function mount(root: HTMLElement): () => void {
  const room = new URLSearchParams(location.hash.split('?')[1] ?? '').get('room') ?? '';
  let facing: Facing = 'environment';
  let stream: MediaStream | null = null;
  let sender: PhoneSender | null = null;
  let wake: WakeLock | null = null;
  /** true from Start until the session ends (laptop's Stop, or giving up): keep the link alive */
  let wanted = false;
  let healing = false;
  let fails = 0;
  let disposed = false;

  const video = h('video', { class: 'ph-video', muted: true, playsinline: true, autoplay: true });
  video.muted = true;
  const state = h('div', { class: 'ph-state', role: 'status' }, 'Ready');
  const stepEl = h('div', { class: 'ph-step' }, '');
  const liveEl = h('div', { class: 'ph-live num' }, '');
  const overlay = h('div', { class: 'ph-overlay idle' }, stepEl, liveEl);
  const placeholder = h('div', { class: 'ph-placeholder label' }, 'CAMERA OFF');
  const startBtn = h('button', { class: 'btn primary ph-big' }, 'Start camera');
  const flipBtn = h('button', { class: 'btn', disabled: true }, 'Switch camera');
  const msg = h('p', { class: 'ph-msg' }, 'Prop the phone up facing your hands, about an arm’s length away, then start the camera.');

  const stageEl = h('div', { class: 'ph-stage' }, video, placeholder, overlay);
  // show the whole frame the laptop receives, portrait or landscape (the phone may be turned)
  video.addEventListener('resize', () => {
    const { videoWidth: w, videoHeight: hgt } = video;
    if (!w || !hgt) return;
    stageEl.style.aspectRatio = `${w} / ${hgt}`;
    stageEl.style.width = `min(100%, calc(62vh * ${(w / hgt).toFixed(4)}))`;
  });

  root.append(
    h(
      'div',
      { class: 'ph' },
      h('header', { class: 'ph-head' }, h('span', { class: 'ph-brand' }, 'MIMIC'), h('span', { class: 'label' }, 'PHONE CAMERA'), h('span', { class: 'mono dim' }, room ? `ROOM ${room.slice(0, 4).toUpperCase()}…` : '')),
      stageEl,
      state,
      h('div', { class: 'row ph-row' }, startBtn, flipBtn),
      msg,
    ),
  );

  if (!room) {
    startBtn.disabled = true;
    msg.textContent = 'Open this page by scanning the QR code on the laptop’s coach sheet (Use phone camera).';
  } else if (!window.isSecureContext || !navigator.mediaDevices?.getUserMedia) {
    startBtn.disabled = true;
    msg.textContent = 'This page needs HTTPS to use the camera. On the laptop run “npm run phone” and scan the QR code it shows.';
  }

  function setState(s: string): void {
    const pretty: Record<string, string> = {
      gathering: 'Preparing…',
      'waiting for laptop': 'Waiting for the laptop…',
      connecting: 'Connecting…',
      connected: '● Streaming to the laptop',
      disconnected: 'Connection unstable…',
      reconnecting: 'Reconnecting…',
      failed: 'Could not connect',
      ended: 'Session ended',
    };
    state.textContent = pretty[s] ?? s;
    state.classList.toggle('on', s === 'connected');
  }

  function cameraOff(): void {
    stream?.getTracks().forEach((t) => {
      t.onended = null;
      t.stop();
    });
    stream = null;
    video.srcObject = null;
    placeholder.hidden = false;
    flipBtn.disabled = true;
  }

  /** Ends the session on this side: link closed, camera off (privacy, battery), wake lock released. */
  function endSession(message: string, button: string | null): void {
    wanted = false;
    sender?.close();
    sender = null;
    cameraOff();
    void wake?.release().catch(() => undefined);
    wake = null;
    overlay.classList.add('idle');
    stepEl.textContent = '';
    liveEl.textContent = '';
    startBtn.hidden = !button;
    startBtn.disabled = false;
    if (button) startBtn.textContent = button;
    msg.textContent = message;
  }

  function getCam(f: Facing): Promise<MediaStream> {
    return navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: f }, width: { ideal: 1280 }, height: { ideal: 720 }, frameRate: { ideal: 30 } }, audio: false });
  }

  function show(next: MediaStream): void {
    stream = next;
    for (const t of next.getVideoTracks()) t.onended = () => onTrackEnded();
    video.srcObject = next;
    placeholder.hidden = true;
    video.classList.toggle('mirrored', facing === 'user');
    void video.play().catch(() => undefined);
    flipBtn.disabled = false;
  }

  /** The camera stream, opened again if the system stopped it (screen lock, another app). */
  async function camera(): Promise<MediaStream> {
    if (stream?.getVideoTracks().some((t) => t.readyState === 'live')) return stream;
    cameraOff();
    const next = await getCam(facing);
    if (disposed || !wanted) {
      next.getTracks().forEach((t) => t.stop());
      throw new Error('cancelled');
    }
    show(next);
    return next;
  }

  async function keepAwake(): Promise<void> {
    if (wake && !wake.released) return;
    try {
      const wl = (navigator as Navigator & { wakeLock?: { request: (t: 'screen') => Promise<WakeLock> } }).wakeLock;
      wake = (await wl?.request('screen')) ?? null;
    } catch {
      /* not supported, or refused (page hidden) */
    }
  }

  /** (Re)opens the link on this room; resolves once the laptop has answered. */
  async function link(): Promise<void> {
    sender?.close();
    const s = new PhoneSender(room);
    sender = s;
    const cam = await camera();
    if (sender !== s) throw new Error('cancelled');
    await s.connect(
      cam,
      facing,
      (st) => sender === s && onState(st),
      (m) => sender === s && onStatus(m),
    );
  }

  function onError(e: unknown): void {
    const err = e as DOMException;
    if (err.message === 'cancelled' || disposed) return;
    if (err.name === 'NotAllowedError') {
      setState('Camera permission was denied.');
      endSession('Allow the camera for this page (in the address bar or the browser’s site settings), then tap Start camera.', 'Start camera');
    } else if (err.name === 'NotReadableError' || err.name === 'AbortError') {
      setState('The camera is busy.');
      endSession('Another app may be using the camera. Close it, then tap Reconnect.', 'Reconnect');
    } else {
      setState(err.message);
      endSession('Could not reach the laptop. Is its coach sheet showing the QR code? Then tap Reconnect (the laptop waits on the same code).', 'Reconnect');
    }
  }

  async function start(): Promise<void> {
    wanted = true;
    fails = 0;
    startBtn.hidden = true;
    msg.textContent = 'Starting the camera…';
    void keepAwake();
    try {
      await link();
      msg.textContent = STREAMING_MSG;
    } catch (e) {
      onError(e);
    }
  }

  /** Offers again on the same code after the link dropped; the camera stays on where it can. */
  async function heal(): Promise<void> {
    if (!wanted || healing || disposed) return;
    healing = true;
    setState('reconnecting');
    msg.textContent = 'The link dropped. Reconnecting on the same code…';
    try {
      await new Promise((r) => setTimeout(r, 300));
      if (!wanted) return;
      await link();
      msg.textContent = STREAMING_MSG;
    } catch (e) {
      if (wanted) onError(e);
    } finally {
      healing = false;
    }
  }

  function onState(s: string): void {
    setState(s);
    if (s === 'connected') {
      fails = 0;
      msg.textContent = STREAMING_MSG;
    } else if (s === 'failed') {
      // ICE gave up: usually two different networks, or a guest Wi-Fi that isolates devices
      if (++fails >= MAX_FAILS) endSession('Could not connect. Check that both devices are on the same Wi-Fi: guest and office networks often stop devices from reaching each other.', 'Reconnect');
      else void heal();
    } else if (s === 'closed') void heal(); // the laptop went away without ending the session (reload, lost video)
  }

  function onStatus(s: PhoneStatus): void {
    if (s.state === 'stopped') {
      setState('ended');
      endSession('The laptop ended the session and the camera is off. When the laptop shows its code again, tap Start again.', 'Start again');
      return;
    }
    if (s.state === 'reconnect') return void heal();
    overlay.classList.remove('idle');
    stepEl.textContent = s.step ?? '';
    liveEl.textContent = s.live !== undefined && Number.isFinite(s.live) ? `${Math.round(s.live)}%` : '';
    liveEl.style.color = s.live === undefined ? '' : s.live >= 75 ? 'var(--good)' : s.live >= 50 ? 'var(--attn)' : 'var(--bad)';
  }

  /** The camera stopped while the link stayed up: open it again and swap it in (no renegotiation). */
  async function reopenCamera(): Promise<void> {
    try {
      const cam = await camera();
      await sender?.replaceTrack(cam.getVideoTracks()[0]);
    } catch (e) {
      onError(e);
    }
  }

  function onTrackEnded(): void {
    // a hidden page cannot open the camera; it is reopened when the page is shown again
    if (wanted && !disposed && document.visibilityState === 'visible') void reopenCamera();
  }

  // back from a locked screen or another app: the browser dropped the wake lock, and the system
  // may have closed the camera or the laptop may have lost the link meanwhile
  const onVisible = () => {
    if (document.visibilityState !== 'visible' || !wanted || disposed) return;
    void keepAwake();
    const camLive = !!stream?.getVideoTracks().some((t) => t.readyState === 'live');
    const linked = sender?.pc?.connectionState === 'connected';
    if (!linked) void heal();
    else if (!camLive) void reopenCamera();
  };
  document.addEventListener('visibilitychange', onVisible);
  window.addEventListener('pageshow', onVisible);

  startBtn.addEventListener('click', () => void start());

  flipBtn.addEventListener('click', async () => {
    const was = facing;
    facing = facing === 'user' ? 'environment' : 'user';
    flipBtn.disabled = true;
    // many phones cannot open both cameras at once: release this one first
    cameraOff();
    try {
      const next = await getCam(facing);
      show(next);
      await sender?.replaceTrack(next.getVideoTracks()[0]);
    } catch (e) {
      facing = was;
      setState(`Could not switch: ${(e as Error).message}`);
      if (wanted) void reopenCamera();
    }
  });

  // closing the tab: hang up properly so the laptop notices at once (a page restored from the
  // back/forward cache reconnects through pageshow)
  const onHide = () => sender?.close();
  window.addEventListener('pagehide', onHide);

  return () => {
    disposed = true;
    wanted = false;
    document.removeEventListener('visibilitychange', onVisible);
    window.removeEventListener('pageshow', onVisible);
    window.removeEventListener('pagehide', onHide);
    sender?.close();
    sender = null;
    cameraOff();
    void wake?.release().catch(() => undefined);
  };
}
