import { describe, expect, it, vi } from 'vitest';
import type { Attestation } from '../relayer/attestation.ts';
import relayer from '../../docs/sandbox-sender.json' with { type: 'json' };
import { relayNow } from './relay-now.ts';
import { SendLock, type Gate } from './send-lock.ts';

const messageFrom = (sender: string): string => {
  const bytes = Buffer.alloc(148 + 228);
  Buffer.from(sender.slice(2), 'hex').copy(bytes, 148 + 100 + 12);
  return `0x${bytes.toString('hex')}`;
};
const att: Attestation = { message: messageFrom(relayer.address), attestation: '0x03' };
function memory(): Gate {
  const map = new Map<string, unknown>();
  return new SendLock({ get: (key) => Promise.resolve(map.get(key)), put: (key, value) => (map.set(key, value), Promise.resolve()) });
}
const tx = `0x${'a'.repeat(64)}`;
const wiring = (attested: { attestations: Attestation[]; refused: number } | undefined, receive = vi.fn().mockResolvedValue({ hash: 'h', events: [] })) => ({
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
    expect(w.receive).toHaveBeenCalledTimes(1);
    expect(w.attestOnce).toHaveBeenCalledTimes(1);
  });

  it('skips a transaction with several messages', async () => {
    const w = wiring({ attestations: [att, att], refused: 0 });
    expect(await relayNow(w, memory(), 'ethereum-sepolia', tx)).toBe('done');
    expect(w.receive).not.toHaveBeenCalled();
  });

  it('never relays a burn from a stranger, whatever its amount', async () => {
    const w = wiring({ attestations: [{ message: messageFrom(`0x${'12'.repeat(20)}`), attestation: '0x03' }], refused: 0 });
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

  it('throws on a failed receive and saves nothing, so the next call retries', async () => {
    const gate = memory();
    const w = wiring({ attestations: [att], refused: 0 }, vi.fn().mockRejectedValue(new Error('boom')));
    await expect(relayNow(w, gate, 'ethereum-sepolia', tx)).rejects.toThrow();
    expect(await gate.find(`relay:${tx}`)).toBeUndefined();
  });
});
