/**
 * Phone camera page (opened from the QR code on the laptop's coach sheet).
 * Streams this phone's camera to the laptop over WebRTC on the local network and shows the
 * coach's current step and live score sent back over a data channel.
 */
import { PhoneSender, type PhoneStatus } from '../net/phoneLink';
import { h } from '../ui/dom';

type Facing = 'user' | 'environment';

export function mount(root: HTMLElement): () => void {
  const room = new URLSearchParams(location.hash.split('?')[1] ?? '').get('room') ?? '';
  let facing: Facing = 'environment';
  let stream: MediaStream | null = null;
  let sender: PhoneSender | null = null;
  let wake: { release: () => Promise<void> } | null = null;

  const video = h('video', { class: 'ph-video', muted: true, playsinline: true, autoplay: true });
  video.muted = true;
  const state = h('div', { class: 'ph-state' }, 'Ready');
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
      disconnected: 'Connection lost. Retrying…',
      failed: 'Could not connect. Are both devices on the same Wi-Fi?',
      closed: 'The laptop stopped the session',
    };
    state.textContent = pretty[s] ?? s;
    state.classList.toggle('on', s === 'connected');
  }

  /** Ends the session on this side: camera off (privacy, battery), wake lock released. */
  function endSession(message: string, canRetry: boolean): void {
    sender?.close();
    sender = null;
    stream?.getTracks().forEach((t) => t.stop());
    stream = null;
    video.srcObject = null;
    placeholder.hidden = false;
    void wake?.release().catch(() => undefined);
    wake = null;
    flipBtn.disabled = true;
    overlay.classList.add('idle');
    stepEl.textContent = '';
    liveEl.textContent = '';
    startBtn.hidden = !canRetry;
    startBtn.disabled = false;
    startBtn.textContent = 'Reconnect';
    msg.textContent = message;
  }

  function onState(s: string): void {
    setState(s);
    if (s === 'failed') endSession('The connection dropped. Check that both devices are on the same Wi-Fi, then tap Reconnect (the laptop keeps waiting on the same code).', true);
  }

  function onStatus(s: PhoneStatus): void {
    if (s.state === 'stopped') {
      setState('closed');
      endSession('The laptop ended the session and the camera is off. To start again, tap “Use phone camera” on the laptop and scan the new code.', false);
      return;
    }
    overlay.classList.remove('idle');
    stepEl.textContent = s.step ?? '';
    liveEl.textContent = s.live !== undefined && Number.isFinite(s.live) ? `${Math.round(s.live)}%` : '';
    liveEl.style.color = s.live === undefined ? '' : s.live >= 75 ? 'var(--good)' : s.live >= 50 ? 'var(--attn)' : 'var(--bad)';
  }

  async function getCam(f: Facing): Promise<MediaStream> {
    return navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: f }, width: { ideal: 1280 }, height: { ideal: 720 }, frameRate: { ideal: 30 } }, audio: false });
  }

  async function keepAwake(): Promise<void> {
    try {
      const wl = (navigator as Navigator & { wakeLock?: { request: (t: 'screen') => Promise<{ release: () => Promise<void> }> } }).wakeLock;
      wake = (await wl?.request('screen')) ?? null;
    } catch {
      /* not supported or refused */
    }
  }

  startBtn.addEventListener('click', async () => {
    startBtn.disabled = true;
    try {
      stream = await getCam(facing);
      video.srcObject = stream;
      placeholder.hidden = true;
      video.classList.toggle('mirrored', facing === 'user');
      await video.play().catch(() => undefined);
      flipBtn.disabled = false;
      void keepAwake();
      sender = new PhoneSender(room);
      await sender.connect(stream, facing, onState, onStatus);
      startBtn.hidden = true;
      msg.textContent = 'Keep this page open. The laptop shows your hands with the coach’s ghost; your step and score appear here too.';
    } catch (e) {
      const err = e as DOMException;
      setState(err.name === 'NotAllowedError' ? 'Camera permission was denied.' : err.message);
      if (err.name !== 'NotAllowedError') endSession('Could not reach the laptop. Is its coach sheet showing the QR code? Then tap Reconnect.', true);
      startBtn.disabled = false;
    }
  });

  flipBtn.addEventListener('click', async () => {
    facing = facing === 'user' ? 'environment' : 'user';
    try {
      const next = await getCam(facing);
      const track = next.getVideoTracks()[0];
      await sender?.replaceTrack(track);
      stream?.getTracks().forEach((t) => t.stop());
      stream = next;
      video.srcObject = next;
      video.classList.toggle('mirrored', facing === 'user');
    } catch (e) {
      setState(`Could not switch: ${(e as Error).message}`);
    }
  });

  // closing the tab: hang up properly so the laptop notices at once
  const onHide = () => sender?.close();
  window.addEventListener('pagehide', onHide);

  return () => {
    window.removeEventListener('pagehide', onHide);
    sender?.close();
    stream?.getTracks().forEach((t) => t.stop());
    void wake?.release().catch(() => undefined);
  };
}
