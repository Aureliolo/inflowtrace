import { ml_dsa44 } from '@noble/post-quantum/ml-dsa.js';
import { Address, Networks, scValToNative } from '@stellar/stellar-sdk';
import { describe, expect, it } from 'vitest';
import type { Deposit } from '../recovery/types.ts';
import { approvalMessage } from '../refund/pq.ts';
import { failed, pairOf, plan, report, runAttacks, type Attack, type Held, type Pair, type PqKey } from './attack.ts';

const CONTRACT = (n: number): string => Address.contract(Buffer.alloc(32, n)).toString();
const NONCE = (n: number): string => '0x' + n.toString(16).padStart(2, '0').repeat(32);
const SENDER = '0x9a1462A5d83306881beDd4ef96329d53fbdbEAa3';
const record = { treasury: { id: CONTRACT(1), wasmHash: '', deployTx: '' }, receiver: { id: CONTRACT(2), wasmHash: '', deployTx: '' }, customerIds: ['7', '43'] };

const deposit = (n: number, amount: bigint, customer: bigint | null, settled?: 'refund' | 'credit' | 'payout', domain = 0): Deposit =>
  ({ txHash: '', ledgerTime: 0, sourceChain: 0, sender: SENDER, amount, asset: '', destination: '', memo: null, hookCustomerId: customer, chain: { network: 'testnet', ledger: 1, eventId: '', cctp: { sourceDomain: domain, nonce: NONCE(n), sender: SENDER }, ...(settled && { settled: { kind: settled, txHash: '' } }) } }) satisfies Deposit;

const held = (n: number): Held => ({ domain: 0, nonce: NONCE(n), amount: 10_000_200n, sender: SENDER });
const pair = (over: Partial<Pair>): Pair => ({ treasury: CONTRACT(1), receiver: CONTRACT(2), approver: CONTRACT(9), strays: [held(1)], paid: [held(2)], refunded: [held(3)], credited: [held(4)], ...over });
const seed = Buffer.alloc(32, 5).toString('hex');
const key: PqKey = { secret: seed, publicKey: Buffer.from(ml_dsa44.keygen(Buffer.from(seed, 'hex')).publicKey).toString('hex') };

describe('pairOf', () => {
  it('sorts deposits into unmatched, paid, refunded and credited', () => {
    const found = pairOf(
      [
        deposit(1, 10_000_200n, 4242n),
        deposit(2, 10_000_200n, 7n),
        deposit(3, 10_000_200n, 999n, 'refund'),
        deposit(4, 10_000_200n, 999n, 'credit'),
        deposit(5, 5n, 7n),
        deposit(6, 10_000_200n, null, 'payout'),
        deposit(7, 10_000_000n, 43n, undefined, 27),
      ],
      record,
      CONTRACT(9),
    );
    expect(found.strays.map((h) => h.nonce)).toEqual([NONCE(1), NONCE(5)]);
    expect(found.paid.map((h) => h.nonce)).toEqual([NONCE(2), NONCE(7)]);
    expect(found.refunded.map((h) => h.nonce)).toEqual([NONCE(3)]);
    expect(found.credited.map((h) => h.nonce)).toEqual([NONCE(4)]);
  });

  it('ignores a deposit with no CCTP record', () => {
    const plain: Deposit = { ...deposit(1, 1n, null), chain: { network: 'testnet', ledger: 1, eventId: '' } };
    expect(pairOf([plain], record, CONTRACT(9)).strays).toEqual([]);
  });
});

