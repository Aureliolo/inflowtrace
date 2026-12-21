import { Address } from '@stellar/stellar-sdk';
import { describe, expect, it } from 'vitest';
import { pairOf, plan, type Call } from './attack.ts';
import { runAttack, type AttackIo } from './cli.ts';
import type { Deposit } from '../recovery/types.ts';

const id = (n: number): string => Address.contract(Buffer.alloc(32, n)).toString();
const nonce = (n: number): string => '0x' + n.toString(16).padStart(2, '0').repeat(32);
const sender = '0x9a1462A5d83306881beDd4ef96329d53fbdbEAa3';
const contract = (n: number) => ({ id: id(n), wasmHash: 'a', deployTx: 'b' });
const pair = (n: number, extra: object = {}) => ({ usdc: id(8), transmitter: id(7), treasury: contract(n), receiver: contract(n + 1), customerIds: ['7'], ...extra });
const deployments = { network: 'testnet', deployedAt: 'now', deployer: 'GBP5TNABPM56T6YJ4JMH4VDNC4GYE2PUGPWDOVQS4GIFFFNZVWD4ACPY', ...pair(1), sandbox: { network: 'testnet', deployedAt: 'now', deployer: 'x', ...pair(3), pqApprover: 'a'.repeat(64) } };

const deposit = (n: number, customer: bigint | null, settled?: 'refund' | 'credit'): Deposit =>
  ({ txHash: '', ledgerTime: 0, sourceChain: 0, sender, amount: 10_000_200n, asset: '', destination: '', memo: null, hookCustomerId: customer, chain: { network: 'testnet', ledger: 1, eventId: '', cctp: { sourceDomain: 0, nonce: nonce(n), sender }, ...(settled && { settled: { kind: settled, txHash: '' } }) } });

const files: Record<string, string> = {
  'deployments.json': JSON.stringify(deployments),
  'data/sandbox-approver.json': JSON.stringify({ publicKey: 'GAOSXZCL553AOUKGF2NLY6CFOHU5XGJSQ3BO5ENRCURPFB7GHKVELHZZ' }),
  'data/sandbox-pq-approver.json': JSON.stringify({ publicKey: 'ab', secret: 'cd' }),
};

const io = (error: (call: Call) => string | undefined, all: Deposit[] = []): AttackIo & { calls: Call[] } => {
  const calls: Call[] = [];
  return {
    calls,
    read: (path) => files[path] ?? '',
    root: (path) => path,
    deploymentsPath: 'deployments.json',
    rpcUrl: 'http://rpc.invalid',
    deposits: (_url, record) => Promise.resolve(record.treasury.id === id(1) ? all.filter((d) => d.chain?.cctp?.nonce !== nonce(5)) : all),
    simulate: () => (call) => {
      calls.push(call);
      return Promise.resolve({ error: error(call) });
    },
  };
};

const world = [deposit(1, 4242n), deposit(2, 7n), deposit(3, 99n, 'refund'), deposit(4, 99n, 'credit')];
describe('runAttack', () => {
  it('simulates every attack, prints one line each and exits 0 when all are refused as planned', async () => {
    const main = pairOf(world, { ...deployments, customerIds: ['7'] }, deployments.deployer);
    const planned = plan(main, pairOf(world, { ...deployments.sandbox }, deployments.deployer), { publicKey: 'ab', secret: 'cd' }, false).attacks;
    const answers = planned.map((a) => a.expect);
    const run = io(() => 'Error(Contract, #1)', world);
    const calls: Call[] = [];
    const answering: AttackIo = { ...run, simulate: () => (call) => { calls.push(call); return Promise.resolve({ error: answers[calls.length - 1] ?? undefined }); } };
    const { code, out } = await runAttack([], answering);
    expect(out).toContain('simulated only');
    expect(out).toContain('4 skipped');
    expect(out.split('\n').filter((line) => line.startsWith('refused'))).toHaveLength(planned.length);
    expect(code).toBe(0);
  });

  it('exits 1 and names the attack when one is accepted', async () => {
    const { code, out } = await runAttack([], io(() => undefined, world));
    expect(code).toBe(1);
    expect(out).toContain('accepted');
  });

  it('exits 1 when the record has no Test mode pair', async () => {
    const run = io(() => undefined, world);
    const { code, out } = await runAttack([], { ...run, read: (path) => (path === 'deployments.json' ? JSON.stringify({ ...deployments, sandbox: undefined }) : run.read(path)) });
    expect(code).toBe(1);
    expect(out).toContain('no Test mode pair');
  });

  it('exits 1 when the chain holds no open unmatched deposit to attack', async () => {
    const { code, out } = await runAttack([], io(() => undefined, [deposit(2, 7n)]));
    expect(code).toBe(1);
    expect(out).toContain('open unmatched deposit');
  });

  it('exits 2 for an unknown option', async () => {
    expect((await runAttack(['--wat'], io(() => undefined))).code).toBe(2);
  });
});
