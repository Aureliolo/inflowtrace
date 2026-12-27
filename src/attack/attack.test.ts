import { ml_dsa44 } from '@noble/post-quantum/ml-dsa.js';
import { Address, scValToNative } from '@stellar/stellar-sdk';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import type { Deposit } from '../recovery/types.ts';
import { pqApproverMatches, verifyApproval } from '../refund/pq.ts';
import { failed, openDeposit, plan, report, runAttacks, type Attack, type MainPair, type TestPair } from './attack.ts';
import { madeUpApprovals, signatureFile, verifiedSignatures } from './signatures.ts';

const CONTRACT = (n: number): string => Address.contract(Buffer.alloc(32, n)).toString();
const NONCE = (n: number): string => '0x' + n.toString(16).padStart(2, '0').repeat(32);
const SENDER = '0x9a1462A5d83306881beDd4ef96329d53fbdbEAa3';

const deposit = (
  n: number,
  amount: bigint,
  customer: bigint | null,
  settled?: 'refund' | 'credit',
  domain = 0,
): Deposit =>
  ({
    txHash: '',
    ledgerTime: 0,
    sourceChain: 0,
    sender: SENDER,
    amount,
    asset: '',
    destination: '',
    memo: null,
    hookCustomerId: customer,
    chain: {
      network: 'testnet',
      ledger: 1,
      eventId: '',
      cctp: { sourceDomain: domain, nonce: NONCE(n), sender: SENDER },
      ...(settled && { settled: { kind: settled, txHash: '' } }),
    },
  }) satisfies Deposit;

const at = (n: number) => ({ domain: 0, nonce: NONCE(n) });
const main: MainPair = {
  treasury: CONTRACT(1),
  receiver: CONTRACT(2),
  admin: CONTRACT(8),
  approver: CONTRACT(9),
  open: at(1),
  paid: at(2),
  refunded: at(3),
  credited: at(4),
  balance: 154_997_400n,
  forged: { message: '0xabcd', attestation: '0x1234' },
};
const test_: TestPair = { treasury: CONTRACT(3), open: { ...at(5), amount: 10_000_200n, sender: SENDER } };

const seed = Buffer.alloc(32, 5).toString('hex');
const publicKey = Buffer.from(ml_dsa44.keygen(Buffer.from(seed, 'hex')).publicKey).toString('hex');
const signatures = verifiedSignatures(
  signatureFile(seed, CONTRACT(3), CONTRACT(1)),
  publicKey,
  CONTRACT(3),
  CONTRACT(1),
);

describe('openDeposit', () => {
  it('takes the first unsettled, unpaid CCTP deposit', () => {
    const found = openDeposit(
      [
        deposit(1, 10_000_200n, 7n),
        deposit(2, 10_000_200n, 99n, 'refund'),
        deposit(3, 10_000_000n, 99n, undefined, 27),
        deposit(4, 5n, 7n),
      ],
      ['7'],
    );
    expect(found?.nonce).toBe(NONCE(4));
  });

  it('finds none when every deposit is paid or settled', () => {
    expect(openDeposit([deposit(1, 10_000_200n, 7n), deposit(2, 10_000_200n, 99n, 'credit')], ['7'])).toBeUndefined();
  });
});

describe('signatures', () => {
  it('signs each made-up message so that it verifies for itself and for nothing else', () => {
    const approvals = madeUpApprovals(CONTRACT(3), CONTRACT(1));
    expect(verifyApproval(publicKey, approvals.otherDeposit, signatures.otherDeposit)).toBe(true);
    expect(verifyApproval(publicKey, approvals.otherTreasury, signatures.otherTreasury)).toBe(true);
    expect(verifyApproval(publicKey, approvals.otherDeposit, signatures.otherTreasury)).toBe(false);
  });

  it('says so when the file does not verify against the listed key', () => {
    const other = Buffer.from(ml_dsa44.keygen(Buffer.alloc(32, 6)).publicKey).toString('hex');
    const text = signatureFile(seed, CONTRACT(3), CONTRACT(1));
    expect(() => verifiedSignatures(text, other, CONTRACT(3), CONTRACT(1))).toThrow(
      'does not verify against the listed post-quantum key',
    );
    expect(() => verifiedSignatures(text, publicKey, CONTRACT(4), CONTRACT(1))).toThrow('does not verify');
    expect(() => verifiedSignatures('{}', publicKey, CONTRACT(3), CONTRACT(1))).toThrow('does not verify');
  });

  it('keeps the committed signatures valid for the listed key and the recorded pairs', () => {
    const json = (path: string): string => readFileSync(new URL(`../../${path}`, import.meta.url), 'utf8');
    const record = JSON.parse(json('data/deployments.json')) as {
      treasury: { id: string };
      sandbox: { treasury: { id: string }; pqApprover: string };
    };
    const listed = (JSON.parse(json('data/sandbox-pq-approver.json')) as { publicKey: string }).publicKey;
    expect(pqApproverMatches(record.sandbox.pqApprover, listed)).toBe(true);
    expect(() =>
      verifiedSignatures(json('data/attack-signatures.json'), listed, record.sandbox.treasury.id, record.treasury.id),
    ).not.toThrow();
  });
});

