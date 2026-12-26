import { Address, StrKey, nativeToScVal, xdr } from '@stellar/stellar-sdk';
import { describe, expect, it, vi } from 'vitest';
import type { RpcFetch } from '../scan/rpc.ts';
import type { WatchWiring } from '../watch/wiring.ts';
import { config, stray } from '../web/testing.ts';
import { SendLock } from './send-lock.ts';
import { STRAY_SCAN_LEDGERS } from './strays.ts';
import { memoryStorage } from './testing.ts';
import { deliverPending } from './webhooks.ts';
import { noting, traced, treasuryEvents, type Notes } from './treasury-events.ts';

const { receiver, treasury } = config.deployments;
const ASSET = 'USDC:GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5';
const NONCE = Buffer.alloc(32, 0x12);
const KEY = `0:0x${NONCE.toString('hex')}`;
const BURNER = '0x9eF2513068b57e791e193D9bB176216cA7182Fc6';
const BURN_TX = `0x${'b'.repeat(64)}`;
const tx = (n: number): string => String(n).padStart(64, '0');
const symbol = (name: string): xdr.ScVal => nativeToScVal(name, { type: 'symbol' });
const map = (entries: Record<string, xdr.ScVal>): xdr.ScVal =>
  xdr.ScVal.scvMap(Object.entries(entries).map(([key, val]) => new xdr.ScMapEntry({ key: symbol(key), val })));
const u32 = nativeToScVal(0, { type: 'u32' });
const amount = nativeToScVal(10_000_000n, { type: 'i128' });
const nonce = nativeToScVal(NONCE, { type: 'bytes' });

const event = (ledger: number, contractId: string, hash: string, topic: xdr.ScVal[], value: xdr.ScVal) => ({
  id: `${String(ledger).padStart(19, '0')}-${contractId}`,
  contractId,
  ledger,
  ledgerClosedAt: '2026-12-15T12:00:00Z',
  txHash: hash,
  topic: topic.map((t) => t.toXdr('base64')),
  value: value.toXdr('base64'),
});

function arrival(ledger: number, customerId?: bigint, id = NONCE) {
  const to = new Address(treasury.id).toScVal();
  const data =
    customerId === undefined ? amount : map({ amount, to_muxed_id: nativeToScVal(customerId, { type: 'u64' }) });
  const from = new Address(receiver.id).toScVal();
  return [
    event(ledger, config.deployments.usdc, tx(1), [symbol('transfer'), from, to, nativeToScVal(ASSET)], data),
    event(
      ledger,
      receiver.id,
      tx(1),
      [symbol('arrival')],
      map({
        amount,
        ...(customerId !== undefined && { customer_id: nativeToScVal(customerId, { type: 'u64' }) }),
        nonce: nativeToScVal(id, { type: 'bytes' }),
        source_domain: u32,
      }),
    ),
  ];
}

const settled = (ledger: number, name: string, hash: string) =>
  event(
    ledger,
    treasury.id,
    hash,
    [symbol(name)],
    map({
      amount,
      customer_id: nativeToScVal(7n, { type: 'u64' }),
      nonce,
      source_domain: u32,
      to: nativeToScVal(StrKey.encodeEd25519PublicKey(Buffer.alloc(32, 4))),
    }),
  );

const cursorAt = (ledger: number): string => `${String(BigInt(ledger) << 32n)}-0`;

function rpc(pages: unknown[][], latest = 1000) {
  const calls: { method: string; startLedger?: number | undefined }[] = [];
  const fetchFn: RpcFetch = (_url, init) => {
    const { method, params } = JSON.parse(init.body) as { method: string; params?: { startLedger: number } };
    calls.push({ method, startLedger: params?.startLedger });
    const result =
      method === 'getHealth'
        ? { latestLedger: latest }
        : { events: pages.shift() ?? [], cursor: cursorAt(latest), latestLedger: latest };
    return Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve({ result }) });
  };
  return { fetchFn, calls };
}

