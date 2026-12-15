import { readFileSync } from 'node:fs';
import { Account, Address, Contract, Keypair, Memo, Networks, StrKey, TransactionBuilder, nativeToScVal, encodeMuxedContractAddress, Operation, Asset } from '@stellar/stellar-sdk';
import { describe, expect, it } from 'vitest';
import { isValidSender } from '../recovery/address.ts';
import { classify } from '../recovery/classify.ts';
import { parseCustomers, parseDeposits } from '../recovery/load.ts';
import type { RpcFetch } from './rpc.ts';
import { depositsJson, scan, type ScanTarget } from './scan.ts';

const contractId = (byte: number): string => StrKey.encodeContract(Buffer.alloc(32, byte));
const target: ScanTarget = { rpcUrl: 'https://rpc.test', usdc: contractId(1), treasury: contractId(2), receiver: contractId(3), transmitter: contractId(7) };
const ASSET = 'USDC:GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5';
const payer = Keypair.fromRawEd25519Seed(Buffer.alloc(32, 9)).publicKey();

interface Recorded { method: string; params?: Record<string, unknown>; result: unknown }

/** Answers each call from the next recorded response, and fails if the scan asks for something else. */
function replay(recorded: readonly Recorded[]): { fetchFn: RpcFetch; calls: { method: string; params: Record<string, unknown> | undefined }[] } {
  const calls: { method: string; params: Record<string, unknown> | undefined }[] = [];
  const fetchFn: RpcFetch = (_url, init) => {
    const { method, params } = JSON.parse(init.body) as { method: string; params?: Record<string, unknown> };
    calls.push({ method, params });
    const next = recorded[calls.length - 1];
    if (next?.method !== method) throw new Error(`Unexpected ${method} call number ${String(calls.length)}`);
    return Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve({ result: next.result }) });
  };
  return { fetchFn, calls };
}

const cursorAt = (ledger: number): string => `${(BigInt(ledger) << 32n).toString().padStart(19, '0')}-0000000000`;
const health = (oldestLedger: number, latestLedger = 1000): Recorded => ({ method: 'getHealth', result: { oldestLedger, latestLedger } });

function transferEvent(index: number, to: string, data: ReturnType<typeof nativeToScVal>, from = payer) {
  const topic = [
    nativeToScVal('transfer', { type: 'symbol' }),
    new Address(from).toScVal(),
    new Address(to).toScVal(),
    nativeToScVal(ASSET, { type: 'string' }),
  ];
  return {
    id: `${String(index).padStart(19, '0')}-0000000000`,
    ledger: 500 + index,
    ledgerClosedAt: '2026-12-15T12:00:00Z',
    txHash: String(index).padStart(64, '0'),
    topic: topic.map((t) => t.toXdr('base64')),
    value: data.toXdr('base64'),
  };
}

function envelope(operation: ReturnType<Contract['call']>, memo?: Memo): string {
  const builder = new TransactionBuilder(new Account(payer, '1'), { fee: '100', networkPassphrase: Networks.TESTNET }).addOperation(operation);
  return (memo ? builder.addMemo(memo) : builder).setTimeout(0).build().toEnvelope().toXdr('base64');
}

const amount = (n: bigint) => nativeToScVal(n, { type: 'i128' });
const eventsPage = (events: unknown[], ledger: number): Recorded => ({ method: 'getEvents', result: { events, cursor: cursorAt(ledger), latestLedger: 1000 } });
const transaction = (envelopeXdr: string): Recorded => ({ method: 'getTransaction', result: { envelopeXdr } });
const plainCall = new Contract(contractId(1)).call('transfer');
const payment = Operation.payment({ destination: payer, asset: Asset.native(), amount: '1' });

