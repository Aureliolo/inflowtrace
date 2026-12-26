import { Address, nativeToScVal } from '@stellar/stellar-sdk';
import type { RpcFetch } from '../scan/rpc.ts';
import { SendGateObject, type GateNamespace, type LockStorage } from './send-lock.ts';

export function memoryStorage(): LockStorage {
  const map = new Map<string, unknown>();
  return { get: (key) => Promise.resolve(map.get(key)), put: (key, value) => (map.set(key, value), Promise.resolve()) };
}

export function namespaceOf(
  object = new SendGateObject({ storage: memoryStorage(), blockConcurrencyWhile: (work) => work() }),
): GateNamespace {
  return {
    idFromName: (name) => name,
    get: () => ({ fetch: (url, init) => object.fetch(new Request(url, init)) }),
  };
}

export interface FakeTransfer {
  from: string;
  ledger: number;
  envelopeXdr: string;
}

export function transferEventAt(
  { usdc, treasury }: { usdc: string; treasury: string },
  from: string,
  ledger: number,
  index: number,
  txHash: string,
) {
  return {
    id: `${String(ledger).padStart(19, '0')}-${String(index).padStart(10, '0')}`,
    ledger,
    ledgerClosedAt: '2026-12-15T12:00:00Z',
    txHash,
    contractId: usdc,
    topic: [
      nativeToScVal('transfer', { type: 'symbol' }),
      new Address(from).toScVal(),
      new Address(treasury).toScVal(),
      nativeToScVal('USDC:G', { type: 'string' }),
    ].map((t) => t.toXdr('base64')),
    value: nativeToScVal(1_0000000n, { type: 'i128' }).toXdr('base64'),
  };
}

export function transfersRpc(
  target: { usdc: string; treasury: string },
  transfers: readonly FakeTransfer[],
  latestLedger: number,
): { fetch: RpcFetch; lookups: () => number } {
  const hashOf = (i: number): string => String(i + 1).padStart(64, '0');
  const events = transfers.map(({ from, ledger }, i) => transferEventAt(target, from, ledger, i, hashOf(i)));
  let lookups = 0;
  const answer = (body: string): object => {
    const { method, params } = JSON.parse(body) as {
      method: string;
      params?: { hash?: string; startLedger?: number; endLedger?: number };
    };
    if (method === 'getHealth') return { oldestLedger: 10, latestLedger };
    if (method === 'getLedgerEntries') return { entries: [], latestLedger };
    if (method === 'getTransaction') {
      lookups += 1;
      return { envelopeXdr: transfers.find((_, i) => hashOf(i) === params?.hash)?.envelopeXdr };
    }
    const { startLedger, endLedger = latestLedger + 1 } = params ?? {};
    const found =
      startLedger === undefined ? [] : events.filter((e) => e.ledger >= startLedger && e.ledger < endLedger);
    return { events: found, cursor: `${String(BigInt(endLedger - 1) << 32n)}-0`, latestLedger };
  };
  return {
    fetch: (_url, init) =>
      Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve({ result: answer(init.body) }) }),
    lookups: () => lookups,
  };
}
