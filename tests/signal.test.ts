/** v2 phone camera: the local signalling mailbox (P1). */
import { describe, expect, it } from 'vitest';
import { SignalError, SignalStore } from '../src/net/signalStore';

const offer = JSON.stringify({ type: 'offer', sdp: 'v=0\r\no=- 1 2 IN IP4 127.0.0.1\r\n', facing: 'environment' });
const answer = JSON.stringify({ type: 'answer', sdp: 'v=0\r\no=- 3 4 IN IP4 127.0.0.1\r\n' });

function code(f: () => unknown): number {
  try {
    f();
  } catch (e) {
    return (e as SignalError).status;
  }
  return 0;
}

describe('P1: signalling store', () => {
  it('pairs one offer with one answer', () => {
    const s = new SignalStore();
    expect(s.get('room0001', 'offer')).toBeNull();
    s.put('room0001', 'offer', offer);
    expect(s.get('room0001', 'offer')).toMatchObject({ type: 'offer', facing: 'environment' });
    expect(s.get('room0001', 'answer')).toBeNull();
    s.put('room0001', 'answer', answer);
    expect(s.get('room0001', 'answer')?.type).toBe('answer');
    // the answered offer is consumed: a laptop listening again waits for a new one
    expect(s.get('room0001', 'offer')).toBeNull();
  });

  it('a new offer (phone reloaded) clears the stale answer', () => {
    const s = new SignalStore();
    s.put('room0001', 'offer', offer);
    s.put('room0001', 'answer', answer);
    s.put('room0001', 'offer', offer);
    expect(s.get('room0001', 'answer')).toBeNull();
  });

  it('rejects bad room ids, slots, bodies and mismatched types', () => {
    const s = new SignalStore();
    expect(code(() => s.put('../etc', 'offer', offer))).toBe(400);
    expect(code(() => s.put('ROOM0001', 'offer', offer))).toBe(400);
    expect(code(() => s.put('room0001', 'nope' as 'offer', offer))).toBe(404);
    expect(code(() => s.put('room0001', 'offer', '{'))).toBe(400);
    expect(code(() => s.put('room0001', 'offer', answer))).toBe(400);
    expect(code(() => s.put('room0001', 'offer', JSON.stringify({ type: 'offer', sdp: 'hello' })))).toBe(400);
    expect(code(() => s.put('room0001', 'offer', 'x'.repeat(70_000)))).toBe(413);
  });

  it('drops unknown fields', () => {
    const s = new SignalStore();
    s.put('room0001', 'offer', JSON.stringify({ type: 'offer', sdp: 'v=0', facing: 'sideways', extra: '<script>' }));
    expect(s.get('room0001', 'offer')).toEqual({ type: 'offer', sdp: 'v=0', facing: undefined });
  });

  it('expires rooms and caps how many exist', () => {
    const s = new SignalStore(1000, 2);
    s.put('room0001', 'offer', offer, 0);
    s.put('room0002', 'offer', offer, 0);
    expect(code(() => s.put('room0003', 'offer', offer, 10))).toBe(429);
    expect(s.get('room0001', 'offer', 2000)).toBeNull();
    s.put('room0003', 'offer', offer, 2000);
    expect(s.size).toBe(1);
  });
});
