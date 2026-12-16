import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it, vi } from 'vitest';
import { ARRIVAL_EVENTS, fakeLive } from '../live/fake.ts';
import { Keypair, StrKey, encodeMuxedContractAddress } from '@stellar/stellar-sdk';
import { parseCustomers, parseDeposits } from '../recovery/load.ts';
import { parseApprovers } from '../recovery/approve.ts';
import { demoApprovals, deskItems, depositOf, parseArrivals, tell } from './demo.ts';
import { runDemo, type DemoIo } from './run.ts';

const fixtures = fileURLToPath(new URL('../../test/fixtures/demo', import.meta.url));

function io(overrides: Partial<DemoIo> = {}): DemoIo {
  return {
    read: (path) => readFileSync(path, 'utf8'),
    write: vi.fn(),
    live: () => fakeLive(),
    fixtures,
    approvers,
    deployments: deploymentsPath,
    now: () => new Date('2026-12-15T12:00:00Z'),
    say: vi.fn(),
    ...overrides,
  };
}

const deployments = JSON.parse(readFileSync(fileURLToPath(new URL('../../docs/deployments.json', import.meta.url)), 'utf8')) as { treasury: { id: string }; history: { deployedAt: string; treasury: { id: string } }[] };
const treasuries = [deployments.treasury.id, ...deployments.history.map((h) => h.treasury.id)];
const approvers = fileURLToPath(new URL('../../docs/approvers.json', import.meta.url));
const deploymentsPath = fileURLToPath(new URL('../../docs/deployments.json', import.meta.url));
const list = parseApprovers(readFileSync(approvers, 'utf8'));
const publicKey = list[0]?.publicKey ?? '';
const strayBlocks = (out: string): string[] => out.split('\n').reduce<string[]>((blocks, line) => (line.startsWith('STRAY') ? [...blocks, line] : blocks.length && line.startsWith(' ') ? [...blocks.slice(0, -1), `${blocks.at(-1) ?? ''}\n${line}`] : blocks), []);