const two = {
  limit: 15_000_000n,
  approver: CONTRACT(9),
  admin: CONTRACT(8),
  above: { ...at(5), amount: 20_000_000n, sender: SENDER },
  voted: { ...at(6), method: 'settle_credit' as const, customerId: 7n },
  unrecorded: true,
};

describe('the two-approver refusals', () => {
  const of = (test: TestPair) => {
    const { attacks, skipped } = plan(main, test, { publicKey }, signatures);
    return { attacks: attacks.filter((a) => a.waits === true || a.call.method === 'add_approver'), skipped };
  };

  it('aims the four refusals at the Test mode pair', () => {
    const { attacks, skipped } = of({ ...test_, two });
    expect(attacks.map((a) => [a.call.method, a.call.contract])).toEqual([
      ['settle_refund', CONTRACT(3)],
      ['settle_credit', CONTRACT(3)],
      ['release_unrecorded', CONTRACT(3)],
      ['add_approver', CONTRACT(3)],
    ]);
    expect(attacks.at(-1)?.expect).toBe('Error(Contract, #13)');
    expect(skipped).toEqual([]);
  });

  it('skips them with a reason on an older build or without a target', () => {
    expect(of(test_).skipped.map((s) => s.why)).toEqual(
      Array.from({ length: 4 }, () => expect.stringContaining('older build') as string),
    );
    const none = of({ ...test_, two: { ...two, above: undefined, voted: undefined, unrecorded: false } });
    expect(none.skipped.map((s) => s.why)).toEqual([
      'no open unmatched deposit is above the limit of 1.5000000 USDC',
      'no deposit is waiting on the Stellar approver',
      'the Test mode treasury holds no unrecorded funds',
    ]);
  });

  it('counts a recorded call as refused and a settled one as accepted', async () => {
    const waiting: Attack = {
      name: 'n',
      invariant: 'T17',
      call: { contract: CONTRACT(3), method: 'settle_refund', args: [] },
      expect: '',
      waits: true,
    };
    for (const [answer, outcome] of [
      [{ error: undefined, value: false }, 'refused'],
      [{ error: undefined, value: true }, 'accepted'],
      [{ error: 'Error(Contract, #5)' }, 'unexpected'],
    ] as const) {
      const [result] = await runAttacks([waiting], () => Promise.resolve(answer));
      expect(result?.outcome).toBe(outcome);
    }
  });
});

describe('plan', () => {
  it('names an invariant for every attack and covers each case', () => {
    const { attacks, skipped } = plan(main, { ...test_, two }, { publicKey }, signatures);
    expect(attacks.every((a) => /^(I|T)\d+$/u.test(a.invariant))).toBe(true);
    const names = attacks.map((a) => a.name).join('\n');
    for (const part of [
      'not a listed approver',
      'replayed',
      'already refunded',
      'already credited',
      'nobody issued',
      'whole treasury balance',
      'someone other than the receiver',
      'nonce changed',
      'another, made-up deposit',
      'another treasury',
      'not listed',
    ])
      expect(names).toContain(part);
    expect(names).not.toMatch(/control|larger amount/u);
    expect(skipped).toEqual([]);
  });

  it('aims the treasury attacks and replays at the main pair and the signed attacks at the Test mode pair', () => {
    const { attacks } = plan(main, test_, { publicKey }, signatures);
    const target = (name: string): string | undefined => attacks.find((a) => a.name.includes(name))?.call.contract;
    expect(target('not a listed approver')).toBe(CONTRACT(1));
    expect(target('replayed')).toBe(CONTRACT(1));
    expect(target('nonce changed')).toBe(CONTRACT(2));
    expect(target('not listed')).toBe(CONTRACT(3));
  });

  it('expects a refund signed by the admin to be refused as not an approver', () => {
    const admin = plan(main, test_, { publicKey }, signatures).attacks.find((a) => a.name.includes('by the admin'));
    expect(admin?.call.args.slice(0, 1).map((value) => scValToNative(value) as unknown)).toEqual([main.admin]);
    expect(admin?.expect).toBe('Error(Contract, #1)');
  });

  it('asks the main treasury for its whole balance, which the token alone would allow', () => {
    const payout = plan(main, test_, { publicKey }, signatures).attacks.find((a) =>
      a.name.includes('whole treasury balance'),
    );
    expect(payout?.call.args.slice(1, 2).map((value) => scValToNative(value) as unknown)).toEqual([154_997_400n]);
    expect(payout?.expect).toBe('Error(Contract, #10)');
  });

  it('presents the committed changed message and its attestation and expects the signer check to refuse it', () => {
    const forged = plan(main, test_, { publicKey }, signatures).attacks.find((a) => a.call.method === 'receive');
    expect(forged?.call.args.map((value) => Buffer.from(scValToNative(value) as Uint8Array).toString('hex'))).toEqual([
      'abcd',
      '1234',
    ]);
    expect(forged?.expect).toBe('Error(Contract, #6002)');
  });

  it('simulates record_arrival with auth enforced and every other call with auth recorded', () => {
    const { attacks } = plan(main, test_, { publicKey }, signatures);
    expect(attacks.filter((a) => a.call.enforceAuth).map((a) => a.call.method)).toEqual(['record_arrival']);
  });

  it('presents each committed signature of the listed key for the open deposit and a fresh key for the stranger', () => {
    const { attacks } = plan(main, test_, { publicKey }, signatures);
    const arg = (name: string, i: number): string => {
      const value = attacks.find((a) => a.name.includes(name))?.call.args[i];
      if (value === undefined) throw new Error(name);
      return Buffer.from(scValToNative(value) as Uint8Array).toString('hex');
    };
    expect(arg('another, made-up deposit', 0)).toBe(publicKey);
    expect(arg('another, made-up deposit', 1)).toBe(signatures.otherDeposit);
    expect(arg('another treasury', 1)).toBe(signatures.otherTreasury);
    expect('0x' + arg('another treasury', 3)).toBe(NONCE(5));
    expect(arg('not listed', 0)).not.toBe(publicKey);
  });

  it('skips, without failing, and says to try again when the Test mode pair has no open unmatched deposit', () => {
    const { attacks, skipped } = plan(main, { treasury: CONTRACT(3), open: undefined, two }, { publicKey }, signatures);
    expect(attacks.some((a) => a.name.includes('settle_refund_pq'))).toBe(false);
    expect(skipped).toHaveLength(3);
    expect(skipped[0]?.why).toContain('Press "Send test payment" on https://inflowtrace.paradisia.ch');
    expect(skipped[0]?.why).toContain('unless today');
    expect(skipped[0]?.why).not.toContain('few minutes');
    expect(failed([])).toBe(false);
  });
});

