import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it, vi } from 'vitest';
import { ARRIVAL_EVENTS, fakeLive } from '../live/fake.ts';
import { Keypair, StrKey, encodeMuxedContractAddress } from '@stellar/stellar-sdk';
import { parseCustomers, parseDeposits } from '../recovery/load.ts';
import { parseApprovers } from '../recovery/approve.ts';
import { demoApprovals, deskItems, depositOf, parseArrivals, tell } from '../desk/items.ts';
import { runDemo, type DemoIo } from './run.ts';

const fixtures = fileURLToPath(new URL('../../test/fixtures/demo', import.meta.url));
const customersPath = fileURLToPath(new URL('../../data/customers.json', import.meta.url));

function io(overrides: Partial<DemoIo> = {}): DemoIo {
  return {
    read: (path) => readFileSync(path, 'utf8'),
    write: vi.fn(),
    live: () => fakeLive(),
    fixtures,
    customers: customersPath,
    approvers,
    deployments: deploymentsPath,
    now: () => new Date('2026-12-15T12:00:00Z'),
    say: vi.fn(),
    ...overrides,
  };
}

const deployments = JSON.parse(
  readFileSync(fileURLToPath(new URL('../../data/deployments.json', import.meta.url)), 'utf8'),
) as { treasury: { id: string }; history: { deployedAt: string; treasury: { id: string } }[] };
const treasuries = [deployments.treasury.id, ...deployments.history.map((h) => h.treasury.id)];
const approvers = fileURLToPath(new URL('../../data/approvers.json', import.meta.url));
const deploymentsPath = fileURLToPath(new URL('../../data/deployments.json', import.meta.url));
const list = parseApprovers(readFileSync(approvers, 'utf8'));
const publicKey = list[0]?.publicKey ?? '';
const strayBlocks = (out: string): string[] =>
  out
    .split('\n')
    .reduce<string[]>(
      (blocks, line) =>
        line.startsWith('UNMATCHED')
          ? [...blocks, line]
          : blocks.length && line.startsWith(' ')
            ? [...blocks.slice(0, -1), `${blocks.at(-1) ?? ''}\n${line}`]
            : blocks,
      [],
    );