const memory = (): SendLock => new SendLock(memoryStorage());
const read = (notes: Notes, fetchFn: RpcFetch) => treasuryEvents(config, notes, fetchFn, 'https://rpc.test');
const started = async (): Promise<SendLock> => {
  const notes = memory();
  await read(notes, rpc([], 100).fetchFn);
  return notes;
};
const source = { treasury: treasury.id, network: 'testnet' };

describe('the main treasury events', () => {
  it('sends no history on the first run and starts from the ledger it first sees', async () => {
    const notes = memory();
    const first = rpc([arrival(50, 7n)], 100);
    expect(await read(notes, first.fetchFn)).toEqual([]);
    expect(first.calls).toEqual([{ method: 'getHealth' }]);
    const next = rpc([], 120);
    await read(notes, next.fetchFn);
    expect(next.calls).toEqual([{ method: 'getEvents', startLedger: 100 }]);
  });

  it('gives a matched payment its event with the treasury and network, in one call', async () => {
    const notes = await started();
    const { fetchFn, calls } = rpc([arrival(110, 7n)]);
    expect(await read(notes, fetchFn)).toMatchObject([
      { id: `deposit.credited:${KEY}`, data: { customerId: '7', amount: '1.00', ...source } },
    ]);
    expect(calls).toHaveLength(1);
  });

  it('carries the sender, source chain and source transaction of an unmatched payment it relayed', async () => {
    const notes = await started();
    await notes.remember(`origin:${KEY}`, JSON.stringify({ sender: BURNER, hookLength: 0, sourceTx: BURN_TX }));
    expect(await read(notes, rpc([arrival(110)]).fetchFn)).toMatchObject([
      {
        type: 'unmatched_deposit.received',
        data: { sender: BURNER, sourceChain: 'ethereum-sepolia', sourceTx: BURN_TX, ...source },
      },
    ]);
  });

  it('leaves out what it does not know about a payment someone else relayed', async () => {
    const [event] = await read(await started(), rpc([arrival(110)]).fetchFn);
    expect(event?.data).toMatchObject({ sourceChain: 'ethereum-sepolia' });
    expect(event?.data).not.toHaveProperty('sender');
    expect(event?.data).not.toHaveProperty('sourceTx');
  });

  it('gives a release that comes after the deposit left the window its own event', async () => {
    const notes = await started();
    await read(notes, rpc([arrival(110, 7n)]).fetchFn);
    expect(await read(notes, rpc([[settled(900, 'released', tx(2))]]).fetchFn)).toMatchObject([
      {
        id: `deposit.released:${KEY}`,
        data: { txHash: tx(1), settlementTx: tx(2), customerId: '7', amount: '1.00', ...source },
      },
    ]);
  });

  const approval = (ledger: number) =>
    event(
      ledger,
      treasury.id,
      tx(2),
      [symbol('proposed')],
      map({
        amount,
        approver: xdr.ScVal.scvVec([
          symbol('Stellar'),
          new Address(StrKey.encodeEd25519PublicKey(Buffer.alloc(32, 4))).toScVal(),
        ]),
        choice: xdr.ScVal.scvVec([symbol('Credit'), nativeToScVal(7n, { type: 'u64' })]),
        nonce,
        source_domain: u32,
      }),
    );

  it('sends an approval recorded after the deposit left the window, under the same id', async () => {
    const approver = StrKey.encodeEd25519PublicKey(Buffer.alloc(32, 4));
    const notes = await started();
    await read(notes, rpc([arrival(110)]).fetchFn);
    const [late, ...rest] = await read(notes, rpc([[approval(900)]]).fetchFn);
    expect(rest).toEqual([]);
    expect(late).toMatchObject({
      id: `deposit.approval_recorded:${KEY}:${approver}:credit:7:900`,
      data: { txHash: tx(1), amount: '1.00', choice: 'credit', customerId: '7', approver, ...source },
    });
    const together = await read(await started(), rpc([[...arrival(110), approval(900)]]).fetchFn);
    expect(together.map((e) => e.id)).toContain(late?.id);
  });

  it('sends a late payout approval of a plain transfer under the id the transfer had', async () => {
    const approver = StrKey.encodeEd25519PublicKey(Buffer.alloc(32, 4));
    const payer = new Address(approver).toScVal();
    const to = new Address(treasury.id).toScVal();
    const hash = tx(3);
    const transfer = event(
      110,
      config.deployments.usdc,
      hash,
      [symbol('transfer'), payer, to, nativeToScVal(ASSET)],
      amount,
    );
    const proposed = event(
      900,
      treasury.id,
      tx(2),
      [symbol('payout_proposed')],
      map({ amount, approver: payer, deposit: nativeToScVal(Buffer.from(hash, 'hex'), { type: 'bytes' }), to: payer }),
    );
    const notes = await started();
    await read(notes, rpc([[transfer]]).fetchFn);
    expect(await read(notes, rpc([[proposed]]).fetchFn)).toMatchObject([
      {
        id: `deposit.approval_recorded:${transfer.id}:${approver}:payout:1.00:${approver}:900`,
        data: { txHash: hash, amount: '1.00', sender: approver, sourceChain: 'stellar', payoutAmount: '1.00' },
      },
    ]);
  });

  it('names a refund of a deposit from before it started by the settlement', async () => {
    const notes = await started();
    await notes.remember(`origin:${KEY}`, JSON.stringify({ sender: BURNER, sourceTx: BURN_TX }));
    expect(await read(notes, rpc([[settled(900, 'refunded', tx(2))]]).fetchFn)).toMatchObject([
      {
        id: `unmatched_deposit.refunded:${KEY}`,
        data: { settlementTx: tx(2), sourceChain: 'ethereum-sepolia', sender: BURNER, sourceTx: BURN_TX },
      },
    ]);
  });

  it('writes nothing on a quiet run and moves its start once the window is full', async () => {
    const notes = await started();
    await read(notes, rpc([arrival(110, 7n)]).fetchFn);
    const write = vi.spyOn(notes, 'remember');
    await read(notes, rpc([arrival(110, 7n)], 200).fetchFn);
    expect(write).not.toHaveBeenCalled();
    const latest = 100 + STRAY_SCAN_LEDGERS + 721;
    for (const step of [2200, 3400, 4600]) await read(notes, rpc([], step).fetchFn);
    await read(notes, rpc([], latest).fetchFn);
    const next = rpc([], latest);
    await read(notes, next.fetchFn);
    expect(next.calls[0]?.startLedger).toBe(latest - STRAY_SCAN_LEDGERS);
  });
});