describe('plan', () => {
  it('names an invariant for every attack and covers each case', () => {
    const { attacks, skipped } = plan(pair({}), pair({ treasury: CONTRACT(3) }), key, true);
    expect(attacks.every((a) => /^(I|T)\d+$/u.test(a.invariant))).toBe(true);
    const names = attacks.map((a) => a.name).join('\n');
    for (const part of ['not a listed approver', 'replayed', 'already refunded', 'already credited', 'nobody issued', 'unrecorded balance', 'someone other than the receiver', 'never signed', 'another deposit', 'larger amount', 'another treasury', 'not listed']) expect(names).toContain(part);
    expect(skipped).toEqual([]);
  });

  it('aims the treasury attacks at the main pair and the replays at the Test mode pair', () => {
    const { attacks } = plan(pair({}), pair({ treasury: CONTRACT(3) }), key, true);
    const target = (name: string): string | undefined => attacks.find((a) => a.name.includes(name))?.call.contract;
    expect(target('not a listed approver')).toBe(CONTRACT(1));
    expect(target('replayed')).toBe(CONTRACT(3));
    expect(target('someone other than the receiver')).toBe(CONTRACT(1));
    expect(target('never signed')).toBe(CONTRACT(2));
  });

  it('simulates record_arrival with auth enforced and every other call with auth recorded', () => {
    const { attacks } = plan(pair({}), pair({ treasury: CONTRACT(3) }), key, true);
    expect(attacks.filter((a) => a.call.enforceAuth).map((a) => a.call.method)).toEqual(['record_arrival']);
  });

  it('gives the signed attacks a signature that fails only for the changed field', () => {
    const { attacks } = plan(pair({}), pair({ treasury: CONTRACT(3), strays: [held(1)] }), key, true);
    const signatureOf = (name: string): Uint8Array => {
      const arg = attacks.find((a) => a.name.includes(name))?.call.args[1];
      if (arg === undefined) throw new Error(name);
      return scValToNative(arg) as Uint8Array;
    };
    const control = signatureOf('as a control');
    const context = new TextEncoder().encode('inflowtrace-approval-v1');
    const fields = { networkPassphrase: Networks.TESTNET, treasury: CONTRACT(3), action: 'refund' as const, domain: 0, nonce: NONCE(1), amount: 10_000_200n, target: Buffer.concat([Buffer.alloc(12), Buffer.from(SENDER.slice(2), 'hex')]) };
    expect(ml_dsa44.verify(control, approvalMessage(fields), Buffer.from(key.publicKey, 'hex'), { context })).toBe(true);
    const verifies = (signature: Uint8Array, over: Partial<Parameters<typeof approvalMessage>[0]>): boolean => ml_dsa44.verify(signature, approvalMessage({ ...fields, ...over }), Buffer.from(key.publicKey, 'hex'), { context });
    expect(verifies(signatureOf('another deposit'), {})).toBe(false);
    expect(verifies(signatureOf('another deposit'), { nonce: '0x' + '01'.repeat(31) + '00' })).toBe(true);
    expect(verifies(signatureOf('larger amount'), { amount: 10_000_201n })).toBe(true);
    expect(verifies(signatureOf('larger amount'), {})).toBe(false);
    expect(verifies(signatureOf('another treasury'), { treasury: CONTRACT(1) })).toBe(true);
    expect(verifies(signatureOf('another treasury'), {})).toBe(false);
  });

  it('skips the signed attacks and says why when the Test mode pair has no open unmatched deposit', () => {
    const { attacks, skipped } = plan(pair({}), pair({ strays: [] }), key, true);
    expect(attacks.some((a) => a.name.includes('settle_refund_pq'))).toBe(false);
    expect(skipped).toHaveLength(5);
    expect(skipped[0]?.why).toContain('no open unmatched deposit');
    expect(failed([], skipped)).toBe(true);
  });

  it('skips without failing and without crashing when the secret is not on this machine', () => {
    const { attacks, skipped } = plan(pair({}), pair({}), { publicKey: key.publicKey }, true);
    expect(attacks.some((a) => a.name.includes('settle_refund_pq'))).toBe(false);
    expect(skipped[0]?.why).toContain('secret is not on this machine');
    expect(failed([], skipped)).toBe(false);
  });

  it('skips the signed attacks when the key is not the listed one', () => {
    expect(plan(pair({}), pair({}), key, false).skipped[0]?.why).toContain('not the one');
  });

  it.each([['strays', 'open unmatched deposit'], ['paid', 'paid arrival']] as const)('refuses to run on the main pair with no %s', (field, what) => {
    expect(() => plan(pair({ [field]: [] }), pair({}), key, true)).toThrow(what);
  });

  it('refuses to run on the Test mode pair with no refunded deposit', () => {
    expect(() => plan(pair({}), pair({ refunded: [] }), key, true)).toThrow('refunded deposit');
  });
});

const attack = (expect: string | null): Attack => ({ name: 'n', invariant: 'T1', call: { contract: CONTRACT(1), method: 'm', args: [] }, expect });

describe('runAttacks', () => {
  it('marks an attack refused when the error holds the expected code', async () => {
    const [result] = await runAttacks([attack('Error(Contract, #1)')], () => Promise.resolve({ error: 'HostError: Error(Contract, #1)\n\nEvent log' }));
    expect(result).toMatchObject({ outcome: 'refused', detail: 'Error(Contract, #1)' });
  });

  it('marks an attack accepted when the simulation succeeds', async () => {
    const results = await runAttacks([attack('Error(Contract, #1)')], () => Promise.resolve({ error: undefined }));
    expect(results[0]?.outcome).toBe('accepted');
    expect(failed(results)).toBe(true);
  });

  it('marks an attack unexpected when another error comes back', async () => {
    const results = await runAttacks([attack('Error(Contract, #1)')], () => Promise.resolve({ error: 'Error(Contract, #2)' }));
    expect(results[0]?.outcome).toBe('unexpected');
    expect(failed(results)).toBe(true);
  });

  it('passes a control that succeeds and fails one that does not', async () => {
    const ok = await runAttacks([attack(null)], () => Promise.resolve({ error: undefined }));
    expect(ok[0]?.outcome).toBe('control ok');
    expect(failed(ok)).toBe(false);
    const bad = await runAttacks([attack(null)], () => Promise.resolve({ error: 'Error(Contract, #3)' }));
    expect(bad[0]?.outcome).toBe('control failed');
    expect(failed(bad)).toBe(true);
  });

  it('passes the call to the simulator and runs the attacks in order', async () => {
    const seen: string[] = [];
    await runAttacks([{ ...attack('x'), call: { ...attack('x').call, method: 'a' } }, { ...attack('x'), call: { ...attack('x').call, method: 'b' } }], (call) => {
      seen.push(call.method);
      return Promise.resolve({ error: 'x' });
    });
    expect(seen).toEqual(['a', 'b']);
  });
});

describe('report', () => {
  it('prints one line per attack and a count', async () => {
    const results = await runAttacks([attack('Error(Contract, #1)'), attack('Error(Contract, #1)')], () => Promise.resolve({ error: 'Error(Contract, #1)' }));
    const text = report(results, [{ name: 's', invariant: 'T15', why: 'no deposit', blocking: true }]);
    expect(text.split('\n')).toHaveLength(5);
    expect(text).toContain('skipped');
    expect(text).toContain('2 refused, 0 accepted, 0 unexpected, 1 skipped.');
  });
});
