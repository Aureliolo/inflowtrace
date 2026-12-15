import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it, vi } from 'vitest';
import { ARRIVAL_EVENTS, fakeLive } from '../live/fake.ts';
import { Keypair, StrKey, encodeMuxedContractAddress } from '@stellar/stellar-sdk';
import { parseCustomers, parseDeposits } from '../recovery/load.ts';
import { depositOf, parseArrivals, tell } from './demo.ts';
import { runDemo, type DemoIo } from './run.ts';

const fixtures = fileURLToPath(new URL('../../test/fixtures/demo', import.meta.url));

function io(overrides: Partial<DemoIo> = {}): DemoIo {
  return {
    read: (path) => readFileSync(path, 'utf8'),
    write: vi.fn(),
    live: () => fakeLive(),
    fixtures,
    now: () => new Date('2026-12-15T12:00:00Z'),
    say: vi.fn(),
    ...overrides,
  };
}

const deployments = JSON.parse(readFileSync(fileURLToPath(new URL('../../docs/deployments.json', import.meta.url)), 'utf8')) as { treasury: { id: string } };
const publicKey = (JSON.parse(readFileSync(`${fixtures}/demo-approver.public.json`, 'utf8')) as { publicKey: string }).publicKey;
const strayBlocks = (out: string): string[] => out.split('\n').reduce<string[]>((blocks, line) => (line.startsWith('STRAY') ? [...blocks, line] : blocks.length && line.startsWith(' ') ? [...blocks.slice(0, -1), `${blocks.at(-1) ?? ''}\n${line}`] : blocks), []);

describe('demo replay', { timeout: 30_000 }, () => {
  it('tells who paid and which customer it reached, with the sender in checksum case', async () => {
    const { code, out } = await runDemo([], io());
    expect(code).toBe(0);
    expect(out).toContain('PAID  0x9eF25130...182Fc6 on Ethereum Sepolia sent 1.0000000 USDC.');
    expect(out).toContain('It reached Alice Ltd (customer 43)');
    expect(out).not.toMatch(/0x9ef25130/);
    expect(out).not.toMatch(/on stellar/);
  });

  it('shows customer 43 at the one address that w 43 prints, and nothing from the old deployment', async () => {
    const { out } = await runDemo([], io());
    const w43 = encodeMuxedContractAddress(deployments.treasury.id, '43');
    expect(out.match(/\(customer 43\) at (\w+)/g)).toEqual([`(customer 43) at ${w43}`]);
    expect(out).not.toContain('2ad923b9');
    expect(out).not.toContain('WDHYX4EQ');
  });

  it('routes every hand-written stray and recorded arrival through the declared treasury', () => {
    const arrivals = parseArrivals(readFileSync(`${fixtures}/arrivals.json`, 'utf8')).map(depositOf);
    const strays = parseDeposits(readFileSync(`${fixtures}/strays.json`, 'utf8'));
    const throughContracts = [...arrivals, ...strays];
    expect(throughContracts.length).toBeGreaterThan(0);
    for (const d of throughContracts) {
      const raw = StrKey.isValidMuxedContract(d.destination) ? StrKey.encodeContract(Buffer.from(StrKey.decodeMuxedContract(d.destination).subarray(0, 32))) : d.destination;
      expect(raw).toBe(deployments.treasury.id);
    }
  });

  it('prints the full burn and receive hashes with explorer links for each real arrival', async () => {
    const { out } = await runDemo([], io());
    for (const a of parseArrivals(readFileSync(`${fixtures}/arrivals.json`, 'utf8'))) {
      expect(out).toContain(`${a.burnTx} https://sepolia.etherscan.io/tx/${a.burnTx}`);
      expect(out).toContain(`${a.receiveTx} https://stellar.expert/explorer/testnet/tx/${a.receiveTx}`);
    }
  });

  it('labels every deposit without a chain record as hand-written', async () => {
    const { out } = await runDemo([], io());
    const strays = strayBlocks(out);
    const handWritten = strays.filter((b) => b.startsWith('STRAY (hand-written)'));
    expect(handWritten).toHaveLength(5);
    for (const b of handWritten) expect(b).toContain('hand-written, no chain record');
    expect(strays.filter((b) => !b.startsWith('STRAY (hand-written)'))).toHaveLength(1);
  });

  it('never credits a held-back amount and holds it', async () => {
    const { out } = await runDemo([], io());
    const dust = strayBlocks(out).find((b) => b.includes('AMOUNT_DUST')) ?? '';
    expect(dust).toContain('Decision: hold, not credited.');
    expect(dust).not.toContain('credit customer');
  });

  it('sends a score below the threshold to review and shows two ranked owners', async () => {
    const { out } = await runDemo([], io());
    const ranked = strayBlocks(out).find((b) => b.includes('2. Dana BV (id 258), score 30')) ?? '';
    expect(ranked).toContain('1. Bob GmbH (id 7), score 50');
    expect(ranked).toContain('Decision: needs review');
    expect(strayBlocks(out).find((b) => b.includes('HOOK_RECIPIENT_INVALID'))).toContain('Decision: needs review');
  });

  it('credits only when the top score clears the threshold and leads', async () => {
    const { out } = await runDemo([], io());
    expect(out).toContain('1. Bob GmbH (id 7), score 65');
    expect(out).toContain('Decision: credit customer 7 (Bob GmbH).');
    expect(out).toContain('Decision: credit customer 43 (Alice Ltd).');
    expect(out.match(/Decision: credit/g)).toHaveLength(2);
    expect(out).toMatch(/Decision: refund to GDKUEB62DF\.\.\.UNUPKW on Stellar\./);
  });

  it('states the score scale and threshold once, in words', async () => {
    const { out } = await runDemo([], io());
    expect(out.match(/Score scale:/g)).toHaveLength(1);
    expect(out).toContain('at least 60 and leads the second by at least 20');
  });

  it('says the decision is a signed record and that executing it is not built', async () => {
    const { out } = await runDemo([], io());
    expect(out).toContain('signed record for the finance team');
    expect(out).toContain('Executing the refund or credit is not built.');
  });

  it('signs with the committed demo approver, the same every run, and checks against its public key', async () => {
    const first = (await runDemo([], io())).out;
    const second = (await runDemo([], io())).out;
    expect(first).toContain(publicKey);
    expect(second).toBe(first);
    expect(first.match(/Signature valid\./g)).toHaveLength(strayBlocks(first).length);
    expect(first).not.toContain('Signature INVALID');
  });

  it('marks a decision INVALID when it was signed by a key other than the committed one', () => {
    const customers = parseCustomers(readFileSync(`${fixtures}/customers.json`, 'utf8'));
    const deposits = parseDeposits(readFileSync(`${fixtures}/strays.json`, 'utf8'));
    const story = tell({ deposits, records: [], ...customers, signer: Keypair.random(), approver: publicKey, now: new Date('2026-12-15T12:00:00Z') });
    expect(story).toContain('Signature INVALID');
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
