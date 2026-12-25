import { readFileSync } from 'node:fs';
import { Buffer as BrowserBuffer } from 'buffer/';
import { describe, expect, it, vi } from 'vitest';
import { parseCctpMessage } from './message.ts';

const [first] = JSON.parse(
  readFileSync(new URL('../../test/fixtures/scan/arrivals.json', import.meta.url), 'utf8'),
) as { message: string; sender: string }[];
const RECEIVER =
  (
    JSON.parse(readFileSync(new URL('../../data/deployments.json', import.meta.url), 'utf8')) as {
      history: { receiver: { id: string } }[];
    }
  ).history[0]?.receiver.id ?? '';
const bytes = (hex: string): Uint8Array => Uint8Array.from(Buffer.from(hex.replace(/^0x/, ''), 'hex'));

describe('parseCctpMessage', () => {
  it('reads the source domain, nonce and burner from a recorded testnet message', () => {
    expect(parseCctpMessage(bytes(first?.message ?? ''), RECEIVER)).toEqual({
      sourceDomain: 0,
      nonce: '0xb77bc876471afea317b525c149697f4738e0f55d3de75a4fa58f93ab5cfd11a2',
      sender: first?.sender,
      hookLength: 8,
      fee: 0n,
    });
  });

  it("reads the same message with the browser's Buffer, whose equals accepts only a Buffer", () => {
    vi.stubGlobal('Buffer', BrowserBuffer);
    try {
      expect(parseCctpMessage(bytes(first?.message ?? ''), RECEIVER)?.nonce).toBe(
        '0xb77bc876471afea317b525c149697f4738e0f55d3de75a4fa58f93ab5cfd11a2',
      );
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('reads the transfer fee Circle took, in Stellar units', () => {
    const message = bytes(first?.message ?? '');
    message.set([0x07, 0xd0], 148 + 164 + 30);
    expect(parseCctpMessage(message, RECEIVER)?.fee).toBe(20_000n);
  });

  it('returns nothing for a message too short to hold a burn body', () => {
    expect(parseCctpMessage(bytes('0x00000001'), RECEIVER)).toBeUndefined();
  });
});
