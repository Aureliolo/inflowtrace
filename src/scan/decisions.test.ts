import { Address, Keypair, StrKey, nativeToScVal, xdr } from '@stellar/stellar-sdk';
import { beforeEach, describe, expect, it } from 'vitest';
import { deposit } from '../recovery/fixtures.ts';
import type { Settled } from '../recovery/types.ts';
import { resolvedCsv } from '../web/payments.ts';
import { straysCsv } from '../web/stray-rows.ts';
import { config, stray } from '../web/testing.ts';
import { afterCredit, depositsJson, depositsFrom, type RawEvent } from './scan.ts';
import { parseDeposits } from '../recovery/load.ts';
import type { Deposit } from '../recovery/types.ts';
import { approvalEvents } from '../webhook/events.ts';
import { withDecisions } from './decisions.ts';
import { readPersistent } from './entries.ts';
import type { RpcFetch } from './rpc.ts';

const treasury = StrKey.encodeContract(Buffer.alloc(32, 2));
const receiver = StrKey.encodeContract(Buffer.alloc(32, 3));
const usdc = StrKey.encodeContract(Buffer.alloc(32, 1));
const [ann, ben] = [8, 9].map((byte) => Keypair.fromRawEd25519Seed(Buffer.alloc(32, byte)).publicKey()) as [
  string,
  string,
];
const keyId = Buffer.alloc(32, 5);
const nonce = Buffer.alloc(32, 7);
const txHash = 'a'.repeat(64);

const sym = (name: string): xdr.ScVal => xdr.ScVal.scvSymbol(name);
const u32 = (n: number): xdr.ScVal => xdr.ScVal.scvU32(n);
const bytes = (b: Buffer): xdr.ScVal => xdr.ScVal.scvBytes(b);
const address = (a: string): xdr.ScVal => new Address(a).toScVal();
const stellar = (a: string): xdr.ScVal => xdr.ScVal.scvVec([sym('Stellar'), address(a)]);
const pq = xdr.ScVal.scvVec([sym('Pq'), bytes(keyId)]);
const credit = (id: number): xdr.ScVal => xdr.ScVal.scvVec([sym('Credit'), nativeToScVal(id, { type: 'u64' })]);
const map = (fields: Record<string, xdr.ScVal>): xdr.ScVal =>
  xdr.ScVal.scvMap(
    Object.entries(fields)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([key, val]) => new xdr.ScMapEntry({ key: sym(key), val })),
  );

const IDENTIFIES: Record<string, string> = {
  proposed: 'nonce',
  refunded: 'nonce',
  credited: 'nonce',
  released: 'nonce',
  paid_out: 'deposit',
  payout_proposed: 'deposit',
  approver_added: 'approver',
  approver_removed: 'approver',
};

let count = 0;
let inTopic = false;
function event(name: string, data: Record<string, xdr.ScVal>, ledger: number): RawEvent {
  count += 1;
  const field = inTopic ? IDENTIFIES[name] : undefined;
  const { [field ?? '']: id, ...rest } = data;
  return {
    id: String(count).padStart(19, '0'),
    contractId: treasury,
    ledger,
    ledgerClosedAt: '2026-12-20T12:00:00Z',
    txHash: 'b'.repeat(64),
    topic: [sym(name), ...(id ? [id] : [])].map((t) => t.toXdr('base64')),
    value: map(rest).toXdr('base64'),
  };
}

const arrival: RawEvent = {
  ...event('transfer', {}, 100),
  contractId: usdc,
  txHash,
  topic: [sym('transfer'), address(ann), address(treasury), nativeToScVal('USDC:GISSUER')].map((t) =>
    t.toXdr('base64'),
  ),
  value: nativeToScVal(20_000_000n, { type: 'i128' }).toXdr('base64'),
};
const proposed = (approver: xdr.ScVal, customer: number, ledger: number): RawEvent =>
  event(
    'payout_proposed',
    {
      deposit: bytes(Buffer.from(txHash, 'hex')),
      amount: nativeToScVal(BigInt(customer), { type: 'i128' }),
      to: address(ben),
      approver,
    },
    ledger,
  );
const arrivalProposed = (approver: xdr.ScVal, customer: number, ledger: number): RawEvent =>
  event(
    'proposed',
    { source_domain: u32(6), nonce: bytes(nonce), amount: u32(1), choice: credit(customer), approver },
    ledger,
  );