describe('scan with synthetic RPC answers', () => {
  it('reads a direct deposit with its memo, from the paying account on Stellar', async () => {
    const { fetchFn } = replay([
      health(10),
      eventsPage([transferEvent(1, target.treasury, amount(250_0000000n))], 1000),
      eventsPage([], 1000),
      transaction(envelope(payment, Memo.text('INV-1042'))),
    ]);
    const { deposits } = await scan(fetchFn, target);
    expect(deposits).toEqual([
      expect.objectContaining({ sourceChain: 'stellar', sender: payer, amount: 250_0000000n, asset: ASSET, destination: target.treasury, memo: { type: 'text', value: 'INV-1042' }, hookCustomerId: null, ledgerTime: 1_797_336_000 }),
    ]);
    expect(deposits[0]?.chain).toMatchObject({ network: 'testnet', ledger: 501 });
  });

  it('reads a numeric muxed id as a W address and a customer id, and a text muxed id as a text memo', async () => {
    const muxed = nativeToScVal({ amount: 5n, to_muxed_id: 77n }, { type: { amount: ['symbol', 'i128'], to_muxed_id: ['symbol', 'u64'] } });
    const text = nativeToScVal({ amount: 6n, to_muxed_id: 'Rebalance' }, { type: { amount: ['symbol', 'i128'], to_muxed_id: ['symbol', 'string'] } });
    const { fetchFn } = replay([
      health(10),
      eventsPage([transferEvent(1, target.treasury, muxed), transferEvent(2, target.treasury, text)], 1000),
      eventsPage([], 1000),
      transaction(envelope(plainCall)),
      transaction(envelope(plainCall)),
    ]);
    const { deposits } = await scan(fetchFn, target);
    expect(deposits[0]).toMatchObject({ destination: encodeMuxedContractAddress(target.treasury, '77'), hookCustomerId: 77n, memo: null });
    expect(deposits[1]).toMatchObject({ destination: target.treasury, hookCustomerId: null, memo: { type: 'text', value: 'Rebalance' } });
  });

  it('skips and names an arrival from a CCTP domain the desk does not read', async () => {
    const message = Buffer.alloc(148 + 132);
    message.writeUInt32BE(3, 4);
    const receive = new Contract(target.receiver).call('receive', nativeToScVal(message, { type: 'bytes' }), nativeToScVal(Buffer.alloc(1), { type: 'bytes' }));
    const { fetchFn } = replay([
      health(10),
      eventsPage([transferEvent(1, target.treasury, amount(1n), target.receiver)], 1000),
      eventsPage([], 1000),
      transaction(envelope(receive)),
    ]);
    const result = await scan(fetchFn, target);
    expect(result.deposits).toEqual([]);
    expect(result.skipped).toEqual([expect.stringContaining('CCTP source domain 3')]);
  });

  it('gives no refund address to a transfer from the receiver that carried no CCTP message, such as a sweep', async () => {
    const sweep = new Contract(target.receiver).call('sweep');
    const { fetchFn } = replay([health(10), eventsPage([transferEvent(1, target.treasury, amount(5n), target.receiver)], 1000), eventsPage([], 1000), transaction(envelope(sweep))]);
    const { deposits } = await scan(fetchFn, target);
    expect(deposits).toHaveLength(1);
    expect(deposits[0]?.sender).toContain('unknown');
    expect(isValidSender(deposits[0]?.sourceChain ?? 'stellar', deposits[0]?.sender ?? '')).toBe(false);
  });

  it('ignores a receive_message call on a contract that is not the transmitter, and a message argument that is not bytes', async () => {
    const forged = Buffer.alloc(148 + 228);
    Buffer.from('a77ac4e7a77ac4e7a77ac4e7a77ac4e7a77ac4e7', 'hex').copy(forged, 148 + 100 + 12);
    const foreign = new Contract(contractId(9)).call('receive_message', new Address(payer).toScVal(), nativeToScVal(forged, { type: 'bytes' }));
    const notBytes = new Contract(contractId(9)).call('receive_message', new Address(payer).toScVal(), nativeToScVal(5, { type: 'u32' }));
    const wrongArg = new Contract(target.transmitter).call('receive_message', new Address(payer).toScVal(), nativeToScVal(5, { type: 'u32' }));
    for (const op of [foreign, notBytes, wrongArg]) {
      const { fetchFn } = replay([health(10), eventsPage([transferEvent(1, target.treasury, amount(5n), target.receiver)], 1000), eventsPage([], 1000), transaction(envelope(op))]);
      const { deposits, skipped } = await scan(fetchFn, target);
      expect(skipped).toEqual([]);
      expect(deposits).toEqual([expect.objectContaining({ sender: expect.stringContaining('unknown') })]);
      expect(deposits[0]?.chain.cctp).toBeUndefined();
    }
  });

  it('reads a CCTP mint straight to the treasury, with the burner from the transmitter call', async () => {
    const message = Buffer.alloc(148 + 228);
    Buffer.from('9eF2513068b57e791e193D9bB176216cA7182Fc6', 'hex').copy(message, 148 + 100 + 12);
    const call = new Contract(target.transmitter).call('receive_message', new Address(payer).toScVal(), nativeToScVal(message, { type: 'bytes' }), nativeToScVal(Buffer.alloc(1), { type: 'bytes' }));
    const mint = { ...transferEvent(1, target.treasury, amount(9n)), topic: [nativeToScVal('mint', { type: 'symbol' }), new Address(target.treasury).toScVal(), nativeToScVal(ASSET, { type: 'string' })].map((t) => t.toXdr('base64')) };
    const { fetchFn, calls } = replay([health(10), eventsPage([mint], 1000), eventsPage([], 1000), transaction(envelope(call))]);
    const { deposits } = await scan(fetchFn, target);
    expect(deposits).toEqual([expect.objectContaining({ sourceChain: 0, sender: '0x9eF2513068b57e791e193D9bB176216cA7182Fc6', amount: 9n, destination: target.treasury })]);
    const filters = (calls[1]?.params as { filters: { topics: string[][] }[] }).filters;
    expect(filters[2]?.topics[0]).toEqual([nativeToScVal('mint', { type: 'symbol' }).toXdr('base64'), new Address(target.treasury).toScVal().toXdr('base64'), '*']);
  });

  it('asks for transfers into the treasury and from the receiver, and starts clear of the oldest ledger', async () => {
    const { fetchFn, calls } = replay([health(500), eventsPage([], 1000)]);
    const result = await scan(fetchFn, target);
    expect(result.fromLedger).toBe(600);
    const params = calls[1]?.params as { startLedger: number; filters: { contractIds: string[]; topics: string[][] }[] };
    expect(params.startLedger).toBe(600);
    expect(params.filters.map((f) => f.contractIds)).toEqual([[target.usdc], [target.usdc], [target.usdc]]);
    expect(params.filters[0]?.topics[0]?.[2]).toBe(new Address(target.treasury).toScVal().toXdr('base64'));
    expect(params.filters[1]?.topics[0]?.[1]).toBe(new Address(target.receiver).toScVal().toXdr('base64'));
  });

  it('honours a later --from-ledger and clamps an earlier one to what the RPC still holds', async () => {
    expect((await scan(replay([health(10), eventsPage([], 1000)]).fetchFn, { ...target, fromLedger: 400 })).fromLedger).toBe(400);
    expect((await scan(replay([health(500), eventsPage([], 1000)]).fetchFn, { ...target, fromLedger: 5 })).fromLedger).toBe(600);
  });

  it('keeps following the cursor through empty pages until it reaches the latest ledger', async () => {
    const { fetchFn, calls } = replay([
      health(10),
      eventsPage([], 400),
      eventsPage([transferEvent(1, target.treasury, amount(9n))], 700),
      eventsPage([], 1000),
      transaction(envelope(plainCall)),
    ]);
    const { deposits } = await scan(fetchFn, target);
    expect(deposits).toHaveLength(1);
    expect(calls.filter((c) => c.method === 'getEvents')).toHaveLength(3);
    expect(calls[2]?.params).toMatchObject({ pagination: { cursor: cursorAt(400) } });
    expect(calls[2]?.params).not.toHaveProperty('startLedger');
  });

  it('reports a failing RPC call', async () => {
    const failing: RpcFetch = () => Promise.resolve({ ok: false, status: 503, json: () => Promise.resolve({}) });
    await expect(scan(failing, target)).rejects.toThrow('503');
  });
});

