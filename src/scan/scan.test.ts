import { readFileSync } from 'node:fs';
import {
  Account,
  Address,
  Contract,
  Keypair,
  Memo,
  Networks,
  StrKey,
  TransactionBuilder,
  nativeToScVal,
  encodeMuxedContractAddress,
  Operation,
  Asset,
  type Transaction,
} from '@stellar/stellar-sdk';
import { describe, expect, it } from 'vitest';
import { isValidSender } from '../recovery/address.ts';
import { classify } from '../recovery/classify.ts';
import { mergeDeposits, parseCustomers, parseDeposits } from '../recovery/load.ts';
import type { RpcFetch } from './rpc.ts';
import { deposit } from '../recovery/fixtures.ts';
import { depositsJson, fetchEvents, scan, type ScanTarget } from './scan.ts';

const contractId = (byte: number): string => StrKey.encodeContract(Buffer.alloc(32, byte));
const target: ScanTarget = {
  rpcUrl: 'https://rpc.test',
  usdc: contractId(1),
  treasury: contractId(2),
  receiver: contractId(3),
};
const ASSET = 'USDC:GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5';
const payer = Keypair.fromRawEd25519Seed(Buffer.alloc(32, 9)).publicKey();

interface Recorded {
  method: string;
  params?: Record<string, unknown>;
  result: unknown;
}

function replay(recorded: readonly Recorded[]): {
  fetchFn: RpcFetch;
  calls: { method: string; params: Record<string, unknown> | undefined }[];
} {
  const calls: { method: string; params: Record<string, unknown> | undefined }[] = [];
  const fetchFn: RpcFetch = (_url, init) => {
    const { method, params } = JSON.parse(init.body) as { method: string; params?: Record<string, unknown> };
    // A scan reads what the treasury holds for its open deposits. These recordings hold nothing.
    if (method === 'getLedgerEntries')
      return Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve({ result: { entries: [] } }) });
    calls.push({ method, params });
    const next = recorded[calls.length - 1];
    if (next?.method !== method) throw new Error(`Unexpected ${method} call number ${String(calls.length)}`);
    return Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve({ result: next.result }) });
  };
  return { fetchFn, calls };
}

const cursorAt = (ledger: number): string => `${(BigInt(ledger) << 32n).toString().padStart(19, '0')}-0000000000`;
const health = (oldestLedger: number, latestLedger = 1000): Recorded => ({
  method: 'getHealth',
  result: { oldestLedger, latestLedger },
});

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
  const builder = new TransactionBuilder(new Account(payer, '1'), {
    fee: '100',
    networkPassphrase: Networks.TESTNET,
  }).addOperation(operation);
  return (memo ? builder.addMemo(memo) : builder).setTimeout(0).build().toEnvelope().toXdr('base64');
}

const amount = (n: bigint) => nativeToScVal(n, { type: 'i128' });
const eventsPage = (events: unknown[], ledger: number): Recorded => ({
  method: 'getEvents',
  result: { events, cursor: cursorAt(ledger), latestLedger: 1000 },
});
const transaction = (envelopeXdr: string): Recorded => ({ method: 'getTransaction', result: { envelopeXdr } });
const plainCall = new Contract(contractId(1)).call('transfer');
const BURNER = '0x9eF2513068b57e791e193D9bB176216cA7182Fc6';
const TOKEN_MESSENGER = Buffer.from('0000000000000000000000008fe6b999dc680ccfdd5bf7eb0974218be2542daa', 'hex');
const MINTER = Buffer.from(StrKey.decodeContract('CDNG7HXAPBWICI2E3AUBP3YZWZELJLYSB6F5CC7WLDTLTHVM74SLRTHP'));

function burnMessage(spoil: (message: Buffer) => unknown = () => undefined): Buffer {
  const message = Buffer.alloc(148 + 228);
  TOKEN_MESSENGER.copy(message, 44);
  MINTER.copy(message, 76);
  Buffer.from(StrKey.decodeContract(target.receiver)).copy(message, 148 + 36);
  Buffer.from(BURNER.slice(2), 'hex').copy(message, 148 + 100 + 12);
  spoil(message);
  return message;
}
const receiveCall = (message: Buffer) =>
  new Contract(target.receiver).call(
    'receive',
    nativeToScVal(message, { type: 'bytes' }),
    nativeToScVal(Buffer.alloc(1), { type: 'bytes' }),
  );
const payment = Operation.payment({ destination: payer, asset: Asset.native(), amount: '1' });