// Like the RPC: one call looks at a set number of ledgers at most and refuses a start it does not hold.
function ledgers(events: ReturnType<typeof arrival>, latest: number, oldest = 1, span = 10_000) {
  const starts: number[] = [];
  const chain = { latest, oldest, moves: 0 };
  const fetchFn: RpcFetch = (_url, init) => {
    const { method, params } = JSON.parse(init.body) as {
      method: string;
      params: { startLedger?: number; pagination: { cursor?: string } };
    };
    const answer = (body: object) => Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve(body) });
    if (method === 'getHealth') {
      const result = { latestLedger: chain.latest, oldestLedger: chain.oldest };
      chain.oldest += chain.moves;
      return answer({ result });
    }
    const { startLedger, pagination } = params;
    const from = startLedger ?? Number(BigInt(pagination.cursor?.split('-')[0] ?? 0) >> 32n) + 1;
    if (from < chain.oldest || from > chain.latest)
      return answer({ error: { message: 'startLedger must be within the ledger range' } });
    starts.push(from);
    const to = Math.min(from + span - 1, chain.latest);
    const found = events.filter((e) => e.ledger >= from && e.ledger <= to);
    return answer({ result: { events: found, cursor: cursorAt(to), latestLedger: chain.latest } });
  };
  return { fetchFn, starts, chain };
}