const read = (events: RawEvent[]) =>
  depositsFrom(events, { treasury, receiver }, () => Promise.resolve({ memo: null, message: undefined, source: '' }));

describe.each([
  ['in the data', false],
  ['in a topic', true],
])('decisions from events with the identifying field %s', (_, topical) => {
  beforeEach(() => {
    inTopic = topical;
  });

  it('counts a repeat once, lets a later choice replace an earlier one and keeps the kind of approver', async () => {
    const { decisions } = await read([
      arrivalProposed(stellar(ann), 7, 101),
      arrivalProposed(stellar(ann), 7, 102),
      arrivalProposed(pq, 7, 103),
      arrivalProposed(pq, 43, 104),
    ]);
    expect(decisions.get(`6:0x${nonce.toString('hex')}`)).toEqual([
      {
        approver: { kind: 'stellar', id: ann },
        choice: { kind: 'credit', customerId: '7' },
        ledger: 102,
        at: 1797768000,
        began: 101,
      },
      {
        approver: { kind: 'pq', id: keyId.toString('hex') },
        choice: { kind: 'credit', customerId: '43' },
        ledger: 104,
        at: 1797768000,
      },
    ]);
  });

  it('names the first approver of a settled deposit', async () => {
    const settled = event(
      'refunded',
      {
        source_domain: u32(6),
        nonce: bytes(nonce),
        amount: nativeToScVal(1, { type: 'i128' }),
        approver: address(ben),
      },
      102,
    );
    const choice = xdr.ScVal.scvVec([sym('Refund'), bytes(Buffer.alloc(32, 4))]);
    const first = event(
      'proposed',
      { source_domain: u32(6), nonce: bytes(nonce), amount: u32(1), choice, approver: stellar(ann) },
      101,
    );
    const { settlements } = await read([first, settled]);
    expect(settlements.get(`6:0x${nonce.toString('hex')}`)).toMatchObject({ approver: ben, firstApprover: ann });
    const held = deposit({
      txHash,
      chain: { network: 'testnet', ledger: 100, eventId: 'e', settled: { kind: 'refund', txHash, firstApprover: ann } },
    });
    expect(parseDeposits(depositsJson([held]))[0]?.chain?.settled?.firstApprover).toBe(ann);
  });

  it('keeps the first approver of a credit after the deposit is released', async () => {
    const data = {
      source_domain: u32(6),
      nonce: bytes(nonce),
      amount: nativeToScVal(1, { type: 'i128' }),
      customer_id: nativeToScVal(43, { type: 'u64' }),
    };
    const { settlements } = await read([
      arrivalProposed(stellar(ann), 43, 101),
      event('credited', { ...data, approver: address(ben) }, 102),
      event('released', data, 103),
    ]);
    const settled = settlements.get(`6:0x${nonce.toString('hex')}`);
    expect(settled).toMatchObject({ kind: 'release', approver: ben, firstApprover: ann });
    const item = stray({}, settled);
    const exports = [
      resolvedCsv([item], config.treasury, config.customers, [{ publicKey: ann, name: 'Ann' }], [item]),
      straysCsv([item], config.treasury, config.customers, [], []),
    ];
    for (const csv of exports) expect(csv).toContain(`${ann} and ${ben}`);
    expect(exports[0]).toMatch(/,,Ann$/m);
    const recorded: Settled = { kind: 'credit', txHash, approver: ben, firstApprover: ann };
    expect(afterCredit(recorded, { kind: 'release', txHash })).toMatchObject({ firstApprover: ann });
  });

  it('keeps the webhook id of a repeated choice and gives a changed one a new id', async () => {
    const idAfter = async (...customers: number[]) => {
      const { decisions } = await read(customers.map((c, i) => arrivalProposed(stellar(ann), c, 101 + i)));
      return approvalEvents([...decisions.values()].flat(), 0, {}, {}, 'k')[0]?.id;
    };
    const first = await idAfter(7);
    expect(await idAfter(7, 7, 7)).toBe(first);
    expect(await idAfter(7, 43, 7)).not.toBe(first);
  });

  it('puts the decisions on the open deposit they are about', async () => {
    const { deposits } = await read([arrival, proposed(address(ann), 5, 101)]);
    expect(deposits[0]?.decisions?.map((d) => d.choice)).toEqual([{ kind: 'payout', amount: 5n, to: ben }]);
    expect(parseDeposits(depositsJson(deposits))[0]?.decisions).toEqual(deposits[0]?.decisions);
  });

  it('drops a decision of an approver who was removed or listed again after it', async () => {
    for (const name of ['approver_removed', 'approver_added']) {
      const { deposits } = await read([
        arrival,
        proposed(address(ann), 5, 101),
        event(name, { approver: stellar(ann) }, 102),
      ]);
      expect(deposits[0]).not.toHaveProperty('decisions');
    }
  });

  it('gives a settled deposit no decisions', async () => {
    const paid = event(
      'paid_out',
      {
        deposit: bytes(Buffer.from(txHash, 'hex')),
        amount: nativeToScVal(5n, { type: 'i128' }),
        approver: address(ben),
      },
      102,
    );
    const { deposits } = await read([arrival, proposed(address(ann), 5, 101), paid]);
    expect(deposits[0]).not.toHaveProperty('decisions');
  });
});