describe('scan with a treasury that holds decisions', () => {
  it('puts them on the open deposit, or says they could not be read', async () => {
    const event = transferEvent(1, target.treasury, amount(5_000_000n));
    const found = { ...event, contractId: target.usdc };
    const answering = (entries: () => unknown): RpcFetch => {
      const results: Record<string, () => unknown> = {
        getHealth: () => ({ oldestLedger: 10, latestLedger: 1000 }),
        getEvents: () => ({ events: [found], cursor: cursorAt(1000), latestLedger: 1000 }),
        getTransaction: () => ({ envelopeXdr: envelope(plainCall) }),
        getLedgerEntries: entries,
      };
      return (_url, init) => {
        const { method } = JSON.parse(init.body) as { method: string };
        return Promise.resolve({
          ok: true,
          status: 200,
          json: () => Promise.resolve({ result: results[method]?.() }),
        });
      };
    };
    const [unread] = (
      await scan(
        answering(() => ({})),
        target,
      )
    ).deposits;
    expect(unread).toMatchObject({ txHash: event.txHash, approvalsUnread: true });
    const [read] = (
      await scan(
        answering(() => ({ entries: [] })),
        target,
      )
    ).deposits;
    expect(read).not.toHaveProperty('approvalsUnread');
  });
});

describe('scan with a limit on lookups', () => {
  it('reads the named transaction first, then arrivals, and keeps the rest as plain transfers', async () => {
    const toTreasury = (index: number, from: string) => transferEvent(index, target.treasury, amount(5n), from);
    const events = [
      toTreasury(1, target.receiver),
      toTreasury(2, payer),
      toTreasury(3, target.receiver),
      toTreasury(4, payer),
    ];
    const read = async (max: number, envelopes: string[]) => {
      const { fetchFn, calls } = replay([
        health(10),
        eventsPage(events, 1000),
        eventsPage([], 1000),
        ...envelopes.map(transaction),
      ]);
      const { deposits } = await scan(fetchFn, { ...target, lookups: { first: String(1).padStart(64, '0'), max } });
      return { deposits, read: calls.flatMap((c) => (c.method === 'getTransaction' ? [c.params?.['hash']] : [])) };
    };
    const arrival = envelope(receiveCall(burnMessage()));

    const one = await read(1, [arrival]);
    expect(one.read).toEqual([events[0]?.txHash]);
    expect(one.deposits).toHaveLength(4);
    expect(one.deposits[0]?.chain.cctp?.sender).toBe(BURNER);

    const two = await read(2, [arrival, arrival]);
    expect(two.read).toEqual([events[0]?.txHash, events[2]?.txHash]);
  });
});

describe('a direct transfer past the limit on lookups', () => {
  it('is marked as not read', async () => {
    const events = [transferEvent(1, target.treasury, amount(5n))];
    const { fetchFn } = replay([health(10), eventsPage(events, 1000), eventsPage([], 1000)]);
    const { deposits } = await scan(fetchFn, { ...target, lookups: { first: '', max: 0 } });
    expect(deposits[0]?.chain.unread).toBe(true);
  });
});