async function runTo(rpcs: ReturnType<typeof ledgers>, latest: number, run: () => Promise<unknown>) {
  while (rpcs.chain.latest < latest) {
    rpcs.chain.latest = Math.min(rpcs.chain.latest + 700, latest);
    await run();
  }
}

const paidAt = (ledger: number, n: number) => arrival(ledger, 7n, Buffer.alloc(32, n));
const paidId = (n: number): string => `deposit.credited:0:0x${Buffer.alloc(32, n).toString('hex')}`;

function delivering(notes: SendLock, fetchFn: RpcFetch) {
  const sent: string[] = [];
  const run = () =>
    deliverPending({
      events: () => read(notes, fetchFn),
      hooks: notes,
      targets: [
        {
          key: 'operator',
          secret: 'whsec_test',
          post: (body) => Promise.resolve(sent.push((JSON.parse(body) as { id: string }).id) > 0),
        },
      ],
      now: () => 0,
    });
  return { run, sent };
}

describe('catching up after a pause', () => {
  const gap = [paidAt(150, 1), paidAt(12_000, 2), paidAt(21_000, 3), paidAt(30_000, 4)].flat();
  const all = [1, 2, 3, 4].map(paidId);

  const logged = () => vi.spyOn(console, 'log').mockImplementation(() => undefined);

  it.each([10_000, 1000])('sends every event of 30,000 ledgers once and in order, %s a call', async (span) => {
    const log = logged();
    const rpcs = ledgers(gap, 30_100, 1, span);
    const { run, sent } = delivering(await started(), rpcs.fetchFn);
    for (let i = 0; i < 6; i += 1) {
      await run();
      rpcs.chain.latest += 12;
    }
    expect(sent).toEqual(all);
    log.mockRestore();
  });

  it('reads 14 pages a run, moves the start only as far as it has read and logs it', async () => {
    const log = logged();
    const notes = await started();
    const { fetchFn, starts } = ledgers(gap, 30_100, 1, 1000);
    await read(notes, fetchFn);
    expect(starts).toHaveLength(14);
    expect(log.mock.calls).toEqual([
      [
        'main treasury events: one run reads at most 14 pages, so any event before ledger 14099 that was not sent is lost.',
      ],
    ]);
    await read(notes, fetchFn);
    expect(starts[14]).toBe(14_099);
    log.mockRestore();
  });

  it('does not take a full page at the newest ledger for the end', async () => {
    const notes = await started();
    let pages = 0;
    const filler = event(110, config.deployments.usdc, tx(1), [symbol('other')], amount);
    const full = Array.from({ length: 10_000 }, () => filler);
    const fetchFn: RpcFetch = () => {
      pages += 1;
      const result = {
        events: pages === 1 ? full : [],
        cursor: `${cursorAt(1000)}${String(pages)}`,
        latestLedger: 1000,
      };
      return Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve({ result }) });
    };
    await read(notes, fetchFn);
    expect(pages).toBe(2);
  });

  it('loses nothing to a pause while the watch is young, and logs what the hold leaves unsent', async () => {
    const log = logged();
    const paid = Array.from({ length: 40 }, (_, i) => paidAt(300 + i, i + 1)).flat();
    const rpcs = ledgers(paid, 200);
    const notes = await started();
    const { run, sent } = delivering(notes, rpcs.fetchFn);
    await run();
    rpcs.chain.latest = 5100;
    for (let i = 0; i < 8; i += 1) {
      await run();
      rpcs.chain.latest += 12;
    }
    expect(sent).toHaveLength(40);
    expect(log).not.toHaveBeenCalled();
    await runTo(rpcs, 5100 + STRAY_SCAN_LEDGERS, run);
    expect(log).toHaveBeenCalledWith(
      `main treasury events: the catch-up is over, so any event before ledger ${String(rpcs.chain.latest - STRAY_SCAN_LEDGERS)} that was not sent is lost.`,
    );
    log.mockRestore();
  });

  it('makes a fixed number of storage calls however many payments it catches up', async () => {
    const lock = await started();
    let calls = 0;
    const counted =
      <A extends unknown[], R>(work: (...args: A) => R) =>
      (...args: A): R => {
        calls += 1;
        return work(...args);
      };
    const notes: Notes = {
      pending: counted((key) => lock.pending(key)),
      remember: counted((key, value) => lock.remember(key, value)),
      pendingAll: counted((keys) => lock.pendingAll(keys)),
      rememberAll: counted((entries) => lock.rememberAll(entries)),
    };
    const paid = Array.from({ length: 200 }, (_, i) => paidAt(300 + i, i + 1)).flat();
    expect(await read(notes, ledgers(paid, 1000).fetchFn)).toHaveLength(200);
    expect(calls).toBeLessThanOrEqual(6);
  });

  it('starts over when the chain is behind the watch', async () => {
    const notes = await started();
    const rpcs = ledgers(paidAt(60, 1), 50);
    expect(await read(notes, rpcs.fetchFn)).toEqual([]);
    rpcs.chain.latest = 80;
    expect((await read(notes, rpcs.fetchFn)).map((e) => e.id)).toEqual([paidId(1)]);
    expect(rpcs.starts).toEqual([50]);
  });

  it('fails on a range refusal the oldest ledger does not explain', async () => {
    const notes = await started();
    const fetchFn: RpcFetch = (_url, init) => {
      const { method } = JSON.parse(init.body) as { method: string };
      const body =
        method === 'getHealth'
          ? { result: { latestLedger: 1000, oldestLedger: 1 } }
          : { error: { message: 'startLedger must be within the ledger range' } };
      return Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve(body) });
    };
    await expect(read(notes, fetchFn)).rejects.toThrow('ledger range');
  });

  const watched = async (notes: SendLock): Promise<unknown> =>
    JSON.parse((await notes.pending(`watch:${treasury.id}`)) ?? '{}');

  it('holds what a pause held back after a catch-up of several runs', async () => {
    const log = logged();
    const notes = await started();
    const { fetchFn } = ledgers(gap, 30_100, 1, 1000);
    for (let i = 0; i < 3; i += 1) await read(notes, fetchFn);
    expect(await watched(notes)).toMatchObject({ until: 30_100 + STRAY_SCAN_LEDGERS });
    log.mockRestore();
  });

  it('counts a pause of 3000 ledgers', async () => {
    const notes = await started();
    await read(notes, ledgers([], 3100).fetchFn);
    expect(await watched(notes)).toMatchObject({ until: 3100 + STRAY_SCAN_LEDGERS });
  });

  it('takes a watch saved without a mark as no pause', async () => {
    const log = logged();
    const notes = await started();
    await notes.remember(`watch:${treasury.id}`, JSON.stringify({ from: 100, seen: 99 }));
    await read(notes, ledgers([], 5000).fetchFn);
    expect(await watched(notes)).toMatchObject({ mark: 5000 });
    expect(await watched(notes)).not.toHaveProperty('until');
    expect(log).not.toHaveBeenCalled();
    log.mockRestore();
  });

  it('holds what a pause held back on a watch saved without a mark', async () => {
    const notes = await started();
    await notes.remember(`watch:${treasury.id}`, JSON.stringify({ from: 100, seen: 99 }));
    await read(notes, ledgers([], 10_000).fetchFn);
    expect(await watched(notes)).toMatchObject({ until: 10_000 + STRAY_SCAN_LEDGERS });
  });

  it('keeps what the pause held back in the window for as long as usual', async () => {
    const notes = await started();
    const rpcs = ledgers(gap, 30_100);
    await read(notes, rpcs.fetchFn);
    const over = rpcs.chain.latest + STRAY_SCAN_LEDGERS;
    await runTo(rpcs, over - 1, () => read(notes, rpcs.fetchFn));
    expect((await read(notes, rpcs.fetchFn)).map((e) => e.id)).toEqual(all);
    await runTo(rpcs, over, () => read(notes, rpcs.fetchFn));
    expect(await read(notes, rpcs.fetchFn)).toEqual([]);
  });

  it('starts at the oldest ledger the RPC holds and logs the ledgers lost', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const notes = await started();
    const rpcs = ledgers([paidAt(150, 1), paidAt(60_000, 2)].flat(), 150_000, 50_000);
    rpcs.chain.moves = 1;
    expect((await read(notes, rpcs.fetchFn)).map((e) => e.id)).toEqual([paidId(2)]);
    expect(rpcs.starts[0]).toBe(50_100);
    expect(log.mock.calls).toEqual([
      [
        'main treasury events: the RPC no longer holds ledgers 100 to 50099, so any event in them that was not sent is lost.',
      ],
    ]);
    log.mockRestore();
  });
});