const ledgerKey = (key: xdr.ScVal): string =>
  xdr.LedgerKey.contractData(
    new xdr.LedgerKeyContractData({
      contract: new Address(treasury).toScAddress(),
      key,
      durability: xdr.ContractDataDurability.persistent,
    }),
  ).toXdr('base64');

function holding(held: [xdr.ScVal, xdr.ScVal][]): RpcFetch {
  const entries = new Map(
    held.map(([key, val]) => [
      ledgerKey(key),
      xdr.LedgerEntryData.contractData(
        new xdr.ContractDataEntry({
          ext: xdr.ExtensionPoint.v0(),
          contract: new Address(treasury).toScAddress(),
          key,
          durability: xdr.ContractDataDurability.persistent,
          val,
        }),
      ).toXdr('base64'),
    ]),
  );
  return (_url, init) => {
    const { keys } = (JSON.parse(init.body) as { params: { keys: string[] } }).params;
    const found = keys.flatMap((key) => {
      const entry = entries.get(key);
      return entry ? [{ key, xdr: entry }] : [];
    });
    return Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve({ result: { entries: found } }) });
  };
}

const credit7 = { kind: 'credit' as const, customerId: '7' };

describe('entries the RPC holds', () => {
  const answering =
    (result: unknown): RpcFetch =>
    () =>
      Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve({ result }) });
  const read = (fetchFn: RpcFetch, keys = [u32(1)]) => readPersistent(fetchFn, 'https://rpc.test', treasury, keys);

  it('are asked for at most 200 at a time', async () => {
    const sizes: number[] = [];
    const counting: RpcFetch = (url, init) => {
      sizes.push((JSON.parse(init.body) as { params: { keys: string[] } }).params.keys.length);
      return answering({ entries: [] })(url, init);
    };
    const keys = Array.from({ length: 401 }, (_, i) => u32(i));
    expect(await read(counting, keys)).toHaveLength(401);
    expect(sizes).toEqual([200, 200, 1]);
  });

  it('are not nothing when the answer is malformed', async () => {
    for (const result of [undefined, null, {}, { entries: 'none' }])
      await expect(read(answering(result))).rejects.toThrow('not a list of entries');
    expect(await read(answering({ entries: null, latestLedger: 5 }))).toEqual([undefined]);
  });
});