describe('demo replay', { timeout: 30_000 }, () => {
  it('tells who paid and which customer it reached, with the sender in checksum case', async () => {
    const { code, out } = await runDemo([], io());
    expect(code).toBe(0);
    expect(out).toContain('PAID  0x9a1462A5...dbEAa3 on Ethereum Sepolia sent 1.0000200 USDC.');
    expect(out).toContain('PAID  0x22791e2f...a7f57f on Ethereum Sepolia sent 1.0000200 USDC.');
    expect(out).toContain('It reached Bob GmbH (customer 7)');
    expect(out).toContain('It reached Alice Ltd (customer 43)');
    expect(out).not.toMatch(/0x9a1462a5/);
    expect(out).not.toMatch(/on stellar/);
  });

  it('shows each paid arrival of customer 43 at the address that w 43 prints for its own treasury, and nothing else', async () => {
    const { out } = await runDemo([], io());
    const w43 = (treasury: string | undefined): string => encodeMuxedContractAddress(treasury ?? '', '43');
    expect(out.match(/\(customer 43\) at (\w+)/g)).toEqual(
      Array(3).fill(`(customer 43) at ${w43(deployments.history.at(-1)?.treasury.id)}`),
    );
  });

  it('routes every hand-written stray and recorded arrival through the declared treasury', () => {
    const arrivals = parseArrivals(readFileSync(`${fixtures}/arrivals.json`, 'utf8')).map(depositOf);
    const strays = parseDeposits(readFileSync(`${fixtures}/strays.json`, 'utf8'));
    const throughContracts = [...arrivals, ...strays];
    expect(throughContracts.length).toBeGreaterThan(0);
    for (const d of throughContracts) {
      const raw = StrKey.isValidMuxedContract(d.destination)
        ? StrKey.encodeContract(Buffer.from(StrKey.decodeMuxedContract(d.destination).subarray(0, 32)))
        : d.destination;
      expect(treasuries).toContain(raw);
    }
  });

  it('cuts each burn and receive hash to its first and last 6 characters and keeps the full explorer link', async () => {
    const { out } = await runDemo([], io());
    const cut = (h: string): string => `${h.slice(0, 6)}...${h.slice(-6)}`;
    for (const a of parseArrivals(readFileSync(`${fixtures}/arrivals.json`, 'utf8'))) {
      expect(out).toContain(`${cut(a.burnTx)} https://sepolia.etherscan.io/tx/${a.burnTx}`);
      expect(out).toContain(`${cut(a.receiveTx)} https://stellar.expert/explorer/testnet/tx/${a.receiveTx}`);
      expect(out.split(a.receiveTx)).toHaveLength(2);
    }
  });

  it('prints the real strays before the hand-written examples', async () => {
    const { out } = await runDemo([], io());
    const strays = strayBlocks(out);
    const firstExample = strays.findIndex((b) => b.includes('Hand-written deposit, no chain record.'));
    expect(firstExample).toBeGreaterThan(0);
    expect(strays.slice(0, firstExample).some((b) => b.includes('Hand-written'))).toBe(false);
    expect(strays.slice(firstExample).every((b) => b.includes('Hand-written'))).toBe(true);
  });

  it('labels every deposit without a chain record as hand-written', async () => {
    const { out } = await runDemo([], io());
    const strays = strayBlocks(out);
    const handWritten = strays.filter((b) => b.includes('Hand-written deposit, no chain record.'));
    expect(handWritten).toHaveLength(4);
    expect(strays).toHaveLength(9);
  });

  it('shows the real deposit address arrival as a paid arrival for customer 43 with both hashes linked', async () => {
    const { out } = await runDemo([], io());
    const via = out
      .split('\n\n')
      .flatMap((p) => p.split(/\n(?=PAID|STRAY)/))
      .filter((b) => b.includes('via deposit address'));
    expect(via).toHaveLength(1);
    expect(via[0]).toMatch(/^PAID /);
    expect(via[0]).toContain('customer 43');
    expect(via[0]).toContain(
      'https://sepolia.etherscan.io/tx/0x60ee0b29da1beaa101ea44bad92b0a4a22b5aadbe5187bc95317b3950ba89a9f',
    );
    expect(via[0]).toContain(
      'https://stellar.expert/explorer/testnet/tx/8f7c3ea0e77328300ebce510bb52cc28de43b50d32f5a2e52ca01385a447a480',
    );
  });

  it('never credits a plain Stellar transfer, it holds it and shows the payout', async () => {
    const { out } = await runDemo([], io());
    const plain = strayBlocks(out).find((b) => b.includes('GBP5TNABPM...D4ACPY')) ?? '';
    expect(plain).toContain('Suggested decision: hold, not credited.');
    expect(plain).toContain('Done: paid out.');
    expect(plain).not.toContain('credit customer');
  });

  it('shows the on-chain refund and the on-chain credit as done, each with its explorer link', async () => {
    const { out } = await runDemo([], io());
    expect(out).toContain(
      'Refund sent back by the treasury on Stellar: 38b332...f1c171 https://stellar.expert/explorer/testnet/tx/38b3326095f44207eb6d29832b945bba24b8cb38e982a078d0a55c7bf2f1c171',
    );
    expect(out.match(/Refund sent back by the treasury/g)).toHaveLength(3);
    expect(out).toContain(
      'Refund receive on Ethereum Sepolia: 0xf434...fdd0c9 https://sepolia.etherscan.io/tx/0xf434049e4c350f4647d35483a5393230e2732e4c25a78c07225fb31c1dfdd0c9',
    );
    expect(out).toContain(
      'Credited funds released by the treasury on Stellar: 07b580...4ae9ea https://stellar.expert/explorer/testnet/tx/07b5805c64c0de46b7eadd7e44e82bd48b797f60479774d07a63d642a74ae9ea',
    );
    expect(out).toContain('Credited to customer 43 and released on chain in 07b580...4ae9ea.');
    expect(out).toContain('Done: refunded on chain.');
  });

  it('links the burn and the credit of the released stray', async () => {
    const { out } = await runDemo([], io());
    expect(out).toContain(
      'Sent from Ethereum Sepolia: 0xedf6...fb7a97 https://sepolia.etherscan.io/tx/0xedf6875c037832fe0f535acb47f6bdb2e6f7280a573ef99aa6c6eb8d5dfb7a97',
    );
    expect(out).toContain(
      'Credit settled by the treasury on Stellar: 4d0422...9cac75 https://stellar.expert/explorer/testnet/tx/4d0422292ad2041b6c32664688a3dedf1f9393163fdcedd544868c90729cac75',
    );
  });

  it("says when today's suggestion differs from the one the recorded decision followed", async () => {
    const { out } = await runDemo([], io());
    const credited = strayBlocks(out).find((b) => b.includes('0xa88a...0a28fa')) ?? '';
    expect(credited).toContain('Suggested decision: credit customer 43 (Alice Ltd).');
    expect(credited).toContain(
      'Decided on 2026-12-16: refund. Today the desk suggests credit customer 43 (Alice Ltd).',
    );
  });

  it('says nothing when a refund follows a needs review suggestion', async () => {
    const { out } = await runDemo([], io());
    const review = strayBlocks(out).find((b) => b.includes('0xcff3...a2b551')) ?? '';
    expect(review).toContain('Suggested decision: needs review');
    expect(review).not.toMatch(/overrode|Decided on/);
    expect(out).not.toContain('overrode');
  });

  it('says what each done card did, not always that the refund has run', async () => {
    const { out } = await runDemo([], io());
    expect(out).toContain('Done: released to GBP5TN...D4ACPY, booked for customer 43.');
  });

  it('holds a plain Stellar transfer whether or not the refund record exists', async () => {
    const { out } = await runDemo(
      [],
      io({ read: (path) => (path.endsWith('refunds.json') ? '{"refunds":[]}' : readFileSync(path, 'utf8')) }),
    );
    expect(strayBlocks(out).find((b) => b.includes('GBP5TNABPM...D4ACPY'))).toContain(
      'Suggested decision: hold, not credited.',
    );
    expect(out).toContain('3 refunds, 1 credit release and 1 unrecorded payout were executed on testnet');
  });

  it('counts a refund record the scan has not yet seen as settled', async () => {
    const unsettled = (path: string): string => {
      const text = readFileSync(path, 'utf8');
      if (!path.endsWith('strays.json')) return text;
      const rows = JSON.parse(text) as { txHash: string; chain?: { settled?: unknown } }[];
      for (const row of rows) if (row.txHash.startsWith('9d453868') && row.chain) delete row.chain.settled;
      return JSON.stringify(rows);
    };
    const { out } = await runDemo([], io({ read: unsettled }));
    expect(out).toContain('3 refunds, 1 credit release and 1 unrecorded payout were executed on testnet');
    const none = await runDemo(
      [],
      io({ read: (path) => (path.endsWith('refunds.json') ? '{"refunds":[]}' : unsettled(path)) }),
    );
    expect(none.out).toContain('2 refunds, 1 credit release and 1 unrecorded payout were executed on testnet');
  });

  it('sends a score below the threshold to review and shows two ranked owners', async () => {
    const { out } = await runDemo([], io());
    const ranked = strayBlocks(out).find((b) => b.includes('2. Dana BV (id 258), score 30')) ?? '';
    expect(ranked).toContain('1. Bob GmbH (id 7), score 50');
    expect(ranked).toContain('Suggested decision: needs review');
  });

  it('ranks a known sender whose hook id is one edit off at 90 and suggests the credit, since 60 is needed', async () => {
    const { out } = await runDemo([], io());
    const near = strayBlocks(out).find((b) => b.includes('0xa88a...0a28fa')) ?? '';
    expect(near).toContain('The payment named customer ID 443, which does not exist.');
    expect(near).toContain(
      '1. Alice Ltd (id 43), score 90: The same sender address was seen before for this customer. The recipient id 443 is one edit from the issued id 43.',
    );
    expect(near).toContain('Suggested decision: credit customer 43 (Alice Ltd).');
  });

  it('credits an unmatched deposit from a known sender to the customer it paid before when an open invoice also matches', async () => {
    const { out } = await runDemo([], io());
    const block = strayBlocks(out).find((b) => b.includes('0xedf6...fb7a97')) ?? '';
    expect(block).toContain(
      '1. Alice Ltd (id 43), score 80: The same sender address was seen before for this customer. The amount 1.100022 equals open invoice INV-4301.',
    );
    expect(block).toContain('Suggested decision: credit customer 43 (Alice Ltd).');
  });

  it('refunds an unmatched deposit from a never-seen sender with no owner candidate to its burner', async () => {
    const { out } = await runDemo([], io());
    const block = strayBlocks(out).find((b) => b.includes('0x8193...d2de45')) ?? '';
    expect(block).toContain('No likely owner.');
    expect(block).toContain('Suggested decision: refund to 0x9eF25130...182Fc6 on Ethereum Sepolia.');
  });

  it('credits only when the top score clears the threshold and leads', async () => {
    const { out } = await runDemo([], io());
    expect(out).toContain('1. Bob GmbH (id 7), score 65');
    expect(out).toContain('Suggested decision: credit customer 7 (Bob GmbH).');
    expect(out.match(/Suggested decision: credit/g)).toHaveLength(3);
    expect(out).not.toMatch(/Suggested decision: refund to GDKUEB62DF/);
  });

  it('states the score scale and threshold once, in words', async () => {
    const { out } = await runDemo([], io());
    expect(out.match(/Score scale:/g)).toHaveLength(1);
    expect(out).toContain('at least 60 and leads the second by at least 20');
  });

  it('says the desk only suggests, and that executing a decision is not built', async () => {
    const { out } = await runDemo([], io());
    expect(out).toContain('The desk only suggests decisions.');
    expect(out).toContain(
      '3 refunds, 1 credit release and 1 unrecorded payout were executed on testnet and are listed with their hashes.',
    );
    expect(out).not.toMatch(/signed record|Signed by|Decision:/);
  });

  it('records one approval by the demo key, the same every run, checked against the approvers list', async () => {
    const first = (await runDemo([], io())).out;
    const second = (await runDemo([], io())).out;
    expect(first).toContain(publicKey);
    expect(second).toBe(first);
    expect(
      first.match(
        /Approved by Demo approver \(demo key, testnet only\) \(GBTBUHPSMZ\.\.\.GIVAH3\) at 2026-12-15T12:00:00.000Z\. Signature valid\./g,
      ),
    ).toHaveLength(1);
    expect(first.match(/Approved by Demo approver/g)).toHaveLength(1);
    expect(first.match(/Not approved yet\./g)).toHaveLength(strayBlocks(first).length - 7);
    expect(first).not.toContain('does not match');
  });

  it('counts the approvals in its intro from the data, not from a fixed sentence', async () => {
    const all = (await runDemo([], io())).out;
    expect(all).toContain(`This run shows 6 approvals: 1 made with the demo approver key ${publicKey}`);
    expect(all).toContain('and 5 by other approvers.');
    expect(all.match(/ Approved by /g)).toHaveLength(1);
    const none = await runDemo(
      [],
      io({ read: (path) => (path.endsWith('refunds.json') ? '{"refunds":[]}' : readFileSync(path, 'utf8')) }),
    );
    expect(none.out).toContain('This run shows 3 approvals: 1 made with the demo approver key');
    expect(none.out).toContain('and 2 by other approvers.');
    expect(none.out.match(/ Approved by /g)).toHaveLength(1);
  });

  it('ends with one summary line that counts the deposits by state', async () => {
    const { out } = await runDemo([], io());
    expect(out.split('\n').at(-1)).toBe(
      'Summary: 5 paid arrivals. 9 unmatched deposits: 3 suggested, 1 approved, 5 done.',
    );
  });

  it('prints the strays first, then the paid arrivals, and the same lines for every paid row', async () => {
    const { out } = await runDemo([], io());
    const rows = out
      .split('\n')
      .filter((l) => /^(PAID|UNMATCHED) /.test(l))
      .map((l) => l.split(' ')[0]);
    expect(rows.join(' ')).toMatch(/^(UNMATCHED )+(PAID ?)+$/);
    expect(out).not.toMatch(/^ {2}(Ledger|Event|CCTP nonce):/m);
  });

  it('opens on a deposit decided as suggested, and shows the one decided differently later', async () => {
    const blocks = strayBlocks((await runDemo([], io())).out);
    expect(blocks[0]).not.toContain('Decided on');
    expect(blocks.findIndex((b) => b.includes('Decided on'))).toBeGreaterThan(0);
  });

  it('says that the ranking depends on the paid arrivals it was given', async () => {
    const { out } = await runDemo([], io());
    expect(out).toContain(
      'Owners are ranked using the 5 paid arrivals read here as sender history. The same unmatched deposit can rank lower, and need review, when fewer paid arrivals are read.',
    );
  });

  it('never suggests a credit for a never-issued id on the sender alone', async () => {
    const { out } = await runDemo([], io());
    for (const block of strayBlocks(out).filter(
      (b) => b.includes('HOOK_RECIPIENT_INVALID') && !b.includes('open invoice') && !b.includes('one edit'),
    )) {
      expect(block).not.toContain('Suggested decision: credit');
    }
  });

  it('names the deployment of each card only when the deposits span more than one', async () => {
    const older = deployments.history.at(-1);
    if (!older) throw new Error('no older deployment');
    const short = (id: string): string => `${id.slice(0, 6)}...${id.slice(-6)}`;
    const one = (await runDemo([], io())).out;
    expect(one).not.toMatch(/deployment, treasury/);
    const strays = readFileSync(`${fixtures}/strays.json`, 'utf8');
    const first = (JSON.parse(strays) as { destination: string }[]).at(-1)?.destination ?? '';
    const both = (
      await runDemo(
        [],
        io({
          read: (path) =>
            path.endsWith('strays.json') ? strays.replace(first, deployments.treasury.id) : readFileSync(path, 'utf8'),
        }),
      )
    ).out;
    expect(both).toContain(
      `Older deployment, treasury ${short(older.treasury.id)}, deployed ${older.deployedAt.slice(0, 10)}.`,
    );
    expect(both).toContain(`Current deployment, treasury ${short(deployments.treasury.id)}.`);
  });

  it('shows a deposit the treasury paid out as a done stray even when its sender is a treasury account', () => {
    const customers = parseCustomers(readFileSync(customersPath, 'utf8'));
    const base = parseDeposits(readFileSync(`${fixtures}/strays.json`, 'utf8')).at(-1);
    if (!base) throw new Error('no stray fixture');
    const settled = {
      network: 'testnet' as const,
      ledger: 1,
      eventId: 'e',
      settled: { kind: 'payout' as const, txHash: 'a'.repeat(64) },
    };
    const own = (chain?: typeof settled): string[] =>
      deskItems({
        deposits: [{ ...base, ...(chain && { chain }) }],
        records: [],
        ...customers,
        treasury: { ...customers.treasury, ownAccounts: [base.sender] },
      }).map((i) => (i.status === 'stray' ? i.state : i.status));
    expect(own()).toEqual(['own']);
    expect(own(settled)).toEqual(['done']);
  });

  it('replays the same approval time whatever the clock says', async () => {
    const early = (await runDemo([], io({ now: () => new Date('2027-01-01T00:00:00Z') }))).out;
    const late = (await runDemo([], io({ now: () => new Date('2030-06-06T06:06:06Z') }))).out;
    expect(late).toBe(early);
    expect(early).toContain('at 2026-12-15T12:00:00.000Z. Signature valid.');
  });

  it('shows an unmatched deposit the treasury settled as refunded or credited on chain, with its transaction', () => {
    const customers = parseCustomers(readFileSync(customersPath, 'utf8'));
    const deposits = parseDeposits(readFileSync(`${fixtures}/strays.json`, 'utf8'));
    const strays = deskItems({ deposits, records: [], ...customers })
      .filter((i) => i.status === 'stray')
      .map((i) => i.deposit.txHash);
    const settledAs = (kind: 'refund' | 'credit' | 'release' | 'payout'): string =>
      tell({
        deposits: deposits.map((d) =>
          strays.includes(d.txHash)
            ? {
                ...d,
                chain: {
                  network: 'testnet' as const,
                  ledger: 1,
                  eventId: 'e',
                  settled: { kind, txHash: 'f'.repeat(64), customerId: '43' },
                },
              }
            : d,
        ),
        records: [],
        ...customers,
      });
    expect(settledAs('refund')).toContain(
      `Refunded on chain: the treasury sent it back to the payer in ffffff...ffffff.`,
    );
    expect(settledAs('credit')).toContain(`Matched by hand to customer 43 and settled on chain in ffffff...ffffff.`);
    expect(settledAs('release')).toContain(`Credited to customer 43 and released on chain in ffffff...ffffff.`);
    expect(settledAs('payout')).toContain(
      `Paid out on chain by an approver, since no arrival record held it, in ffffff...ffffff.`,
    );
    expect(settledAs('refund')).not.toContain('Not approved yet.');
  });

  it('records every arrival time as a number', () => {
    const times = (JSON.parse(readFileSync(`${fixtures}/arrivals.json`, 'utf8')) as { ledgerTime: unknown }[]).map(
      (a) => typeof a.ledgerTime,
    );
    expect(new Set(times)).toEqual(new Set(['number']));
  });

  it('marks an approval unlisted when its key is not on the approvers list', () => {
    const customers = parseCustomers(readFileSync(customersPath, 'utf8'));
    const deposits = parseDeposits(readFileSync(`${fixtures}/strays.json`, 'utf8'));
    const approvals = demoApprovals(
      deskItems({ deposits, records: [], ...customers }),
      customers.customers,
      Keypair.random(),
      new Date('2026-12-15T12:00:00Z'),
    );
    const story = tell({ deposits, records: [], ...customers, approvals, approvers: list });
    expect(story).toContain('Not approved. The record signed by unknown signer');
    expect(story).toContain('signed by a key not on the approvers list');
    expect(story).not.toContain('Signature valid');
  });

  it('shows the 2.00 USDC deposit that waits for its second approver', async () => {
    const { out } = await runDemo([], io());
    const block = strayBlocks(out).find((b) => b.includes('2.0000000 USDC')) ?? '';
    expect(block).toContain('Waiting for a second approver.');
    expect(block).toContain('Stellar address GBTBUHPSMZ...GIVAH3 chose a credit to customer 43 on 2026-12-');
    expect(block).not.toContain('Not approved yet.');
    expect(strayBlocks(out).filter((b) => b.includes('Waiting for a second approver.'))).toHaveLength(1);
  });

  it('has the replay counts the README and docs/deployment.md state', async () => {
    const strays = strayBlocks((await runDemo([], io())).out);
    const hand = strays.filter((b) => b.includes('Hand-written deposit, no chain record.')).length;
    const word = ['zero', 'one', 'two', 'three', 'four', 'five', 'six'];
    const read = (path: string) => readFileSync(new URL(path, import.meta.url), 'utf8');
    expect(read('../../README.md')).toContain(`and ${String(strays.length)} unmatched deposits.`);
    expect(read('../../README.md').toLowerCase()).toContain(`the ${word[hand] ?? ''} hand-written ones`);
    expect(read('../../docs/deployment.md')).toContain(`and ${word[hand] ?? ''} hand-written ones`);
  });

  it('exits 2 on an unknown flag', async () => {
    expect((await runDemo(['--nope'], io())).code).toBe(2);
  });

  it('exits 1 with the reason when a fixture cannot be read', async () => {
    const result = await runDemo(
      [],
      io({
        read: () => {
          throw new Error('missing');
        },
      }),
    );
    expect(result).toEqual({ code: 1, out: 'demo failed: missing' });
  });
});