describe('several payments in one transaction', () => {
  const to = new Address(treasury.id).toScVal();
  const from = new Address(receiver.id).toScVal();
  const units = (n: bigint): xdr.ScVal => nativeToScVal(n, { type: 'i128' });
  const transfer = (n: number, value: bigint, customerId?: bigint) => ({
    ...event(
      110,
      config.deployments.usdc,
      tx(1),
      [symbol('transfer'), from, to, nativeToScVal(ASSET)],
      customerId === undefined
        ? units(value)
        : map({ amount: units(value), to_muxed_id: nativeToScVal(customerId, { type: 'u64' }) }),
    ),
    id: `t${String(n)}`,
  });
  const arrived = (n: number, value: bigint, customerId?: bigint) => ({
    ...event(
      110,
      receiver.id,
      tx(1),
      [symbol('arrival')],
      map({
        amount: units(value),
        customer_id: customerId === undefined ? xdr.ScVal.scvVoid() : nativeToScVal(customerId, { type: 'u64' }),
        nonce: nativeToScVal(Buffer.alloc(32, n), { type: 'bytes' }),
        source_domain: u32,
      }),
    ),
    id: `a${String(n)}`,
  });
  const nonceKey = (n: number): string => `0:0x${Buffer.alloc(32, n).toString('hex')}`;

  it('puts the nonce on what receive moved, not on a sweep before it', async () => {
    const events = await read(
      await started(),
      rpc([[transfer(1, 1n), transfer(2, 20_000_000n), arrived(5, 20_000_000n)]]).fetchFn,
    );
    expect(events.map((e) => [e.id, e.data['amount'], e.data['sourceChain']])).toEqual([
      ['unmatched_deposit.received:t1', '0.0000001', 'stellar'],
      [`unmatched_deposit.received:${nonceKey(5)}`, '2.00', 'ethereum-sepolia'],
    ]);
  });

  it('gives two payments two ids and refunds only the one refunded on chain', async () => {
    const refund = event(
      120,
      treasury.id,
      tx(9),
      [symbol('refunded')],
      map({
        amount: units(10_000_000n),
        nonce: nativeToScVal(Buffer.alloc(32, 6), { type: 'bytes' }),
        source_domain: u32,
      }),
    );
    const events = await read(
      await started(),
      rpc([
        [transfer(1, 20_000_000n), arrived(5, 20_000_000n), transfer(2, 10_000_000n), arrived(6, 10_000_000n), refund],
      ]).fetchFn,
    );
    expect(events.map((e) => e.id)).toEqual([
      `unmatched_deposit.received:${nonceKey(5)}`,
      `unmatched_deposit.received:${nonceKey(6)}`,
      `unmatched_deposit.refunded:${nonceKey(6)}`,
    ]);
  });

  it('gives two matched payments two ids', async () => {
    const events = await read(
      await started(),
      rpc([
        [
          transfer(1, 20_000_000n, 7n),
          arrived(5, 20_000_000n, 7n),
          transfer(2, 10_000_000n, 43n),
          arrived(6, 10_000_000n, 43n),
        ],
      ]).fetchFn,
    );
    expect(events.map((e) => e.id)).toEqual([`deposit.credited:${nonceKey(5)}`, `deposit.credited:${nonceKey(6)}`]);
  });
});

