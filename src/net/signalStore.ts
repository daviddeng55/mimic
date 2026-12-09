/**
 * In-memory WebRTC signalling mailbox used by the local dev/preview server.
 *
 * A room has two slots: the phone posts its `offer`, the laptop posts its `answer`. Each slot is
 * a single JSON message (complete SDP with ICE candidates gathered, so no trickle). Rooms expire
 * after `ttlMs`. Nothing is persisted and nothing leaves the machine.
 */
export type Slot = 'offer' | 'answer';

export interface SignalMessage {
  type: 'offer' | 'answer';
  sdp: string;
  /** phone camera facing, for the laptop's display */
  facing?: 'user' | 'environment';
}

export class SignalError extends Error {
  constructor(
    readonly status: number,
    msg: string,
  ) {
    super(msg);
  }
}

const ROOM_RE = /^[a-z0-9]{6,32}$/;
export const MAX_BODY = 64 * 1024;

export class SignalStore {
  private rooms = new Map<string, { created: number; offer?: SignalMessage; answer?: SignalMessage }>();

  constructor(
    private readonly ttlMs = 10 * 60 * 1000,
    private readonly maxRooms = 64,
  ) {}

  static validRoom(id: string): boolean {
    return ROOM_RE.test(id);
  }

  private sweep(now: number): void {
    for (const [id, r] of this.rooms) if (now - r.created > this.ttlMs) this.rooms.delete(id);
  }

  put(room: string, slot: Slot, raw: string, now = Date.now()): void {
    if (!SignalStore.validRoom(room)) throw new SignalError(400, 'bad room id');
    if (slot !== 'offer' && slot !== 'answer') throw new SignalError(404, 'bad slot');
    if (raw.length > MAX_BODY) throw new SignalError(413, 'message too large');
    let msg: SignalMessage;
    try {
      msg = JSON.parse(raw) as SignalMessage;
    } catch {
      throw new SignalError(400, 'not JSON');
    }
    if (!msg || msg.type !== slot || typeof msg.sdp !== 'string' || !msg.sdp.startsWith('v=0')) throw new SignalError(400, 'not an SDP ' + slot);
    this.sweep(now);
    let r = this.rooms.get(room);
    if (!r) {
      if (this.rooms.size >= this.maxRooms) throw new SignalError(429, 'too many rooms');
      r = { created: now };
      this.rooms.set(room, r);
    }
    // a new offer restarts the pairing (phone reloaded); an answer consumes the offer, so a
    // laptop that starts listening again on the same code waits for a fresh one
    if (slot === 'offer') {
      r.answer = undefined;
      r.created = now;
    } else r.offer = undefined;
    r[slot] = { type: msg.type, sdp: msg.sdp, facing: msg.facing === 'environment' ? 'environment' : msg.facing === 'user' ? 'user' : undefined };
  }

  get(room: string, slot: Slot, now = Date.now()): SignalMessage | null {
    if (!SignalStore.validRoom(room)) throw new SignalError(400, 'bad room id');
    if (slot !== 'offer' && slot !== 'answer') throw new SignalError(404, 'bad slot');
    this.sweep(now);
    return this.rooms.get(room)?.[slot] ?? null;
  }

  delete(room: string): void {
    this.rooms.delete(room);
  }

  get size(): number {
    return this.rooms.size;
  }
}
