import { Keypair } from '@stellar/stellar-sdk';
import { describe, expect, it } from 'vitest';
import { APPROVE_USAGE, parseApprovals, runApprove } from './approve.ts';
import { formatAmount } from './format.ts';
import { runRecover } from './cli.ts';
import { verify, type Decision } from './decide.ts';
import { alice, bob, deposit, evmSender, treasury } from './fixtures.ts';

const json = (value: unknown): string => JSON.stringify(value, (_, v: unknown) => (typeof v === 'bigint' ? v.toString() : v));
const approver = Keypair.fromRawEd25519Seed(Buffer.alloc(32, 5));
const approversFile = json({ approvers: [{ name: 'Test approver', publicKey: approver.publicKey() }] });
const NOW = new Date('2026-12-15T12:00:00Z');

/** Runs recover for the given deposits, then approve over its decisions file. */
function desk(deposits: unknown[]) {
  const files = new Map<string, string>([['approvers.json', approversFile]]);
  const input: Record<string, string> = { d: json(deposits), c: json({ treasury, customers: [alice, bob] }) };
  runRecover(['d', 'c', '--decisions', 'decisions.json'], (p) => input[p] ?? '', (p, text) => { files.set(p, text); });
  const approve = (args: string[], env: Record<string, string | undefined> = { STELLAR_APPROVER_SECRET: approver.secret() }) =>
    runApprove(['decisions.json', '--approvers', 'approvers.json', ...args], {
      read: (p) => {
        const text = files.get(p);
        if (text === undefined) throw new Error('missing');
        return text;
      },
      write: (p, text) => { files.set(p, text); },
      env,
      now: () => NOW,
    });
  const records = (): Decision[] =>
    (JSON.parse(files.get('approvals.json') ?? '{"approvals":[]}') as { approvals: Record<string, unknown>[] }).approvals.map((a) => ({
      ...a,
      amount: BigInt(a['amount'] as string),
      customerId: a['customerId'] === null ? null : BigInt(a['customerId'] as string),
      candidates: (a['candidates'] as string[]).map(BigInt),
    }) as unknown as Decision);
  return { approve, records, files };
}

const refundCase = [deposit({ txHash: 'tx1' })];

describe('approve', () => {
  it('signs the suggested decision as the named approver and records who, when and the signature', () => {
    const { approve, records } = desk(refundCase);
    const r = approve(['--stray', 'tx1']);
    expect(r.code).toBe(0);
    const record = records().at(0);
    if (!record) throw new Error('no approval written');
    expect(record).toMatchObject({ kind: 'refund', txHash: 'tx1', decidedBy: approver.publicKey(), decidedAt: '2026-12-15T12:00:00.000Z' });
    expect(verify(record, approver.publicKey())).toBe(true);
  });

  it('lets the approver choose another decision than the suggestion', () => {
    const { approve, records } = desk(refundCase);
    expect(approve(['--stray', 'tx1', '--decision', 'credit:258']).code).toBe(0);
    expect(records()[0]).toMatchObject({ kind: 'credit', customerId: 258n, refundTo: null });
    expect(approve(['--stray', 'tx1', '--decision', 'hold']).code).toBe(0);
    expect(records()).toHaveLength(1);
    expect(records()[0]?.kind).toBe('hold');
  });

  it('refuses to credit a customer that does not exist', () => {
    const { approve, files } = desk(refundCase);
    const r = approve(['--stray', 'tx1', '--decision', 'credit:5']);
    expect(r.code).toBe(1);
    expect(r.out).toContain('does not exist');
    expect(files.has('approvals.json')).toBe(false);
  });

  it('refuses to refund a sender that is not a valid address', () => {
    const { approve } = desk([deposit({ sender: '0x1234' })]);
    const r = approve(['--stray', 'tx1', '--decision', 'refund']);
    expect(r.code).toBe(1);
    expect(r.out).toContain('not a valid address');
  });

  it('needs an explicit decision when the desk suggested none', () => {
    const { approve, records } = desk([deposit({ sender: evmSender, memo: { type: 'text', value: 'zzz' } })]);
    const r = approve(['--stray', 'tx1']);
    expect(r.code).toBe(2);
    expect(r.out).toContain('--decision');
    expect(approve(['--stray', 'tx1', '--decision', 'hold']).code).toBe(0);
    expect(records()[0]?.kind).toBe('hold');
  });

  it('refuses a signer that is not on the approvers list and writes nothing', () => {
    const { approve, files } = desk(refundCase);
    const r = approve(['--stray', 'tx1'], { STELLAR_APPROVER_SECRET: Keypair.random().secret() });
    expect(r.code).toBe(1);
    expect(r.out).toContain('not on the approvers list');
    expect(files.has('approvals.json')).toBe(false);
  });

  it('reads the secret from the environment only, and never prints or writes it', () => {
    const { approve, files } = desk(refundCase);
    expect(approve(['--stray', 'tx1'], {}).code).toBe(2);
    const bad = approve(['--stray', 'tx1'], { STELLAR_APPROVER_SECRET: 'SNOTAKEY' });
    expect(bad.code).toBe(2);
    expect(bad.out).not.toContain('SNOTAKEY');
    const good = approve(['--stray', 'tx1']);
    expect(good.out).not.toContain(approver.secret());
    expect([...files.values()].join('\n')).not.toContain(approver.secret());
  });

  it('names a stray that is not in the file, and a missing --stray', () => {
    const { approve } = desk(refundCase);
    expect(approve(['--stray', 'nope']).out).toContain('No stray with hash nope');
    expect(approve([]).out).toBe(`Usage: ${APPROVE_USAGE}`);
  });

  it('needs --approvers, so no key is trusted by default', () => {
    const { approve } = desk(refundCase);
    const r = runApprove(['decisions.json', '--stray', 'tx1'], { read: () => '', write: () => undefined, env: { STELLAR_APPROVER_SECRET: approver.secret() }, now: () => NOW });
    expect(r.code).toBe(2);
    expect(r.out).toBe(`Usage: ${APPROVE_USAGE}`);
    expect(approve(['--stray', 'tx1']).code).toBe(0);
  });

  it('shows the amount, the asset and where the money goes in what it signed', () => {
    const { approve } = desk(refundCase);
    const out = approve(['--stray', 'tx1']).out;
    expect(out).toContain(`refund to ${deposit({}).sender}`);
    expect(out).toContain(formatAmount(deposit({}).amount));
    expect(out).toContain(deposit({}).asset);
    expect(approve(['--stray', 'tx1', '--decision', 'credit:258']).out).toContain('credit to customer 258');
  });

  it('rejects an unknown --decision', () => {
    expect(desk(refundCase).approve(['--stray', 'tx1', '--decision', 'burn']).code).toBe(2);
  });
});

describe('parseApprovals', () => {
  it('reads back exactly what approve wrote, so the signature still verifies', () => {
    const { approve, files } = desk(refundCase);
    approve(['--stray', 'tx1']);
    const [read] = parseApprovals(files.get('approvals.json') ?? '');
    expect(read?.kind).toBe('refund');
    expect(read && verify(read, approver.publicKey())).toBe(true);
  });

  it('rejects an unknown kind and a missing field', () => {
    const { approve, files } = desk(refundCase);
    approve(['--stray', 'tx1']);
    const text = files.get('approvals.json') ?? '';
    expect(() => parseApprovals(text.replace('"refund"', '"burn"'))).toThrow('Unknown decision kind');
    expect(() => parseApprovals(text.replace('"signature"', '"sig"'))).toThrow();
  });
});
