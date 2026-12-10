/**
 * Phone ⇄ laptop video link over WebRTC.
 *
 * Signalling goes through the local dev/preview server (`/api/signal`, see server/signalPlugin.ts):
 * the phone posts an offer with its camera track, the laptop answers. ICE candidates are
 * gathered before posting (no trickle) and no STUN/TURN servers are configured: on the same
 * Wi-Fi the host candidates connect directly, and nothing is sent to a third party.
 * A data channel carries small status messages back to the phone (current step, live score).
 */
import type { SignalMessage, Slot } from './signalStore';

const RTC: RTCConfiguration = { iceServers: [] };

export function newRoomId(): string {
  const a = new Uint8Array(8);
  crypto.getRandomValues(a);
  return Array.from(a, (b) => (b % 36).toString(36)).join('');
}

const ROOM_KEY = 'mimic.phoneRoom';
const ROOM_RE = /^[a-z0-9]{6,32}$/;

/**
 * The laptop tab's pairing code, kept for the life of the tab (sessionStorage): after a reload
 * the coach waits on the same code, so the phone reconnects without a new scan. `active` marks
 * a phone session that was running (the coach resumes waiting for it on load).
 */
export function rememberRoom(room: string, active: boolean): void {
  try {
    sessionStorage.setItem(ROOM_KEY, JSON.stringify({ room, active }));
  } catch {
    /* storage unavailable: a reload then shows a new code */
  }
}

export function recallRoom(): { room: string; active: boolean } | null {
  try {
    const r = JSON.parse(sessionStorage.getItem(ROOM_KEY) ?? 'null') as { room?: unknown; active?: unknown } | null;
    return r && typeof r.room === 'string' && ROOM_RE.test(r.room) ? { room: r.room, active: r.active === true } : null;
  } catch {
    return null;
  }
}

/** Resolves when ICE gathering completes (or after `ms`, with whatever was gathered). */
export function waitIce(pc: RTCPeerConnection, ms = 2500): Promise<void> {
  if (pc.iceGatheringState === 'complete') return Promise.resolve();
  return new Promise((res) => {
    const done = () => {
      clearTimeout(to);
      pc.removeEventListener('icegatheringstatechange', check);
      res();
    };
    const check = () => pc.iceGatheringState === 'complete' && done();
    const to = setTimeout(done, ms);
    pc.addEventListener('icegatheringstatechange', check);
  });
}