describe('demo --live', { timeout: 30_000 }, () => {
  it('burns a guarded payment and a bypassed stray, relays both and saves the record', async () => {
    const live = fakeLive();
    const write = vi.fn();
    const say = vi.fn();
    const { code, out } = await runDemo(['--live', '--record', 'run.json'], io({ live: () => live, write, say }));
    expect(code).toBe(0);
    const burns = vi.mocked(live.sendBurn).mock.calls.map(([call]) => call.hookData);
    expect(burns).toEqual(['0x000000000000002b', '0xdeadbeef']);
    expect(say.mock.calls.flat().join('\n')).toContain('GUARD BYPASSED');
    expect(say.mock.calls.flat().join('\n')).toContain('HOOK_NOT_CUSTOMER_ID');
    expect(live.attest).toHaveBeenCalledTimes(2);
    const saved = JSON.parse(write.mock.calls[0]?.[1] as string) as { burnTx: string; events: string[] }[];
    expect(saved.map((a) => a.burnTx)).toEqual(['0x' + '1'.repeat(64), '0x' + '2'.repeat(64)]);
    expect(saved[0]?.events).toEqual(ARRIVAL_EVENTS);
    expect(out).toContain('Live testnet run.');
  });

  it('stops with the reason when a delivery does not complete', async () => {
    const live = fakeLive({
      receiveClient: () => ({ receive: () => Promise.reject(new Error('Error(Contract, #6908)')) }),
    });
    const result = await runDemo(['--live'], io({ live: () => live }));
    expect(result.code).toBe(1);
    expect(result.out).toContain('did not complete');
  });
});