const attack = (expect: string): Attack => ({
  name: 'n',
  invariant: 'T1',
  call: { contract: CONTRACT(1), method: 'm', args: [] },
  expect,
});

describe('a skipped attack', () => {
  it('names a contract test that exists', () => {
    const { skipped } = plan(main, { treasury: CONTRACT(3), open: undefined }, { publicKey }, signatures);
    expect(skipped).toHaveLength(7);
    for (const { proof } of skipped) {
      const [name = '', file = ''] = proof.split(' in ');
      const source = readFileSync(new URL(`../../contracts/treasury/src/test/${file}`, import.meta.url), 'utf8');
      expect(source).toContain(`fn ${name}()`);
    }
    expect(report([], skipped)).toContain(`Proved by the contract test ${skipped[0]?.proof ?? ''} in `);
  });
});

describe('runAttacks', () => {
  it('marks an attack refused when the error holds the expected code', async () => {
    const results = await runAttacks([attack('Error(Contract, #1)')], () =>
      Promise.resolve({ error: 'HostError: Error(Contract, #1)\n\nEvent log' }),
    );
    expect(results[0]).toMatchObject({ outcome: 'refused', detail: 'Error(Contract, #1)' });
    expect(failed(results)).toBe(false);
  });

  it('marks an attack accepted when the simulation succeeds', async () => {
    const results = await runAttacks([attack('Error(Contract, #1)')], () => Promise.resolve({ error: undefined }));
    expect(results[0]?.outcome).toBe('accepted');
    expect(failed(results)).toBe(true);
  });

  it('marks an attack unexpected when another error comes back', async () => {
    const results = await runAttacks([attack('Error(Contract, #1)')], () =>
      Promise.resolve({ error: 'Error(Contract, #2)' }),
    );
    expect(results[0]?.outcome).toBe('unexpected');
    expect(failed(results)).toBe(true);
  });

  it('passes the call to the simulator and runs the attacks in order', async () => {
    const seen: string[] = [];
    await runAttacks(
      [
        { ...attack('x'), call: { ...attack('x').call, method: 'a' } },
        { ...attack('x'), call: { ...attack('x').call, method: 'b' } },
      ],
      (call) => {
        seen.push(call.method);
        return Promise.resolve({ error: 'x' });
      },
    );
    expect(seen).toEqual(['a', 'b']);
  });
});

describe('report', () => {
  it('prints one line per attack and a count', async () => {
    const results = await runAttacks([attack('Error(Contract, #1)'), attack('Error(Contract, #1)')], () =>
      Promise.resolve({ error: 'Error(Contract, #1)' }),
    );
    const text = report(results, [{ name: 's', invariant: 'T15', why: 'no deposit', proof: 'p in pq.rs' }]);
    expect(text.split('\n')).toHaveLength(6);
    expect(text).toContain('proves nothing about them');
    expect(text).toContain('skipped');
    expect(text).toContain('2 refused, 0 accepted, 0 unexpected, 1 skipped.');
  });
});
