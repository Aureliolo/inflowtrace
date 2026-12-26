import { Keypair } from '@stellar/stellar-sdk';
import { describe, expect, it, vi } from 'vitest';
import { fakeLive } from '../live/fake.ts';
import type { Decision } from '../recovery/decide.ts';
import { CREDIT_USAGE, runCredit } from './credit.ts';
import { NONCE, STRAY, approver, deskFiles, signedApproval } from './testing.ts';

const approval = (kind: 'credit' | 'refund' = 'credit'): Decision => signedApproval(kind);

function desk(decision: Decision, overrides: Parameters<typeof fakeLive>[0] = {}) {
  const files = deskFiles(decision);
  const settleCredit = vi.fn(() => Promise.resolve({ hash: 'c'.repeat(64), settled: true }));
  const live = fakeLive({
    creditClient: () => ({ settleCredit }),
    preflight: () => approver.publicKey(),
    ...overrides,
  });
  const run = (
    args = ['approvals.json', '--tx', STRAY, '--approvers', 'approvers.json', '--deposits', 'deposits.json'],
  ) => runCredit(args, (p) => files.get(p) ?? '', live);
  return { run, settleCredit };
}

describe('inflowtrace credit', () => {
  it('reports a recorded approval instead of a credit', async () => {
    const { run, settleCredit } = desk(approval());
    settleCredit.mockResolvedValue({ hash: 'c'.repeat(64), settled: false });
    const result = await run();
    expect(result.code).toBe(0);
    expect(result.out).toContain('Approval recorded. A second approver must make the same choice.');
    expect(result.out).toContain('The second approver signs the same choice with inflowtrace approve');
    expect(result.out).toContain('c'.repeat(64));
    expect(result.out).not.toContain('Credited');
  });

  it('has the treasury credit the arrival to the customer the approval names', async () => {
    const { run, settleCredit } = desk(approval());
    const result = await run();
    expect(result.code).toBe(0);
    expect(settleCredit).toHaveBeenCalledExactlyOnceWith(0, NONCE, 43n, expect.any(Function));
    expect(result.out).toContain('to customer 43 on chain');
    expect(result.out).toContain('c'.repeat(64));
  });

  it('refuses a refund approval and sends nothing', async () => {
    const { run, settleCredit } = desk(approval('refund'));
    const result = await run();
    expect(result.out).toBe('Refused: This approval is for a refund, not a credit.');
    expect(settleCredit).not.toHaveBeenCalled();
  });

  it('refuses when the stellar key is not the approver who signed', async () => {
    const { run, settleCredit } = desk(approval(), { preflight: () => Keypair.random().publicKey() });
    expect((await run()).out).toContain('Refused: The approval was signed by');
    expect(settleCredit).not.toHaveBeenCalled();
  });

  it('stops with a plain message when the stellar CLI or key is missing', async () => {
    const { run, settleCredit } = desk(approval(), {
      preflight: () => {
        throw new Error('The program "stellar" was not found.');
      },
    });
    expect(await run()).toEqual({
      code: 1,
      out: 'Cannot start: The program "stellar" was not found.\nNothing was run.',
    });
    expect(settleCredit).not.toHaveBeenCalled();
  });

  it('reports a contract refusal, such as an arrival already settled', async () => {
    const { run } = desk(approval(), {
      creditClient: () => ({ settleCredit: () => Promise.reject(new Error('Error(Contract, #3)')) }),
    });
    const result = await run();
    expect(result.code).toBe(1);
    expect(result.out).toBe(
      'Credit failed: The treasury refused: the arrival was already settled.\nNothing else was sent.',
    );
  });

  it('names the sent transaction when its answer is lost', async () => {
    const hash = '9'.repeat(64);
    const settleCredit = (_d: number, _n: string, _c: bigint, onSigned?: (h: string, expires: number) => void) => {
      onSigned?.(hash, 0);
      return Promise.reject(new Error('fetch failed'));
    };
    const { out } = await desk(approval(), { creditClient: () => ({ settleCredit }) }).run();
    expect(out).toContain('its result is unknown');
    expect(out).toContain(hash);
    expect(out).not.toContain('Nothing else was sent');
  });

  it('exits 2 with the usage when the unmatched deposit is missing', async () => {
    expect(await desk(approval()).run(['approvals.json'])).toEqual({ code: 2, out: `Usage: ${CREDIT_USAGE}` });
  });
});
