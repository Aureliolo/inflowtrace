import { nativeToScVal } from '@stellar/stellar-sdk';
import { StrKey } from '@stellar/stellar-sdk/base';
import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CHAINS } from '../burn/chains.ts';
import { STELLAR_TOKEN_MESSENGER_MINTER } from '../scan/message.ts';
import {
  FOREIGN,
  MAX_LEGS,
  completeRefunds,
  liveRefundLegs,
  type PendingRefund,
  type RefundLegDeps,
} from './refund-leg.ts';
import { SendLock } from './send-lock.ts';

const HASH = `0x${'ab'.repeat(32)}` as const;
const ATTESTED = { message: '0x01', attestation: '0x02' };
const BURNER = `0x${'00'.repeat(12)}${'be'.repeat(20)}`;
const refund = (n: number, chain: PendingRefund['chain'] = 'ethereum-sepolia'): PendingRefund => ({
  burnTx: String(n).repeat(64),
  chain,
  burner: BURNER,
  amount: 50_000_000n,
});

function gate() {
  const map = new Map<string, unknown>();
  return new SendLock({ get: (k) => Promise.resolve(map.get(k)), put: (k, v) => (map.set(k, v), Promise.resolve()) });
}

function deps(
  refunds: PendingRefund[],
  over: Partial<RefundLegDeps> = {},
): RefundLegDeps & { receive: ReturnType<typeof vi.fn> } {
  return {
    refunds: () => Promise.resolve(refunds),
    attest: () => Promise.resolve(ATTESTED),
    received: () => Promise.resolve(false),
    funded: () => Promise.resolve(true),
    receive: vi.fn(() => Promise.resolve(HASH)),
    ...over,
  } as RefundLegDeps & { receive: ReturnType<typeof vi.fn> };
}