export async function postSignal(room: string, slot: Slot, msg: SignalMessage): Promise<void> {
  const r = await fetch(`/api/signal/${room}/${slot}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(msg) });
  if (!r.ok) throw new Error(`signalling failed (${r.status})`);
}

/** Polls a slot until a message arrives, the timeout passes, or `signal` aborts. */
export async function pollSignal(room: string, slot: Slot, opts: { timeoutMs?: number; signal?: AbortSignal; everyMs?: number } = {}): Promise<SignalMessage | null> {
  const end = Date.now() + (opts.timeoutMs ?? 120_000);
  while (Date.now() < end && !opts.signal?.aborted) {
    try {
      const r = await fetch(`/api/signal/${room}/${slot}`, { cache: 'no-store', signal: opts.signal });
      if (r.status === 200) return (await r.json()) as SignalMessage;
      if (r.status !== 204) throw new Error(`signalling failed (${r.status})`);
    } catch (e) {
      if ((e as Error).name === 'AbortError') return null;
      if (/signalling failed/.test((e as Error).message)) throw e;
    }
    await new Promise((res) => setTimeout(res, opts.everyMs ?? 500));
  }
  return null;
}

export interface LanInfo {
  ips: string[];
  port?: number;
  https: boolean;
}

export async function lanInfo(): Promise<LanInfo | null> {
  try {
    const r = await fetch('/api/lan', { cache: 'no-store' });
    return r.ok ? ((await r.json()) as LanInfo) : null;
  } catch {
    return null;
  }
}

/** The URL a phone should open to join `room`. */
export function phoneUrl(room: string, lan: LanInfo | null, ip?: string): string {
  const host = ip ?? lan?.ips[0] ?? location.hostname;
  const port = location.port ? `:${location.port}` : '';
  return `${location.protocol}//${host}${port}/#/phone?room=${room}`;
}

/**
 * Laptop → phone messages on the data channel. `state` is the coach engine's state, or a link
 * command: `stopped` (the session is over: camera off) or `reconnect` (the laptop lost the video
 * and is waiting on the same code: offer again).
 */
export interface PhoneStatus {
  step?: string;
  live?: number;
  state?: string;
}

/** Why the laptop ends a link: the phone turns its camera off, or offers again on the same code. */
export type CloseReason = 'stopped' | 'reconnect';

// ---------------------------------------------------------------- laptop side

export class PhoneReceiver {
  readonly room: string;
  pc: RTCPeerConnection | null = null;
  private abort = new AbortController();
  private channel: RTCDataChannel | null = null;
  facing: 'user' | 'environment' | undefined;

  constructor(room = newRoomId()) {
    this.room = room;
  }

  /** Waits for the phone's offer, answers it, resolves with the phone's camera stream. */
  async connect(onState?: (s: string) => void): Promise<MediaStream> {
    onState?.('waiting');
    const offer = await pollSignal(this.room, 'offer', { timeoutMs: 10 * 60_000, signal: this.abort.signal });
    if (!offer) throw new Error(this.abort.signal.aborted ? 'cancelled' : 'The phone did not connect in time.');
    this.facing = offer.facing;
    onState?.('connecting');
    const pc = new RTCPeerConnection(RTC);
    this.pc = pc;
    const stream = new Promise<MediaStream>((res, rej) => {
      pc.ontrack = (e) => res(e.streams[0] ?? new MediaStream([e.track]));
      setTimeout(() => rej(new Error('No video arrived from the phone.')), 20_000);
    });
    pc.ondatachannel = (e) => {
      this.channel = e.channel;
      // the phone closing its page shows up here first (ICE takes several seconds to notice)
      e.channel.onclose = () => {
        if (this.pc === pc) onState?.('closed');
      };
    };
    pc.onconnectionstatechange = () => onState?.(pc.connectionState);
    await pc.setRemoteDescription({ type: 'offer', sdp: offer.sdp });
    await pc.setLocalDescription(await pc.createAnswer());
    await waitIce(pc);
    await postSignal(this.room, 'answer', { type: 'answer', sdp: pc.localDescription!.sdp });
    return stream;
  }

  /** Sends a small status update to the phone's screen (ignored if the channel is not open). */
  status(s: PhoneStatus): void {
    if (this.channel?.readyState === 'open') this.channel.send(JSON.stringify(s));
  }

  /**
   * Ends the link and tells the phone why (if it can still hear us). The peer connection is
   * closed a moment later so the message is not cut off; its events are detached at once.
   */
  close(why: CloseReason = 'stopped'): void {
    this.abort.abort();
    this.status({ state: why });
    const pc = this.pc;
    const ch = this.channel;
    this.pc = null;
    this.channel = null;
    if (!pc) return;
    pc.ontrack = pc.ondatachannel = pc.onconnectionstatechange = null;
    if (ch) ch.onclose = null;
    setTimeout(() => {
      ch?.close();
      pc.close();
    }, ch?.readyState === 'open' ? 150 : 0);
  }
}

// ---------------------------------------------------------------- phone side

/** The video sender, found by its transceiver so it is found even while its track is ended or null. */
function videoSender(pc: RTCPeerConnection): RTCRtpSender | undefined {
  return pc.getSenders().find((s) => s.track?.kind === 'video') ?? pc.getTransceivers().find((t) => t.receiver.track?.kind === 'video')?.sender;
}

export class PhoneSender {
  pc: RTCPeerConnection | null = null;
  private abort = new AbortController();

  constructor(readonly room: string) {}

  /**
   * Offers `stream` to the laptop and waits (up to `answerTimeoutMs`) for its answer. Rejects with
   * `cancelled` if `close()` is called meanwhile, so a newer attempt can take over quietly.
   */
  async connect(stream: MediaStream, facing: 'user' | 'environment', onState: (s: string) => void, onStatus: (s: PhoneStatus) => void, answerTimeoutMs = 120_000): Promise<void> {
    const pc = new RTCPeerConnection(RTC);
    this.pc = pc;
    for (const t of stream.getVideoTracks()) {
      t.contentHint = 'detail';
      pc.addTrack(t, stream);
    }
    const ch = pc.createDataChannel('status');
    ch.onclose = () => {
      if (this.pc) onState('closed');
    };
    ch.onmessage = (e) => {
      try {
        onStatus(JSON.parse(String(e.data)) as PhoneStatus);
      } catch {
        /* ignore */
      }
    };
    pc.onconnectionstatechange = () => onState(pc.connectionState);
    const live = () => !this.abort.signal.aborted && this.pc === pc;
    try {
      await pc.setLocalDescription(await pc.createOffer());
      onState('gathering');
      await waitIce(pc);
      if (!live()) throw new Error('cancelled');
      await postSignal(this.room, 'offer', { type: 'offer', sdp: pc.localDescription!.sdp, facing });
      onState('waiting for laptop');
      const answer = await pollSignal(this.room, 'answer', { timeoutMs: answerTimeoutMs, signal: this.abort.signal });
      if (!live()) throw new Error('cancelled');
      if (!answer) throw new Error('The laptop did not answer. Is the coach page open with the QR code showing?');
      await pc.setRemoteDescription({ type: 'answer', sdp: answer.sdp });
    } catch (e) {
      // a newer attempt (or the page going away) closed this one: not an error worth showing
      if (!live()) throw new Error('cancelled');
      throw e;
    }
    try {
      const sender = videoSender(pc);
      const params = sender?.getParameters();
      if (sender && params) {
        params.encodings = params.encodings?.length ? params.encodings : [{}];
        params.encodings[0].maxBitrate = 2_500_000;
        // hand landmarks need detail more than frame rate
        (params as RTCRtpSendParameters & { degradationPreference?: string }).degradationPreference = 'maintain-resolution';
        await sender.setParameters(params);
      }
    } catch {
      /* not supported everywhere */
    }
  }

  /** Swaps the camera (front/back, or a re-opened one) without renegotiating. */
  async replaceTrack(track: MediaStreamTrack): Promise<void> {
    if (this.pc) await videoSender(this.pc)?.replaceTrack(track);
  }

  close(): void {
    this.abort.abort();
    const pc = this.pc;
    this.pc = null;
    if (pc) {
      pc.onconnectionstatechange = null;
      pc.close();
    }
  }
}
