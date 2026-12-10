/** Phone link: what the laptop tells the phone when a link ends, and the tab's remembered code. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { newRoomId, PhoneReceiver, recallRoom, rememberRoom } from '../src/net/phoneLink';
import { SignalStore } from '../src/net/signalStore';

class MemoryStorage {
  private m = new Map<string, string>();
  getItem(k: string): string | null {
    return this.m.get(k) ?? null;
  }
  setItem(k: string, v: string): void {
    this.m.set(k, String(v));
  }
  removeItem(k: string): void {
    this.m.delete(k);
  }
}

/** A receiver wired to fake transport objects, as if a phone had connected. */
function linked(open = true) {
  const rx = new PhoneReceiver('room0001');
  const sent: string[] = [];
  const channel = { readyState: open ? 'open' : 'closed', send: (s: string) => sent.push(s), close: vi.fn(), onclose: (() => undefined) as (() => void) | null };
  const pc = { close: vi.fn(), ontrack: () => undefined, ondatachannel: () => undefined, onconnectionstatechange: () => undefined };
  (rx as unknown as { channel: unknown }).channel = channel;
  rx.pc = pc as unknown as RTCPeerConnection;
  return { rx, sent, channel, pc };
}

describe('P2: ending a link tells the phone what to do', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('Stop sends "stopped" (the phone turns its camera off)', () => {
    const { rx, sent } = linked();
    rx.close();
    expect(sent.map((s) => JSON.parse(s))).toEqual([{ state: 'stopped' }]);
  });

  it('a lost video sends "reconnect" (the phone offers again on the same code)', () => {
    const { rx, sent } = linked();
    rx.close('reconnect');
    expect(sent.map((s) => JSON.parse(s))).toEqual([{ state: 'reconnect' }]);
  });

  it('detaches events at once but closes the connection only after the message is out', () => {
    const { rx, pc, channel } = linked();
    rx.close('reconnect');
    expect(rx.pc).toBeNull();
    expect(pc.onconnectionstatechange).toBeNull();
    expect(channel.onclose).toBeNull();
    expect(pc.close).not.toHaveBeenCalled();
    vi.advanceTimersByTime(200);
    expect(pc.close).toHaveBeenCalledOnce();
    expect(channel.close).toHaveBeenCalledOnce();
  });

  it('a dead channel is closed without waiting and without sending', () => {
    const { rx, pc, sent } = linked(false);
    rx.close();
    vi.advanceTimersByTime(0);
    expect(sent).toEqual([]);
    expect(pc.close).toHaveBeenCalledOnce();
  });

  it('closing twice is harmless', () => {
    const { rx, pc } = linked();
    rx.close();
    rx.close();
    vi.advanceTimersByTime(200);
    expect(pc.close).toHaveBeenCalledOnce();
  });
});

describe('P2: the laptop tab keeps its pairing code', () => {
  beforeEach(() => vi.stubGlobal('sessionStorage', new MemoryStorage()));
  afterEach(() => vi.unstubAllGlobals());

  it('remembers the code and whether a phone session was running', () => {
    expect(recallRoom()).toBeNull();
    rememberRoom('abcd2345', true);
    expect(recallRoom()).toEqual({ room: 'abcd2345', active: true });
    rememberRoom('abcd2345', false);
    expect(recallRoom()).toEqual({ room: 'abcd2345', active: false });
  });

  it('ignores anything that is not a valid code', () => {
    for (const bad of ['{', 'null', '42', '{"room":"../etc","active":true}', '{"room":"AB","active":true}', '{"active":true}']) {
      sessionStorage.setItem('mimic.phoneRoom', bad);
      expect(recallRoom()).toBeNull();
    }
    sessionStorage.setItem('mimic.phoneRoom', '{"room":"abcd2345","active":"yes"}');
    expect(recallRoom()).toEqual({ room: 'abcd2345', active: false });
  });

  it('works (forgets) when storage is unavailable', () => {
    vi.stubGlobal('sessionStorage', undefined);
    expect(() => rememberRoom('abcd2345', true)).not.toThrow();
    expect(recallRoom()).toBeNull();
  });

  it('new codes are valid room ids for the signalling store', () => {
    for (let i = 0; i < 200; i++) expect(SignalStore.validRoom(newRoomId())).toBe(true);
  });
});
