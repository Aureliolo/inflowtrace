import { describe, expect, it, vi } from 'vitest';
import type { Attestation } from '../relayer/attestation.ts';
import relayer from '../../data/sandbox-sender.json' with { type: 'json' };
import { RELAY_BACKOFF_MS, relayNow } from './relay-now.ts';
import { SendLock, type Gate } from './send-lock.ts';

const messageFrom = (sender: string): string => {
  const bytes = Buffer.alloc(148 + 228);
  Buffer.from(sender.slice(2), 'hex').copy(bytes, 148 + 100 + 12);
  return `0x${bytes.toString('hex')}`;
};
const att: Attestation = { message: messageFrom(relayer.address), attestation: '0x03' };
function memory(): Gate {
  const map = new Map<string, unknown>();
  return new SendLock({
    get: (key) => Promise.resolve(map.get(key)),
    put: (key, value) => (map.set(key, value), Promise.resolve()),
  });
}
const tx = `0x${'a'.repeat(64)}`;
const wiring = (
  attested: { attestations: Attestation[]; refused: number } | undefined,
  receive = vi.fn().mockResolvedValue({ hash: 'h', events: [] }),
) => ({
  attestOnce: vi.fn().mockResolvedValue(attested),
  receiveClient: () => ({ receive }) as never,
  receive,
});

describe('relaying one burn now', () => {
  it('waits while Circle has not attested and sends nothing', async () => {
    const w = wiring(undefined);
    expect(await relayNow(w, memory(), 'ethereum-sepolia', tx)).toBe('waiting');
    expect(w.receive).not.toHaveBeenCalled();
  });

  it('receives once the burn is attested and never twice', async () => {
    const gate = memory();
    const w = wiring({ attestations: [att], refused: 0 });
    expect(await relayNow(w, gate, 'ethereum-sepolia', tx)).toBe('done');
    expect(await relayNow(w, gate, 'ethereum-sepolia', tx)).toBe('done');
    expect(w.receive).toHaveBeenCalledExactlyOnceWith(
      Uint8Array.from(Buffer.from(att.message.slice(2), 'hex')),
      Uint8Array.from([3]),
    );
    expect(w.attestOnce).toHaveBeenCalledExactlyOnceWith('ethereum-sepolia', tx);
  });

  it('skips a transaction with several messages', async () => {
    const w = wiring({ attestations: [att, att], refused: 0 });
    expect(await relayNow(w, memory(), 'ethereum-sepolia', tx)).toBe('done');
    expect(w.receive).not.toHaveBeenCalled();
  });

  it('never relays a burn from a stranger, whatever its amount', async () => {
    const w = wiring({
      attestations: [{ message: messageFrom(`0x${'12'.repeat(20)}`), attestation: '0x03' }],
      refused: 0,
    });
    expect(await relayNow(w, memory(), 'ethereum-sepolia', tx)).toBe('done');
    expect(w.receive).not.toHaveBeenCalled();
  });

  it('waits while another send holds the relayer key', async () => {
    const gate = memory();
    await gate.claim(false, 'other');
    const w = wiring({ attestations: [att], refused: 0 });
    expect(await relayNow(w, gate, 'ethereum-sepolia', tx)).toBe('waiting');
    expect(w.receive).not.toHaveBeenCalled();
  });

  it('does not retry a failed receive until the back-off has passed', async () => {
    const gate = memory();
    const receive = vi.fn().mockRejectedValue(new Error('boom'));
    const w = wiring({ attestations: [att], refused: 0 }, receive);
    let now = 1_000_000;
    await expect(relayNow(w, gate, 'ethereum-sepolia', tx, () => now)).rejects.toThrow();
    now += RELAY_BACKOFF_MS - 1;
    expect(await relayNow(w, gate, 'ethereum-sepolia', tx, () => now)).toBe('waiting');
    expect(receive).toHaveBeenCalledTimes(1);
    now += 1;
    await expect(relayNow(w, gate, 'ethereum-sepolia', tx, () => now)).rejects.toThrow();
    expect(receive).toHaveBeenCalledTimes(2);
  });

  it('throws on a failed receive and records no delivery', async () => {
    const gate = memory();
    const w = wiring({ attestations: [att], refused: 0 }, vi.fn().mockRejectedValue(new Error('boom')));
    await expect(relayNow(w, gate, 'ethereum-sepolia', tx)).rejects.toThrow();
    expect(await gate.find(`relay:${tx}`)).toBeUndefined();
  });
});