describe('decisions the contract holds', () => {
  const nonceHex = `0x${nonce.toString('hex')}`;
  const open = deposit({
    txHash,
    chain: {
      network: 'testnet',
      ledger: 100,
      eventId: 'e',
      cctp: { sourceDomain: 6, nonce: nonceHex, sender: ann },
    },
  });
  const id = [u32(6), bytes(nonce)];
  const list: [xdr.ScVal, xdr.ScVal] = [
    xdr.ScVal.scvVec([sym('Decisions'), ...id]),
    xdr.ScVal.scvVec([
      map({ approver: stellar(ann), choice: credit(7), ledger: u32(101) }),
      map({ approver: pq, choice: credit(43), ledger: u32(105) }),
    ]),
  ];
  const listing = (since: number): xdr.ScVal => map({ limit: u32(1), since: u32(since) });
  const annListed = (since: number): [xdr.ScVal, xdr.ScVal] => [
    xdr.ScVal.scvVec([sym('Approver'), address(ann)]),
    listing(since),
  ];
  const keyListed: [xdr.ScVal, xdr.ScVal] = [xdr.ScVal.scvVec([sym('PqApprover'), bytes(keyId)]), listing(50)];
  const run = (held: [xdr.ScVal, xdr.ScVal][], from = open) =>
    withDecisions(holding(held), 'https://rpc.test', treasury, [from]).then(([d]) => d?.decisions);

  it('are the truth, with the time taken from the event', async () => {
    const known = {
      approver: { kind: 'stellar' as const, id: ann },
      choice: { kind: 'credit' as const, customerId: '7' },
    };
    const found = await run([list, annListed(100), keyListed], {
      ...open,
      decisions: [{ ...known, ledger: 101, at: 5 }],
    });
    expect(found).toEqual([
      { ...known, ledger: 101, at: 5 },
      {
        approver: { kind: 'pq', id: keyId.toString('hex') },
        choice: { kind: 'credit', customerId: '43' },
        ledger: 105,
      },
    ]);
  });

  it('leave out an approver who is not listed in an earlier ledger than the decision', async () => {
    const kinds = async (...held: [xdr.ScVal, xdr.ScVal][]) =>
      (await run([list, keyListed, ...held]))?.map((d) => d.approver.kind);
    expect(await kinds()).toEqual(['pq']);
    expect(await kinds(annListed(100))).toEqual(['stellar', 'pq']);
    expect(await kinds(annListed(101))).toEqual(['pq']);
    expect(await kinds(annListed(102))).toEqual(['pq']);
  });

  it('are dropped for a settled deposit', async () => {
    const settled: [xdr.ScVal, xdr.ScVal] = [xdr.ScVal.scvVec([sym('Settled'), ...id]), sym('Refunded')];
    expect(await run([list, settled, annListed(1), keyListed])).toBeUndefined();
  });

  it('leave a deposit as it was on a build that holds none', async () => {
    expect(await run([])).toBeUndefined();
  });

  const saved = {
    ...open,
    decisions: [{ approver: { kind: 'stellar' as const, id: ann }, choice: credit7, ledger: 101 }],
  };
  const reading = (fetchFn: RpcFetch, from: Deposit) =>
    withDecisions(fetchFn, 'https://rpc.test', treasury, [from]).then(([d]) => d);

  it('drop what was saved for a deposit that was settled since or whose approver was removed', async () => {
    const settledKey: [xdr.ScVal, xdr.ScVal] = [xdr.ScVal.scvVec([sym('Settled'), ...id]), sym('Refunded')];
    expect(await reading(holding([settledKey]), saved)).not.toHaveProperty('decisions');
    expect(await reading(holding([list]), saved)).not.toHaveProperty('decisions');
    const chain = { network: 'testnet' as const, ledger: 100, eventId: 'e' };
    const done = { ...saved, chain: { ...chain, settled: { kind: 'refund' as const, txHash: 'f' } } };
    expect(await reading(holding([]), done)).not.toHaveProperty('decisions');
  });

  it('say that approvals could not be read when a read fails, and keep what was known', async () => {
    const down: RpcFetch = () => Promise.resolve({ ok: false, status: 503, json: () => Promise.resolve({}) });
    const failed = await reading(down, saved);
    expect(failed).toMatchObject({ approvalsUnread: true, decisions: saved.decisions });
    const back = await reading(holding([]), { ...saved, approvalsUnread: true });
    expect(back).not.toHaveProperty('approvalsUnread');
  });

  it('are read for a plain transfer under its payout keys', async () => {
    const plain = deposit({ txHash, chain: { network: 'testnet', ledger: 100, eventId: 'e' } });
    const hash = bytes(Buffer.from(txHash, 'hex'));
    const payout = xdr.ScVal.scvVec([sym('Payout'), nativeToScVal(5n, { type: 'i128' }), address(ben)]);
    const held: [xdr.ScVal, xdr.ScVal][] = [
      [
        xdr.ScVal.scvVec([sym('PayoutDecisions'), hash]),
        xdr.ScVal.scvVec([map({ approver: stellar(ann), choice: payout, ledger: u32(101) })]),
      ],
      annListed(1),
    ];
    const one = (entries: [xdr.ScVal, xdr.ScVal][]) =>
      withDecisions(holding(entries), 'https://rpc.test', treasury, [plain]).then(([d]) => d?.decisions);
    expect((await one(held))?.map((d) => d.choice)).toEqual([{ kind: 'payout', amount: 5n, to: ben }]);
    expect(await one([...held, [xdr.ScVal.scvVec([sym('PaidOut'), hash]), sym('Paid')]])).toBeUndefined();
  });
});