describe('the refund second leg', () => {
  it('receives an attested refund on its source chain and records the transaction, so it can be linked', async () => {
    const g = gate();
    const d = deps([refund(1, 'base-sepolia')]);
    const say = vi.fn();
    expect(await completeRefunds(d, g, say)).toBe(0);
    expect(d.receive).toHaveBeenCalledExactlyOnceWith('base-sepolia', ATTESTED);
    expect(await g.find(refund(1).burnTx)).toBe(`base-sepolia ${HASH}`);
    expect(say.mock.calls.flat().join('\n')).toContain(HASH);
  });

  it('does nothing again for a refund it already received', async () => {
    const g = gate();
    const d = deps([refund(1)]);
    await completeRefunds(d, g, vi.fn());
    await completeRefunds(d, g, vi.fn());
    expect(d.receive).toHaveBeenCalledTimes(1);
  });

  it('waits for the attestation and sends nothing before it is complete', async () => {
    const d = deps([refund(1)], { attest: () => Promise.resolve(undefined) });
    await completeRefunds(d, gate(), vi.fn());
    expect(d.receive).not.toHaveBeenCalled();
  });

  it('skips a message the chain already holds, with no send, and does not look at it again', async () => {
    const g = gate();
    const attest = vi.fn(() => Promise.resolve(ATTESTED));
    const d = deps([refund(1)], { received: () => Promise.resolve(true), attest });
    await completeRefunds(d, g, vi.fn());
    await completeRefunds(d, g, vi.fn());
    expect(d.receive).not.toHaveBeenCalled();
    expect(attest).toHaveBeenCalledTimes(1);
    expect(await g.find(refund(1).burnTx)).toBe('ethereum-sepolia');
  });

  it('sends at most the per-run ceiling and leaves the rest for the next run', async () => {
    const d = deps([refund(1), refund(2), refund(3), refund(4)]);
    await completeRefunds(d, gate(), vi.fn());
    expect(d.receive).toHaveBeenCalledTimes(MAX_LEGS);
  });

  it('skips a chain where the relayer key has no gas', async () => {
    const say = vi.fn();
    const d = deps([refund(1)], { funded: () => Promise.resolve(false) });
    expect(await completeRefunds(d, gate(), say)).toBe(0);
    expect(d.receive).not.toHaveBeenCalled();
    expect(say.mock.calls.flat().join('\n')).toContain('low on gas on ethereum-sepolia');
  });

  it('postpones, with no problem, while another send holds the relayer key', async () => {
    const g = gate();
    await g.claim(false);
    const d = deps([refund(1)]);
    expect(await completeRefunds(d, g, vi.fn())).toBe(0);
    expect(d.receive).not.toHaveBeenCalled();
    await g.release(false);
    await completeRefunds(d, g, vi.fn());
    expect(d.receive).toHaveBeenCalledTimes(1);
  });

  it('counts a failed receive as a problem, names only the error, and tries the rest and the same refund later', async () => {
    const say = vi.fn();
    const g = gate();
    const receive = vi.fn().mockRejectedValueOnce(new TypeError('https://rpc.example/key123')).mockResolvedValue(HASH);
    const d = deps([refund(1), refund(2)], { receive });
    expect(await completeRefunds(d, g, say)).toBe(1);
    expect(say.mock.calls.flat().join('\n')).not.toContain('key123');
    expect(receive).toHaveBeenCalledTimes(2);
    expect(await completeRefunds(d, g, vi.fn())).toBe(0);
    expect(receive).toHaveBeenCalledTimes(3);
  });

  it('looks at the newest refunds first and at no more than twenty a run', async () => {
    const attest = vi.fn(() => Promise.resolve(undefined));
    const all = Array.from({ length: 22 }, (_, n) => refund(n + 1));
    await completeRefunds(deps(all, { attest }), gate(), vi.fn());
    expect((attest.mock.calls as unknown as PendingRefund[][]).map(([found]) => found?.burnTx)).toEqual(
      Array.from({ length: 20 }, (_, n) => refund(22 - n).burnTx),
    );
  });

  it('skips a refund with no single matching message, says why, and never looks at it again', async () => {
    const say = vi.fn();
    const g = gate();
    const attest = vi.fn((): Promise<typeof FOREIGN> => Promise.resolve(FOREIGN));
    const d = deps([refund(1)], { attest });
    expect(await completeRefunds(d, g, say)).toBe(0);
    await completeRefunds(d, g, vi.fn());
    expect(d.receive).not.toHaveBeenCalled();
    expect(attest).toHaveBeenCalledTimes(1);
    expect(say.mock.calls.flat().join('\n')).toContain('skipped');
  });

  it('still receives the other refunds when the newest one has no matching message', async () => {
    const d = deps([refund(1), refund(2)], {
      attest: ({ burnTx }) => Promise.resolve(burnTx === refund(2).burnTx ? FOREIGN : ATTESTED),
    });
    await completeRefunds(d, gate(), vi.fn());
    expect(d.receive).toHaveBeenCalledExactlyOnceWith('ethereum-sepolia', ATTESTED);
  });

  it('reaches an older refund although the six newest keep failing', async () => {
    const all = [1, 2, 3, 4, 5, 6, 7].map((n) => refund(n));
    const receive = vi.fn((_chain: string, attestation: { message: string }) =>
      attestation.message === '0x01' ? Promise.resolve(HASH) : Promise.reject(new Error('reverts')),
    );
    const attest = ({ burnTx }: PendingRefund) =>
      Promise.resolve({ message: burnTx === all[0]?.burnTx ? '0x01' : '0x02', attestation: '0x02' });
    const d = deps(all, { attest, receive });
    const g = gate();
    expect(await completeRefunds(d, g, vi.fn())).toBe(6);
    expect(await g.find(all[0]?.burnTx ?? '')).toBe(`ethereum-sepolia ${HASH}`);
  });
});

const NONCE = Buffer.alloc(32, 0x7a);
const TREASURY = 'CBQC4IJRPQKJCBIPXLLQ7VFNQKR2COS4O4SD2C7BQNLZXD43HFAIFE7X';
const MINTER = Buffer.from(STELLAR_TOKEN_MESSENGER_MINTER);