describe('fetchEvents', () => {
  it('asks for a long window as ledger ranges side by side, and merges them in order', async () => {
    const asked: [number, number | undefined][] = [];
    let open = 0;
    let most = 0;
    const fetchFn: RpcFetch = async (_url, init) => {
      const { startLedger, endLedger } = (
        JSON.parse(init.body) as { params: { startLedger: number; endLedger?: number } }
      ).params;
      asked.push([startLedger, endLedger]);
      most = Math.max(most, (open += 1));
      await new Promise((resolve) => setTimeout(resolve, 1));
      open -= 1;
      const events = [{ id: String(startLedger).padStart(6, '0') }];
      return {
        ok: true,
        status: 200,
        json: () =>
          Promise.resolve({ result: { events, cursor: cursorAt((endLedger ?? 25_001) - 1), latestLedger: 25_000 } }),
      };
    };
    const onlyStarts = (url: string, init: Parameters<RpcFetch>[1]) =>
      (JSON.parse(init.body) as { params: { startLedger?: number } }).params.startLedger === undefined
        ? Promise.resolve({
            ok: true,
            status: 200,
            json: () => Promise.resolve({ result: { events: [], cursor: cursorAt(25_001), latestLedger: 25_000 } }),
          })
        : fetchFn(url, init);
    const events = await fetchEvents(onlyStarts, target.rpcUrl, [], 100, 25_000);
    expect(asked).toEqual([
      [100, 10_100],
      [10_100, 20_100],
      [20_100, undefined],
    ]);
    expect(most).toBe(3);
    expect(events.map((event) => event.id)).toEqual(['000100', '010100', '020100']);
  });

  it('pages through a bounded range by its cursor until the cursor reaches the end of the range', async () => {
    const pages = [
      { count: 200, at: 5_000 },
      { count: 1, at: 7_000 },
      { count: 1, at: 10_099 },
    ];
    const cursors: (string | undefined)[] = [];
    let made = 0;
    const fetchFn: RpcFetch = (_url, init) => {
      const { startLedger, pagination } = (
        JSON.parse(init.body) as { params: { startLedger?: number; pagination: { cursor?: string } } }
      ).params;
      const last = startLedger === 10_100;
      if (!last) cursors.push(pagination.cursor);
      const page = last ? { count: 0, at: 10_101 } : (pages[cursors.length - 1] ?? { count: 0, at: 10_099 });
      const events = Array.from({ length: page.count }, () => ({ id: String((made += 1)).padStart(6, '0') }));
      const result =
        last && pagination.cursor === undefined
          ? { events: [], cursor: cursorAt(10_101), latestLedger: 10_100 }
          : { events, cursor: cursorAt(page.at), latestLedger: 10_100 };
      return Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve({ result }) });
    };
    const events = await fetchEvents(fetchFn, target.rpcUrl, [], 100, 10_100);
    expect(cursors).toEqual([undefined, cursorAt(5_000), cursorAt(7_000)]);
    expect(events).toHaveLength(202);
  });
});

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
      expect.objectContaining({
        sourceChain: 'stellar',
        sender: payer,
        amount: 250_0000000n,
        asset: ASSET,
        destination: target.treasury,
        memo: { type: 'text', value: 'INV-1042' },
        hookCustomerId: null,
        ledgerTime: 1_797_336_000,
      }),
    ]);
    expect(deposits[0]?.chain).toMatchObject({ network: 'testnet', ledger: 501 });
  });

  it('reads a numeric muxed id as a W address and a customer id, and a text muxed id as a text memo', async () => {
    const muxed = nativeToScVal(
      { amount: 5n, to_muxed_id: 77n },
      { type: { amount: ['symbol', 'i128'], to_muxed_id: ['symbol', 'u64'] } },
    );
    const text = nativeToScVal(
      { amount: 6n, to_muxed_id: 'Rebalance' },
      { type: { amount: ['symbol', 'i128'], to_muxed_id: ['symbol', 'string'] } },
    );
    const { fetchFn } = replay([
      health(10),
      eventsPage([transferEvent(1, target.treasury, muxed), transferEvent(2, target.treasury, text)], 1000),
      eventsPage([], 1000),
      transaction(envelope(plainCall)),
      transaction(envelope(plainCall)),
    ]);
    const { deposits } = await scan(fetchFn, target);
    expect(deposits[0]).toMatchObject({
      destination: encodeMuxedContractAddress(target.treasury, '77'),
      hookCustomerId: 77n,
      memo: null,
    });
    expect(deposits[1]).toMatchObject({
      destination: target.treasury,
      hookCustomerId: null,
      memo: { type: 'text', value: 'Rebalance' },
    });
  });

  it('reads a receive that delivered a CCTP burn to the receiver, with the burner from the message', async () => {
    const muxed = nativeToScVal(
      { amount: 9n, to_muxed_id: 77n },
      { type: { amount: ['symbol', 'i128'], to_muxed_id: ['symbol', 'u64'] } },
    );
    for (const data of [amount(9n), muxed]) {
      const { fetchFn } = replay([
        health(10),
        eventsPage([transferEvent(1, target.treasury, data, target.receiver)], 1000),
        eventsPage([], 1000),
        transaction(envelope(receiveCall(burnMessage()))),
      ]);
      const { deposits } = await scan(fetchFn, target);
      expect(deposits).toEqual([expect.objectContaining({ sourceChain: 0, sender: BURNER, amount: 9n })]);
      expect(deposits[0]?.chain.cctp).toMatchObject({ sourceDomain: 0, sender: BURNER, deliveredBy: payer });
    }
  });

  it('carries the transfer fee of the message on the deposit, in Stellar units', async () => {
    const message = burnMessage();
    message.set([200], 148 + 164 + 31);
    const { fetchFn } = replay([
      health(10),
      eventsPage([transferEvent(1, target.treasury, amount(9n), target.receiver)], 1000),
      eventsPage([], 1000),
      transaction(envelope(receiveCall(message))),
    ]);
    expect((await scan(fetchFn, target)).deposits[0]?.fee).toBe(2000n);
  });

  describe('settle events from the treasury', () => {
    const NONCE = Buffer.alloc(32, 0x12);
    const message = () => burnMessage((m) => NONCE.copy(m, 12));
    const fromTreasury = (index: number, name: string, data: ReturnType<typeof nativeToScVal>, inTopic = false) => ({
      ...transferEvent(index, target.treasury, data),
      contractId: target.treasury,
      topic: [nativeToScVal(name, { type: 'symbol' }), ...(inTopic ? [nativeToScVal(NONCE)] : [])].map((t) =>
        t.toXdr('base64'),
      ),
    });
    const settleEvent = (index: number, name: string, extra: Record<string, bigint | string>, inTopic = false) => {
      const data = nativeToScVal(
        {
          amount: 9n,
          ...(name === 'released' ? {} : { approver: payer }),
          ...(!inTopic && { nonce: NONCE }),
          source_domain: 0,
          ...extra,
        },
        {
          type: {
            amount: ['symbol', 'i128'],
            approver: ['symbol', 'address'],
            nonce: ['symbol', 'bytes'],
            source_domain: ['symbol', 'u32'],
            customer_id: ['symbol', 'u64'],
            to: ['symbol', 'address'],
          },
        },
      );
      return fromTreasury(index, name, data, inTopic);
    };
    const onChain = { at: 1_797_336_000, amount: 9n };
    const proof = { approver: payer, ...onChain };
    const scanned = async (settle: unknown[]) => {
      const { fetchFn } = replay([
        health(10),
        eventsPage([transferEvent(1, target.treasury, amount(9n), target.receiver), ...settle], 1000),
        eventsPage([], 1000),
        transaction(envelope(receiveCall(message()))),
      ]);
      return (await scan(fetchFn, target)).deposits;
    };

    it.each([false, true])('marks a refunded deposit with the settle transaction, nonce topic %s', async (inTopic) => {
      const [deposit] = await scanned([settleEvent(2, 'refunded', {}, inTopic)]);
      expect(deposit?.chain.settled).toEqual({ kind: 'refund', txHash: '2'.padStart(64, '0'), ...proof });
    });

    it.each([false, true])('names the post-quantum key of a refund or a credit, nonce topic %s', async (inTopic) => {
      const id = Buffer.alloc(32, 7);
      const pqEvent = (index: number, name: string, extra: Record<string, bigint>) => {
        const data = nativeToScVal(
          { amount: 9n, approver: id, ...(!inTopic && { nonce: NONCE }), source_domain: 0, ...extra },
          {
            type: {
              amount: ['symbol', 'i128'],
              approver: ['symbol', 'bytes'],
              nonce: ['symbol', 'bytes'],
              source_domain: ['symbol', 'u32'],
              customer_id: ['symbol', 'u64'],
            },
          },
        );
        return fromTreasury(index, name, data, inTopic);
      };
      const pq = { ...onChain, approver: id.toString('hex'), postQuantum: true };
      const [refunded] = await scanned([pqEvent(2, 'refunded_pq', {})]);
      expect(refunded?.chain.settled).toEqual({ kind: 'refund', txHash: '2'.padStart(64, '0'), ...pq });
      const [credited] = await scanned([pqEvent(3, 'credited_pq', { customer_id: 43n })]);
      expect(credited?.chain.settled).toEqual({
        kind: 'credit',
        txHash: '3'.padStart(64, '0'),
        customerId: '43',
        ...pq,
      });
      const [released] = await scanned([
        pqEvent(3, 'credited_pq', { customer_id: 43n }),
        settleEvent(4, 'released', { customer_id: 43n }, inTopic),
      ]);
      expect(released?.chain.settled).toMatchObject({
        kind: 'release',
        approver: pq.approver,
        postQuantum: true,
      });
    });

    it('reads the settlement, its approver and the delivery from fee-bumped transactions', async () => {
      const inner = TransactionBuilder.fromXdr(envelope(receiveCall(message())), Networks.TESTNET) as Transaction;
      const bumped = TransactionBuilder.buildFeeBumpTransaction(Keypair.random(), '1000', inner, Networks.TESTNET)
        .toEnvelope()
        .toXdr('base64');
      const { fetchFn } = replay([
        health(10),
        eventsPage(
          [transferEvent(1, target.treasury, amount(9n), target.receiver), settleEvent(2, 'refunded', {})],
          1000,
        ),
        eventsPage([], 1000),
        transaction(bumped),
      ]);
      const [deposit] = (await scan(fetchFn, target)).deposits;
      expect(deposit?.chain.cctp).toMatchObject({ sender: BURNER, deliveredBy: payer });
      expect(deposit?.chain.settled).toEqual({ kind: 'refund', txHash: '2'.padStart(64, '0'), ...proof });
    });

    it('ignores a released_pq event, which the treasury never emits', async () => {
      const data = nativeToScVal(
        { amount: 9n, approver: Buffer.alloc(32, 7), nonce: NONCE, source_domain: 0, to: 'x' },
        {
          type: {
            amount: ['symbol', 'i128'],
            approver: ['symbol', 'bytes'],
            nonce: ['symbol', 'bytes'],
            source_domain: ['symbol', 'u32'],
            to: ['symbol', 'string'],
          },
        },
      );
      const [deposit] = await scanned([fromTreasury(2, 'released_pq', data)]);
      expect(deposit?.chain.settled).toBeUndefined();
    });

    it.each([false, true])('marks a credited deposit with its customer, nonce topic %s', async (inTopic) => {
      const [deposit] = await scanned([settleEvent(3, 'credited', { customer_id: 43n }, inTopic)]);
      expect(deposit?.chain.settled).toEqual({
        kind: 'credit',
        txHash: '3'.padStart(64, '0'),
        customerId: '43',
        ...proof,
      });
    });

    it.each([false, true])('marks a release, also one after a credit, nonce topic %s', async (inTopic) => {
      const [released] = await scanned([settleEvent(4, 'released', { customer_id: 43n }, inTopic)]);
      expect(released?.chain.settled).toEqual({
        kind: 'release',
        txHash: '4'.padStart(64, '0'),
        customerId: '43',
        ...onChain,
      });
      const [after] = await scanned([
        settleEvent(3, 'credited', { customer_id: 43n }, inTopic),
        settleEvent(4, 'released', { customer_id: 43n }, inTopic),
      ]);
      expect(after?.chain.settled).toEqual({
        kind: 'release',
        txHash: '4'.padStart(64, '0'),
        customerId: '43',
        creditTx: '3'.padStart(64, '0'),
        creditAt: 1_797_336_000,
        ...proof,
        ...onChain,
      });
    });

    it('keeps the address a release or a payout sent the money to', async () => {
      const [released] = await scanned([settleEvent(4, 'released', { customer_id: 43n, to: payer })]);
      expect(released?.chain.settled?.to).toBe(payer);
    });

    it('marks a plain deposit an approver paid out, by the transaction hash the event names', async () => {
      const paid = (deposit: Buffer) => ({
        ...settleEvent(2, 'paid_out', {}),
        value: nativeToScVal(
          { amount: 9n, approver: payer, to: payer, deposit },
          {
            type: {
              amount: ['symbol', 'i128'],
              approver: ['symbol', 'address'],
              to: ['symbol', 'address'],
              deposit: ['symbol', 'bytes'],
            },
          },
        ).toXdr('base64'),
      });
      const plain = async (event: unknown) => {
        const { fetchFn } = replay([
          health(10),
          eventsPage([transferEvent(1, target.treasury, amount(9n), payer), event], 1000),
          eventsPage([], 1000),
          transaction(envelope(receiveCall(message()))),
        ]);
        return (await scan(fetchFn, target)).deposits;
      };
      const [done] = await plain(paid(Buffer.from('1'.padStart(64, '0'), 'hex')));
      expect(done?.chain.settled).toEqual({ kind: 'payout', txHash: '2'.padStart(64, '0'), to: payer, ...proof });
      const [other] = await plain(paid(Buffer.alloc(32, 9)));
      expect(other?.chain.settled).toBeUndefined();
    });

    it('leaves an unmatched deposit unmarked when the settle names another arrival', async () => {
      const [deposit] = await scanned([settleEvent(2, 'refunded', { source_domain: 6n })]);
      expect(deposit?.chain.settled).toBeUndefined();
    });
  });

  describe('payments booked through pay', () => {
    const NONCE = Buffer.alloc(32, 0);
    NONCE[31] = 4;
    const NONCE_HEX = `0x${NONCE.toString('hex')}`;
    const muxed = nativeToScVal(
      { amount: 9n, to_muxed_id: 43n },
      { type: { amount: ['symbol', 'i128'], to_muxed_id: ['symbol', 'u64'] } },
    );
    const arrivalEvent = (
      index: number,
      fields: { source_domain: number; customer_id: bigint; amount: bigint },
      inTopic = false,
    ) => ({
      ...transferEvent(index, target.treasury, amount(0n)),
      contractId: target.receiver,
      txHash: '1'.padStart(64, '0'),
      topic: [nativeToScVal('arrival', { type: 'symbol' }), ...(inTopic ? [nativeToScVal(NONCE)] : [])].map((t) =>
        t.toXdr('base64'),
      ),
      value: nativeToScVal(
        { ...fields, ...(!inTopic && { nonce: NONCE }) },
        {
          type: {
            source_domain: ['symbol', 'u32'],
            nonce: ['symbol', 'bytes'],
            customer_id: ['symbol', 'u64'],
            amount: ['symbol', 'i128'],
          },
        },
      ).toXdr('base64'),
    });
    const scanned = async (events: unknown[], transfers = 1) => {
      const { fetchFn } = replay([
        health(10),
        eventsPage(events, 1000),
        eventsPage([], 1000),
        ...Array.from({ length: transfers }, () => transaction(envelope(plainCall))),
      ]);
      return (await scan(fetchFn, target)).deposits;
    };
    const paid = { source_domain: 27, customer_id: 43n, amount: 9n };

    it('keeps the domain and nonce of a cross-chain payment it does not look up', async () => {
      const events = [
        transferEvent(1, target.treasury, muxed, target.receiver),
        arrivalEvent(2, { ...paid, source_domain: 6 }),
      ];
      const { fetchFn } = replay([health(10), eventsPage(events, 1000), eventsPage([], 1000)]);
      const [deposit] = (await scan(fetchFn, { ...target, lookups: { first: '', max: 0 } })).deposits;
      expect(deposit).toMatchObject({ sourceChain: 6, sender: `unknown (arrived through ${target.receiver})` });
      expect(deposit?.chain.cctp).toEqual({ sourceDomain: 6, nonce: NONCE_HEX, sender: '' });
      expect(deposit?.chain.unread).toBeUndefined();
    });

    it.each([false, true])('lists a payment with the arrival it was booked under, nonce topic %s', async (inTopic) => {
      const events = [transferEvent(1, target.treasury, muxed, payer), arrivalEvent(2, paid, inTopic)];
      const [deposit] = await scanned(events);
      expect(deposit).toMatchObject({ sourceChain: 'stellar', sender: payer, amount: 9n, hookCustomerId: 43n });
      expect(deposit?.chain.cctp).toEqual({ sourceDomain: 27, nonce: NONCE_HEX, sender: payer });
    });

    it('pairs the arrival with the transfer of the pay, not an earlier plain transfer of the same size in the same transaction', async () => {
      const other = Keypair.fromRawEd25519Seed(Buffer.alloc(32, 8)).publicKey();
      const sameTx = (event: ReturnType<typeof transferEvent>) => ({ ...event, txHash: '1'.padStart(64, '0') });
      const [plain, pay] = await scanned([
        sameTx(transferEvent(1, target.treasury, muxed, other)),
        sameTx(transferEvent(2, target.treasury, muxed, payer)),
        arrivalEvent(3, paid),
      ]);
      expect(plain?.sender).toBe(other);
      expect(plain?.chain.cctp).toBeUndefined();
      expect(pay?.sender).toBe(payer);
      expect(pay?.chain.cctp).toEqual({ sourceDomain: 27, nonce: NONCE_HEX, sender: payer });
    });

    it('marks a booked payment the admin released, under its domain and nonce', async () => {
      const released = {
        ...arrivalEvent(3, paid),
        contractId: target.treasury,
        txHash: '3'.padStart(64, '0'),
        topic: [nativeToScVal('released', { type: 'symbol' }).toXdr('base64')],
        value: nativeToScVal(
          { amount: 9n, customer_id: 43n, nonce: NONCE, source_domain: 27 },
          {
            type: {
              amount: ['symbol', 'i128'],
              customer_id: ['symbol', 'u64'],
              nonce: ['symbol', 'bytes'],
              source_domain: ['symbol', 'u32'],
            },
          },
        ).toXdr('base64'),
      };
      const [deposit] = await scanned([
        transferEvent(1, target.treasury, muxed, payer),
        arrivalEvent(2, paid),
        released,
      ]);
      expect(deposit?.chain.settled).toEqual({
        kind: 'release',
        txHash: '3'.padStart(64, '0'),
        customerId: '43',
        at: 1_797_336_000,
        amount: 9n,
      });
    });

    it('books a plain transfer of the same size with no arrival event as an ordinary Stellar deposit', async () => {
      const [deposit] = await scanned([transferEvent(1, target.treasury, muxed, payer)]);
      expect(deposit?.chain.cctp).toBeUndefined();
    });

    it('ignores an arrival event of a CCTP domain', async () => {
      const [deposit] = await scanned([
        transferEvent(1, target.treasury, muxed, payer),
        arrivalEvent(2, { ...paid, source_domain: 6 }),
      ]);
      expect(deposit?.chain.cctp).toBeUndefined();
    });
  });

  it('gives no metadata to a message that is not a USDC burn from a TokenMessenger to our receiver', async () => {
    const forged: Record<string, Buffer> = {
      'a header sender that is not the TokenMessenger': burnMessage((m) => m.fill(0xa7, 44, 76)),
      'a recipient that is not the TokenMessengerMinter': burnMessage((m) => m.fill(0xa7, 76, 108)),
      'a mint recipient that is not our receiver': burnMessage((m) => m.fill(0xa7, 148 + 36, 148 + 68)),
      'a source domain the desk does not read': burnMessage((m) => m.writeUInt32BE(7, 4)),
      'a message too short to hold a burn body': Buffer.alloc(10),
    };
    for (const [name, message] of Object.entries(forged)) {
      const { fetchFn } = replay([
        health(10),
        eventsPage([transferEvent(1, target.treasury, amount(5n), target.receiver)], 1000),
        eventsPage([], 1000),
        transaction(envelope(receiveCall(message))),
      ]);
      const { deposits } = await scan(fetchFn, target);
      expect(deposits, name).toHaveLength(1);
      expect(deposits[0]?.sender, name).toContain('unknown');
      expect(deposits[0]?.chain.cctp, name).toBeUndefined();
    }
  });

  it('gives no metadata to a sweep wrapped in a foreign contract call, even with a genuine burn message', async () => {
    const message = nativeToScVal(burnMessage(), { type: 'bytes' });
    const wrappers = [
      new Contract(contractId(9)).call('receive', message),
      new Contract(contractId(9)).call(
        'receive_message',
        new Address(payer).toScVal(),
        message,
        nativeToScVal(Buffer.alloc(1), { type: 'bytes' }),
      ),
      new Contract(target.receiver).call('sweep'),
    ];
    for (const op of wrappers) {
      const { fetchFn } = replay([
        health(10),
        eventsPage([transferEvent(1, target.treasury, amount(5n), target.receiver)], 1000),
        eventsPage([], 1000),
        transaction(envelope(op)),
      ]);
      const { deposits } = await scan(fetchFn, target);
      expect(deposits).toHaveLength(1);
      expect(deposits[0]?.sender).toContain('unknown');
      expect(isValidSender(deposits[0]?.sourceChain ?? 'stellar', deposits[0]?.sender ?? '')).toBe(false);
      expect(deposits[0]?.chain.cctp).toBeUndefined();
    }
  });

  it('gives no metadata to a transfer the receive did not make into the treasury, and keeps going on a message that is not bytes', async () => {
    const elsewhere = transferEvent(1, contractId(8), amount(5n), target.receiver);
    const cases = [
      { event: elsewhere, op: receiveCall(burnMessage()) },
      { event: transferEvent(2, target.treasury, amount(5n), payer), op: receiveCall(burnMessage()) },
      {
        event: transferEvent(3, target.treasury, amount(5n), target.receiver),
        op: new Contract(target.receiver).call('receive', nativeToScVal(5, { type: 'u32' })),
      },
      {
        event: transferEvent(4, target.treasury, amount(5n), target.receiver),
        op: new Contract(target.receiver).call('receive'),
      },
    ];
    for (const { event, op } of cases) {
      const { fetchFn } = replay([
        health(10),
        eventsPage([event], 1000),
        eventsPage([], 1000),
        transaction(envelope(op)),
      ]);
      const { deposits } = await scan(fetchFn, target);
      expect(deposits).toHaveLength(1);
      expect(deposits[0]?.chain.cctp).toBeUndefined();
      expect(deposits[0]?.sourceChain).toBe('stellar');
    }
  });

  it('labels a CCTP mint straight to the treasury as a mint, never as a deposit from the message burner', async () => {
    const call = new Contract(contractId(7)).call(
      'receive_message',
      new Address(payer).toScVal(),
      nativeToScVal(burnMessage(), { type: 'bytes' }),
      nativeToScVal(Buffer.alloc(1), { type: 'bytes' }),
    );
    const mint = {
      ...transferEvent(1, target.treasury, amount(9n)),
      topic: [
        nativeToScVal('mint', { type: 'symbol' }),
        new Address(target.treasury).toScVal(),
        nativeToScVal(ASSET, { type: 'string' }),
      ].map((x) => x.toXdr('base64')),
    };
    const { fetchFn, calls } = replay([
      health(10),
      eventsPage([mint], 1000),
      eventsPage([], 1000),
      transaction(envelope(call)),
    ]);
    const { deposits } = await scan(fetchFn, target);
    expect(deposits).toEqual([
      expect.objectContaining({ sourceChain: 'stellar', sender: 'unknown (arrived through a mint)', amount: 9n }),
    ]);
    const filters = (calls[1]?.params as { filters: { topics: string[][] }[] }).filters;
    expect(filters[2]?.topics[0]).toEqual([
      nativeToScVal('mint', { type: 'symbol' }).toXdr('base64'),
      new Address(target.treasury).toScVal().toXdr('base64'),
      '*',
    ]);
  });

  it('asks for transfers into the treasury and from the receiver, and starts clear of the oldest ledger', async () => {
    const { fetchFn, calls } = replay([health(500), eventsPage([], 1000)]);
    const result = await scan(fetchFn, target);
    expect(result.fromLedger).toBe(600);
    const params = calls[1]?.params as {
      startLedger: number;
      filters: { contractIds: string[]; topics: string[][] }[];
    };
    expect(params.startLedger).toBe(600);
    expect(params.filters.map((f) => f.contractIds)).toEqual([
      [target.usdc],
      [target.usdc],
      [target.usdc],
      [target.treasury],
      [target.receiver],
    ]);
    expect(params.filters[0]?.topics[0]?.[2]).toBe(new Address(target.treasury).toScVal().toXdr('base64'));
    expect(params.filters[1]?.topics[0]?.[1]).toBe(new Address(target.receiver).toScVal().toXdr('base64'));
    const arrival = nativeToScVal('arrival', { type: 'symbol' }).toXdr('base64');
    expect(params.filters[4]?.topics).toEqual([[arrival], [arrival, '*']]);
  });

  it('honours a later --from-ledger and clamps an earlier one to what the RPC still holds', async () => {
    expect(
      (await scan(replay([health(10), eventsPage([], 1000)]).fetchFn, { ...target, fromLedger: 400 })).fromLedger,
    ).toBe(400);
    expect(
      (await scan(replay([health(500), eventsPage([], 1000)]).fetchFn, { ...target, fromLedger: 5 })).fromLedger,
    ).toBe(600);
  });

  it('says which ledger was asked for when the RPC no longer holds it, and nothing when it did', async () => {
    expect(
      (await scan(replay([health(500), eventsPage([], 1000)]).fetchFn, { ...target, fromLedger: 5 })).movedFrom,
    ).toBe(5);
    expect(
      (await scan(replay([health(10), eventsPage([], 1000)]).fetchFn, { ...target, fromLedger: 400 })).movedFrom,
    ).toBeUndefined();
    expect((await scan(replay([health(500), eventsPage([], 1000)]).fetchFn, target)).movedFrom).toBeUndefined();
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
  const answers = JSON.parse(
    readFileSync(new URL('../../test/fixtures/scan/rpc.json', import.meta.url), 'utf8'),
  ) as Recorded[];
  const recorded = answers.map((answer) => (answer.method === 'getHealth' ? health(995, 1000) : answer));
  const customers = parseCustomers(readFileSync(new URL('../../data/customers.json', import.meta.url), 'utf8'));
  const deployments = (
    JSON.parse(readFileSync(new URL('../../data/deployments.json', import.meta.url), 'utf8')) as {
      history: { usdc: string; treasury: { id: string }; receiver: { id: string } }[];
    }
  ).history[0] ?? { usdc: '', treasury: { id: '' }, receiver: { id: '' } };
  const real: ScanTarget = {
    rpcUrl: 'https://rpc.test',
    usdc: deployments.usdc,
    treasury: deployments.treasury.id,
    receiver: deployments.receiver.id,
  };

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
    expect(depositsJson(deposits)).toBe(
      readFileSync(new URL('../../test/fixtures/scan/deposits.json', import.meta.url), 'utf8'),
    );
  });

  it('writes the format recover reads, and the desk gives each real stray its reason', async () => {
    const { deposits } = await scan(replay(recorded).fetchFn, real);
    const parsed = parseDeposits(depositsJson(deposits));
    expect(parsed.map((d) => d.txHash)).toEqual(deposits.map((d) => d.txHash));
    const reasons = parsed.map((d) => {
      const verdict = classify(d, customers.customers, customers.treasury);
      return verdict.status === 'exception' ? verdict.reason : 'PAID';
    });
    expect(reasons).toEqual(
      expect.arrayContaining(['PAID', 'HOOK_MALFORMED', 'HOOK_RECIPIENT_INVALID', 'AMOUNT_DUST']),
    );
  });
});

describe('mergeDeposits', () => {
  const recorded = (eventId: string) => ({
    ...deposit({ txHash: eventId.padEnd(64, '0') }),
    chain: { network: 'testnet' as const, ledger: 50, eventId },
  });

  it('keeps a recorded deposit the RPC no longer holds and lets the live copy replace one both hold', () => {
    const live = { ...recorded('same'), amount: 7n };
    const merged = mergeDeposits([recorded('old'), recorded('same')], [live]);
    expect(merged.map((d) => d.chain?.eventId)).toEqual(['old', 'same']);
    expect(merged[1]?.amount).toBe(7n);
  });

  it('takes the transfer fee from the live copy of a deposit recorded without one', () => {
    expect(mergeDeposits([recorded('same')], [{ ...recorded('same'), fee: 2000n }])).toEqual([
      { ...recorded('same'), fee: 2000n },
    ]);
  });
});