describe('demo replay', { timeout: 30_000 }, () => {
  it('tells who paid and which customer it reached, with the sender in checksum case', async () => {
    const { code, out } = await runDemo([], io());
    expect(code).toBe(0);
    expect(out).toContain('PAID  0x9eF25130...182Fc6 on Ethereum Sepolia sent 1.0000200 USDC.');
    expect(out).toContain('It reached Alice Ltd (customer 43)');
    expect(out).not.toMatch(/0x9ef25130/);
    expect(out).not.toMatch(/on stellar/);
  });

  it('shows each paid arrival of customer 43 at the address that w 43 prints for its own treasury, and nothing else', async () => {
    const { out } = await runDemo([], io());
    const w43 = (treasury: string | undefined): string => encodeMuxedContractAddress(treasury ?? '', '43');
    expect(out.match(/\(customer 43\) at (\w+)/g)).toEqual(Array(2).fill(`(customer 43) at ${w43(deployments.treasury.id)}`));
  });

  it('routes every hand-written stray and recorded arrival through the declared treasury', () => {
    const arrivals = parseArrivals(readFileSync(`${fixtures}/arrivals.json`, 'utf8')).map(depositOf);
    const strays = parseDeposits(readFileSync(`${fixtures}/strays.json`, 'utf8'));
    const throughContracts = [...arrivals, ...strays];
    expect(throughContracts.length).toBeGreaterThan(0);
    for (const d of throughContracts) {
      const raw = StrKey.isValidMuxedContract(d.destination) ? StrKey.encodeContract(Buffer.from(StrKey.decodeMuxedContract(d.destination).subarray(0, 32))) : d.destination;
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

  it('labels every deposit without a chain record as hand-written', async () => {
    const { out } = await runDemo([], io());
    const strays = strayBlocks(out);
    const handWritten = strays.filter((b) => b.includes('Hand-written deposit, no chain record.'));
    expect(handWritten).toHaveLength(3);
    expect(strays).toHaveLength(7);
  });

  it('shows the real deposit address arrival as a paid arrival for customer 43 with both hashes linked', async () => {
    const { out } = await runDemo([], io());
    const via = out.split('\n\n').flatMap((p) => p.split(/\n(?=PAID|STRAY)/)).filter((b) => b.includes('via deposit address'));
    expect(via).toHaveLength(1);
    expect(via[0]).toMatch(/^PAID /);
    expect(via[0]).toContain('customer 43');
    expect(via[0]).toContain('https://sepolia.etherscan.io/tx/0x516528c805b28cbb7fd5605801ea94133406b3d50f9fd9f7be8110f90957e8b2');
    expect(via[0]).toContain('https://stellar.expert/explorer/testnet/tx/2838e00faeb1d4bca5d55e1f38193ec7e850dcf724b8f2f9904100254f3c268c');
  });

  it('never credits a held-back amount and holds it', async () => {
    const { out } = await runDemo([], io());
    const dust = strayBlocks(out).find((b) => b.includes('0x67db...807b76')) ?? '';
    expect(dust).toContain('reached customer 43');
    expect(dust).toContain('Approved decision: hold, not credited.');
    expect(dust).not.toContain('credit customer');
  });

  it('shows the on-chain refund and the on-chain credit as done, each with its explorer link', async () => {
    const { out } = await runDemo([], io());
    expect(out).toContain('Refund burned by the treasury on Stellar: 183a2c...c84054 https://stellar.expert/explorer/testnet/tx/183a2ca1ee8e30dce345214e9c3e6fa1c957b94ce5e014179afb1bd719c84054');
    expect(out.match(/Refund burned by the treasury/g)).toHaveLength(1);
    expect(out).toContain('Refund receive on Ethereum Sepolia: 0xd937...46f793 https://sepolia.etherscan.io/tx/0xd9373f90580278802a1fbb38522311b6926c1fd4a5755228a510786bee46f793');
    expect(out).toContain('Credited funds released by the treasury on Stellar: 1f1adc...303c3a https://stellar.expert/explorer/testnet/tx/1f1adcf54c5512a08c5f22fea873206f3137763f9c5682668ea1021b8b303c3a');
    expect(out).toContain('Credited to customer 43 and released on chain in 1f1adc...303c3a.');
    expect(out).toContain('Done: refunded on chain.');
  });

  it('links the burn and the credit of the released stray', async () => {
    const { out } = await runDemo([], io());
    expect(out).toContain('Burn on Ethereum Sepolia: 0x5d6d...22d765 https://sepolia.etherscan.io/tx/0x5d6d6df05e3ce4517cf0cc5f6c72ff75d8f773c60cd78fb74dc678085422d765');
    expect(out).toContain('Credit settled by the treasury on Stellar: 6c10fe...42bf91 https://stellar.expert/explorer/testnet/tx/6c10fedb85a18f8f04ef88bae7f923ca3b1e54aaae8d18b3125a8cdad242bf91');
  });

  it('says what each done card did, not always that the refund has run', async () => {
    const { out } = await runDemo([], io());
    expect(out).toContain('Done: released to the customer.');
  });

  it('holds a held-back amount whether or not the refund record exists', async () => {
    const { out } = await runDemo([], io({ read: (path) => (path.endsWith('refunds.json') ? '{"refunds":[]}' : readFileSync(path, 'utf8')) }));
    expect(strayBlocks(out).find((b) => b.includes('0x67db...807b76'))).toContain('Suggested decision: hold, not credited.');
    expect(out).toContain('1 refund, 2 credit releases and 1 unrecorded payout were executed on testnet');
  });

  it('counts a refund record the scan has not yet seen as settled', async () => {
    const unsettled = (path: string): string => {
      const text = readFileSync(path, 'utf8');
      if (!path.endsWith('strays.json')) return text;
      const rows = JSON.parse(text) as { txHash: string; chain?: { settled?: unknown } }[];
      for (const row of rows) if (row.txHash.startsWith('244ad49b') && row.chain) delete row.chain.settled;
      return JSON.stringify(rows);
    };
    const { out } = await runDemo([], io({ read: unsettled }));
    expect(out).toContain('1 refund, 2 credit releases and 1 unrecorded payout were executed on testnet');
    const none = await runDemo([], io({ read: (path) => (path.endsWith('refunds.json') ? '{"refunds":[]}' : unsettled(path)) }));
    expect(none.out).toContain('2 credit releases and 1 unrecorded payout were executed on testnet');
  });

  it('sends a score below the threshold to review and shows two ranked owners', async () => {
    const { out } = await runDemo([], io());
    const ranked = strayBlocks(out).find((b) => b.includes('2. Dana BV (id 258), score 30')) ?? '';
    expect(ranked).toContain('1. Bob GmbH (id 7), score 50');
    expect(ranked).toContain('Suggested decision: needs review');
    expect(strayBlocks(out).find((b) => b.includes('0x390d...3eb296'))).toContain('Suggested decision: needs review');
  });

  it('credits only when the top score clears the threshold and leads', async () => {
    const { out } = await runDemo([], io());
    expect(out).toContain('1. Bob GmbH (id 7), score 65');
    expect(out).toContain('Suggested decision: credit customer 7 (Bob GmbH).');
    expect(out.match(/Suggested decision: credit/g)).toHaveLength(1);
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
    expect(out).toContain('1 refund, 2 credit releases and 1 unrecorded payout were executed on testnet and are listed with their hashes.');
    expect(out).not.toMatch(/signed record|Signed by|Decision:/);
  });

  it('records one approval by the demo key, the same every run, checked against the approvers list', async () => {
    const first = (await runDemo([], io())).out;
    const second = (await runDemo([], io())).out;
    expect(first).toContain(publicKey);
    expect(second).toBe(first);
    expect(first.match(/Approved by Demo approver \(demo key, testnet only\) \(GBTBUHPSMZ\.\.\.GIVAH3\) at 2026-12-15T12:00:00.000Z\. Signature valid\./g)).toHaveLength(1);
    expect(first.match(/Approved by Demo approver/g)).toHaveLength(1);
    expect(first.match(/Not approved yet\./g)).toHaveLength(strayBlocks(first).length - 5);
    expect(first).not.toContain('does not match');
  });

  it('counts the approvals in its intro from the data, not from a fixed sentence', async () => {
    const all = (await runDemo([], io())).out;
    expect(all).toContain(`This run shows 4 approvals: 1 made with the demo approver key ${publicKey}`);
    expect(all).toContain('and 3 by other approvers.');
    expect(all.match(/ Approved by /g)).toHaveLength(2);
    const none = await runDemo([], io({ read: (path) => (path.endsWith('refunds.json') ? '{"refunds":[]}' : readFileSync(path, 'utf8')) }));
    expect(none.out).toContain('This run shows 3 approvals: 1 made with the demo approver key');
    expect(none.out).toContain('and 2 by other approvers.');
    expect(none.out.match(/ Approved by /g)).toHaveLength(2);
  });

  it('ends with one summary line that counts the deposits by state', async () => {
    const { out } = await runDemo([], io());
    expect(out.split('\n').at(-1)).toBe('Summary: 3 paid arrivals. 7 strays: 2 suggested, 2 approved, 3 done.');
  });

  it('says that the ranking depends on the paid arrivals it was given', async () => {
    const { out } = await runDemo([], io());
    expect(out).toContain('Owners are ranked using the 3 paid arrivals read here as sender history. The same stray can rank lower, and need review, when fewer paid arrivals are read.');
  });

  it('never suggests a credit for a never-issued id on the sender and a usual amount alone', async () => {
    const { out } = await runDemo([], io());
    for (const block of strayBlocks(out).filter((b) => b.includes('HOOK_RECIPIENT_INVALID'))) {
      expect(block).toContain('Suggested decision: needs review');
    }
  });

  it('names the deployment of each card only when the deposits span more than one', async () => {
    const older = deployments.history[0];
    if (!older) throw new Error('no older deployment');
    const short = (id: string): string => `${id.slice(0, 6)}...${id.slice(-6)}`;
    const one = (await runDemo([], io())).out;
    expect(one).not.toMatch(/deployment, treasury/);
    const strays = readFileSync(`${fixtures}/strays.json`, 'utf8');
    const first = (JSON.parse(strays) as { destination: string }[]).at(-1)?.destination ?? '';
    const both = (await runDemo([], io({ read: (path) => (path.endsWith('strays.json') ? strays.replace(first, older.treasury.id) : readFileSync(path, 'utf8')) }))).out;
    expect(both).toContain(`Older deployment, treasury ${short(older.treasury.id)}, deployed ${older.deployedAt.slice(0, 10)}.`);
    expect(both).toContain(`Current deployment, treasury ${short(deployments.treasury.id)}.`);
  });

  it('shows a deposit the treasury paid out as a done stray even when its sender is a treasury account', () => {
    const customers = parseCustomers(readFileSync(`${fixtures}/customers.json`, 'utf8'));
    const base = parseDeposits(readFileSync(`${fixtures}/strays.json`, 'utf8')).at(-1);
    if (!base) throw new Error('no stray fixture');
    const settled = { network: 'testnet' as const, ledger: 1, eventId: 'e', settled: { kind: 'payout' as const, txHash: 'a'.repeat(64) } };
    const own = (chain?: typeof settled): string[] => deskItems({ deposits: [{ ...base, ...(chain && { chain }) }], records: [], ...customers, treasury: { ...customers.treasury, ownAccounts: [base.sender] } }).map((i) => (i.status === 'stray' ? i.state : i.status));
    expect(own()).toEqual(['own']);
    expect(own(settled)).toEqual(['done']);
  });

  it('replays the same approval time whatever the clock says', async () => {
    const early = (await runDemo([], io({ now: () => new Date('2027-01-01T00:00:00Z') }))).out;
    const late = (await runDemo([], io({ now: () => new Date('2030-06-06T06:06:06Z') }))).out;
    expect(late).toBe(early);
    expect(early).toContain('at 2026-12-15T12:00:00.000Z. Signature valid.');
  });

  it('shows a stray the treasury settled as refunded or credited on chain, with its transaction', () => {
    const customers = parseCustomers(readFileSync(`${fixtures}/customers.json`, 'utf8'));
    const deposits = parseDeposits(readFileSync(`${fixtures}/strays.json`, 'utf8'));
    const strays = deskItems({ deposits, records: [], ...customers }).filter((i) => i.status === 'stray').map((i) => i.deposit.txHash);
    const settledAs = (kind: 'refund' | 'credit' | 'release' | 'payout'): string =>
      tell({ deposits: deposits.map((d) => (strays.includes(d.txHash) ? { ...d, chain: { network: 'testnet' as const, ledger: 1, eventId: 'e', settled: { kind, txHash: 'f'.repeat(64), customerId: '43' } } } : d)), records: [], ...customers });
    expect(settledAs('refund')).toContain(`Refunded on chain: the treasury burned it back to the payer in ffffff...ffffff.`);
    expect(settledAs('credit')).toContain(`Credited on chain to customer 43 in ffffff...ffffff.`);
    expect(settledAs('release')).toContain(`Credited to customer 43 and released on chain in ffffff...ffffff.`);
    expect(settledAs('payout')).toContain(`Paid out on chain by an approver, since no arrival record held it, in ffffff...ffffff.`);
    expect(settledAs('refund')).not.toContain('Not approved yet.');
  });

  it('records every arrival time as a number', () => {
    const times = (JSON.parse(readFileSync(`${fixtures}/arrivals.json`, 'utf8')) as { ledgerTime: unknown }[]).map((a) => typeof a.ledgerTime);
    expect(new Set(times)).toEqual(new Set(['number']));
  });

  it('marks an approval unlisted when its key is not on the approvers list', () => {
    const customers = parseCustomers(readFileSync(`${fixtures}/customers.json`, 'utf8'));
    const deposits = parseDeposits(readFileSync(`${fixtures}/strays.json`, 'utf8'));
    const approvals = demoApprovals(deskItems({ deposits, records: [], ...customers }), customers.customers, Keypair.random(), new Date('2026-12-15T12:00:00Z'));
    const story = tell({ deposits, records: [], ...customers, approvals, approvers: list });
    expect(story).toContain('Not approved. The record signed by unknown signer');
    expect(story).toContain('signed by a key not on the approvers list');
    expect(story).not.toContain('Signature valid');
  });

  it('exits 2 on an unknown flag', async () => {
    expect((await runDemo(['--nope'], io())).code).toBe(2);
  });

  it('exits 1 with the reason when a fixture cannot be read', async () => {
    const result = await runDemo([], io({ read: () => { throw new Error('missing'); } }));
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
    const live = fakeLive({ receiveClient: () => ({ receive: () => Promise.reject(new Error('Error(Contract, #6908)')) }) });
    const result = await runDemo(['--live'], io({ live: () => live }));
    expect(result.code).toBe(1);
    expect(result.out).toContain('did not complete');
  });
});