function stellarBurn({
  domain = CHAINS['ethereum-sepolia'].domain,
  recipient = BURNER,
  amount = 5_000_000n,
  sourceDomain = 27,
  sender = StrKey.decodeContract(TREASURY),
}: { domain?: number; recipient?: string; amount?: bigint; sourceDomain?: number; sender?: Uint8Array } = {}): string {
  const message = Buffer.alloc(376);
  message.writeUInt32BE(sourceDomain, 4);
  message.writeUInt32BE(domain, 8);
  NONCE.copy(message, 12);
  MINTER.copy(message, 44);
  Buffer.from(`${'00'.repeat(12)}${CHAINS['ethereum-sepolia'].tokenMessenger.slice(2)}`, 'hex').copy(message, 76);
  Buffer.from(recipient.slice(2), 'hex').copy(message, 148 + 36);
  message.writeBigUInt64BE(amount, 148 + 68 + 24);
  Buffer.from(sender).copy(message, 148 + 100);
  return `0x${message.toString('hex')}`;
}

describe('the live refund leg', () => {
  const env = {
    EVM_PRIVATE_KEY: `0x${'11'.repeat(32)}`,
    STELLAR_RPC_URL: 'https://stellar.test',
    EVM_RPC_URL_ETHEREUM_SEPOLIA: 'https://eth.test',
  };
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  function stub({ messages = [] as unknown[], balance = '0x2386f26fc10000', used = '0x0' } = {}) {
    const calls: { method: string; params: unknown }[] = [];
    const settled = {
      id: '1-1',
      contractId: 'C',
      ledger: 90,
      ledgerClosedAt: 'now',
      txHash: 'c'.repeat(64),
      topic: [nativeToScVal('refunded', { type: 'symbol' }).toXdr('base64')],
      value: nativeToScVal(
        {
          amount: 50_000_000n,
          burner: Buffer.from(BURNER.slice(2), 'hex'),
          nonce: NONCE,
          source_domain: CHAINS['ethereum-sepolia'].domain,
        },
        {
          type: {
            amount: ['symbol', 'i128'],
            burner: ['symbol', 'bytes'],
            nonce: ['symbol', 'bytes'],
            source_domain: ['symbol', 'u32'],
          },
        },
      ).toXdr('base64'),
    };
    vi.stubGlobal(
      'fetch',
      vi.fn((url: string, init?: { body?: string }) => {
        if (url.includes('/v2/messages/')) return Promise.resolve(Response.json({ messages }));
        const body = JSON.parse(init?.body ?? '{}') as {
          method: string;
          params?: { pagination?: { cursor?: string } };
        };
        calls.push({ method: body.method, params: body.params });
        const results: Record<string, unknown> = {
          getHealth: { oldestLedger: 1, latestLedger: 100 },
          getEvents: {
            events: body.params?.pagination?.cursor ? [] : [settled],
            cursor: `${(100n << 32n).toString()}-1`,
            latestLedger: 100,
          },
          eth_getBalance: balance,
          eth_call: used,
        };
        return Promise.resolve(Response.json({ jsonrpc: '2.0', id: 1, result: results[body.method] }));
      }),
    );
    return calls;
  }

  it('reads the refunded burner, amount and destination chain from the treasury events', async () => {
    stub();
    expect(await liveRefundLegs(env, TREASURY).refunds()).toEqual([
      { burnTx: 'c'.repeat(64), chain: 'ethereum-sepolia', burner: BURNER, amount: 50_000_000n },
    ]);
  });

  it('takes the one message that burns the refunded amount from Stellar to the payer, even when another is listed first', async () => {
    const complete = (message: string) => ({ status: 'complete', message, attestation: '0x02' });
    const real = stellarBurn();
    stub({
      messages: [complete(stellarBurn({ recipient: `0x${'00'.repeat(12)}${'aa'.repeat(20)}` })), complete(real)],
    });
    expect(await liveRefundLegs(env, TREASURY).attest(refund(1))).toEqual({ message: real, attestation: '0x02' });
  });

  it.each([
    ['another recipient', { recipient: `0x${'00'.repeat(12)}${'aa'.repeat(20)}` }],
    ['another chain', { domain: CHAINS['base-sepolia'].domain }],
    ['another amount', { amount: 1n }],
    ['another source', { sourceDomain: 0 }],
    ['another sender', { sender: Buffer.alloc(32, 0xdd) }],
  ])('marks a transaction whose only message has %s as foreign', async (_name, over) => {
    stub({ messages: [{ status: 'complete', message: stellarBurn(over), attestation: '0x02' }] });
    expect(await liveRefundLegs(env, TREASURY).attest(refund(1))).toBe(FOREIGN);
  });

  it('waits while Iris lists nothing, and while the matching message is not complete', async () => {
    stub();
    expect(await liveRefundLegs(env, TREASURY).attest(refund(1))).toBeUndefined();
    stub({ messages: [{ status: 'pending_confirmations', message: stellarBurn(), attestation: 'PENDING' }] });
    expect(await liveRefundLegs(env, TREASURY).attest(refund(1))).toBeUndefined();
  });

  describe('with the real Iris message of a testnet refund', () => {
    const real = (
      JSON.parse(readFileSync(new URL('../../test/fixtures/iris-stellar-refund.json', import.meta.url), 'utf8')) as {
        messages: { message: string; attestation: string }[];
      }
    ).messages[0];
    const treasury = StrKey.encodeContract(
      Buffer.from('602e21317c1491050fbad70fd4ad82a3a13a5c77243d0be183579b8f9b394082', 'hex'),
    );
    const found: PendingRefund = {
      burnTx: '38b3326095f44207eb6d29832b945bba24b8cb38e982a078d0a55c7bf2f1c171',
      chain: 'ethereum-sepolia',
      burner: `0x${'00'.repeat(12)}9ef2513068b57e791e193d9bb176216ca7182fc6`,
      amount: 10_000_200n,
    };

    it('receives it, although the event amount has 7 decimals and the message 6', async () => {
      stub({ messages: [real] });
      expect(await liveRefundLegs(env, treasury).attest(found)).toEqual({
        message: real?.message,
        attestation: real?.attestation,
      });
    });

    it('does not take a stranger burn of the same amount and recipient in the same transaction as a second match', async () => {
      const stranger = real?.message.replace(
        '602e21317c1491050fbad70fd4ad82a3a13a5c77243d0be183579b8f9b394082',
        'dd'.repeat(32),
      );
      stub({
        messages: [
          { status: 'complete', message: stranger, attestation: '0x02' },
          { status: 'complete', ...real },
        ],
      });
      expect(await liveRefundLegs(env, treasury).attest(found)).toEqual({
        message: real?.message,
        attestation: real?.attestation,
      });
    });
  });

  it('asks the message transmitter for the nonce at bytes 12 to 44 of the message, and reads a used one as received', async () => {
    const calls = stub({ used: `0x${'00'.repeat(31)}01` });
    expect(await liveRefundLegs(env, TREASURY).received('ethereum-sepolia', stellarBurn())).toBe(true);
    const call = calls.find(({ method }) => method === 'eth_call');
    expect(JSON.stringify(call?.params)).toContain(NONCE.toString('hex'));
  });

  it('reads an unused nonce as not received, and funds by the shared gas check', async () => {
    stub({ used: `0x${'00'.repeat(32)}`, balance: '0x1' });
    const legs = liveRefundLegs(env, TREASURY);
    expect(await legs.received('ethereum-sepolia', stellarBurn())).toBe(false);
    expect(await legs.funded('ethereum-sepolia')).toBe(false);
    stub();
    expect(await legs.funded('ethereum-sepolia')).toBe(true);
  });
});