describe('noting where a relayed payment came from', () => {
  const message = Buffer.alloc(376);
  Buffer.from('0000000000000000000000008fe6b999dc680ccfdd5bf7eb0974218be2542daa', 'hex').copy(message, 44);
  Buffer.from(StrKey.decodeContract('CDNG7HXAPBWICI2E3AUBP3YZWZELJLYSB6F5CC7WLDTLTHVM74SLRTHP')).copy(message, 76);
  NONCE.copy(message, 12);
  Buffer.from(StrKey.decodeContract(receiver.id)).copy(message, 184);
  Buffer.from(BURNER.slice(2), 'hex').copy(message, 260);
  const attestation = { message: `0x${message.toString('hex')}`, attestation: '0x03' } as const;

  it('keeps the sender and source transaction of what the relayer delivers', async () => {
    const notes = memory();
    const wiring = noting<Pick<WatchWiring, 'attestOnce' | 'receiveClient'>>(
      {
        attestOnce: () => Promise.resolve({ attestations: [attestation], refused: 0 }),
        receiveClient: () => ({ receive: () => Promise.resolve({ hash: 'h', events: [] }) }),
      },
      notes,
      receiver.id,
    );
    await wiring.attestOnce('ethereum-sepolia', BURN_TX);
    await wiring.receiveClient().receive(Uint8Array.from(message), new Uint8Array());
    expect(JSON.parse((await notes.pending(`origin:${KEY}`)) ?? '')).toEqual({
      sender: BURNER,
      hookLength: 0,
      sourceTx: BURN_TX,
    });
  });

  it('writes the note once when the same message is received twice', async () => {
    const notes = memory();
    const write = vi.spyOn(notes, 'remember');
    const wiring = noting<Pick<WatchWiring, 'attestOnce' | 'receiveClient'>>(
      {
        attestOnce: () => Promise.resolve(undefined),
        receiveClient: () => ({ receive: () => Promise.resolve({ hash: 'h', events: [] }) }),
      },
      notes,
      receiver.id,
    );
    await wiring.receiveClient().receive(Uint8Array.from(message), new Uint8Array());
    await wiring.receiveClient().receive(Uint8Array.from(message), new Uint8Array());
    expect(write).toHaveBeenCalledOnce();
  });

  it('does not fail a receive when the note cannot be written', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const done = { hash: 'h', events: [] };
    const wiring = noting<Pick<WatchWiring, 'attestOnce' | 'receiveClient'>>(
      { attestOnce: () => Promise.resolve(undefined), receiveClient: () => ({ receive: () => Promise.resolve(done) }) },
      { pending: () => Promise.resolve(undefined), remember: () => Promise.reject(new TypeError('down')) },
      receiver.id,
    );
    await expect(wiring.receiveClient().receive(Uint8Array.from(message), new Uint8Array())).resolves.toBe(done);
    expect(log).toHaveBeenCalledWith('origin: TypeError');
    log.mockRestore();
  });

  it('keeps them when the confirmation of a receive fails', async () => {
    const notes = memory();
    const wiring = noting<Pick<WatchWiring, 'attestOnce' | 'receiveClient'>>(
      {
        attestOnce: () => Promise.resolve(undefined),
        receiveClient: () => ({ receive: () => Promise.reject(new Error('no confirmation')) }),
      },
      notes,
      receiver.id,
    );
    await expect(wiring.receiveClient().receive(Uint8Array.from(message), new Uint8Array())).rejects.toThrow(
      'no confirmation',
    );
    expect(await notes.pending(`origin:${KEY}`)).toContain(BURNER);
  });

  it('adds the source transaction to a Test mode unmatched deposit', async () => {
    const notes = memory();
    await notes.remember(`origin:${KEY}`, JSON.stringify({ sender: BURNER, sourceTx: BURN_TX }));
    const [item] = await traced([stray()], notes);
    expect(item?.deposit.chain?.cctp?.burnTx).toBe(BURN_TX);
  });
});