describe('scan of recorded testnet answers', () => {
  const recorded = JSON.parse(readFileSync(new URL('../../test/fixtures/scan/rpc.json', import.meta.url), 'utf8')) as Recorded[];
  const customers = parseCustomers(readFileSync(new URL('../../test/fixtures/demo/customers.json', import.meta.url), 'utf8'));
  const deployments = JSON.parse(readFileSync(new URL('../../docs/deployments.json', import.meta.url), 'utf8')) as { usdc: string; treasury: { id: string }; receiver: { id: string }; transmitter: string };
  const real: ScanTarget = { rpcUrl: 'https://rpc.test', usdc: deployments.usdc, treasury: deployments.treasury.id, receiver: deployments.receiver.id, transmitter: deployments.transmitter };

  it('turns every recorded arrival into a deposit with its chain record and the burner address', async () => {
    const { deposits } = await scan(replay(recorded).fetchFn, real);
    expect(deposits.length).toBeGreaterThanOrEqual(5);
    for (const deposit of deposits) {
      expect(deposit.txHash).toMatch(/^[0-9a-f]{64}$/);
      expect(deposit.chain.ledger).toBeGreaterThan(0);
      expect(deposit.chain.cctp?.sourceDomain).toBe(0);
      expect(deposit.chain.cctp?.sender).toMatch(/^0x[0-9a-fA-F]{40}$/);
      expect(deposit.sender).toBe(deposit.chain.cctp?.sender);
    }
  });

  it('reproduces the committed deposits file that recover reads', async () => {
    const { deposits } = await scan(replay(recorded).fetchFn, real);
    expect(depositsJson(deposits)).toBe(readFileSync(new URL('../../test/fixtures/demo/deposits.json', import.meta.url), 'utf8'));
  });

  it('writes the format recover reads, and the desk gives each real stray its reason', async () => {
    const { deposits } = await scan(replay(recorded).fetchFn, real);
    const parsed = parseDeposits(depositsJson(deposits));
    expect(parsed.map((d) => d.txHash)).toEqual(deposits.map((d) => d.txHash));
    const reasons = parsed.map((d) => {
      const verdict = classify(d, customers.customers, customers.treasury);
      return verdict.status === 'exception' ? verdict.reason : 'PAID';
    });
    expect(reasons).toEqual(expect.arrayContaining(['PAID', 'PLAIN_TREASURY_ADDRESS', 'HOOK_RECIPIENT_INVALID', 'AMOUNT_DUST']));
  });
});
