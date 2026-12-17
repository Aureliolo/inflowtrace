import { describe, expect, it } from 'vitest';
import { strayCards } from '../demo/page.ts';
import type { RpcFetch } from '../scan/rpc.ts';
import type { WebConfig } from './config.ts';
import { plainSettleError } from '../refund/stellar.ts';
import { EMPTY_SANDBOX, SANDBOX_DISABLED, isOpenStray, openSandboxStrays, sandboxChoices, sandboxConfig, sandboxOutcome, sandboxPanel } from './sandbox-model.ts';
import { config, stray } from './testing.ts';

const pair = { ...config.deployments };
delete pair.history;
delete pair.sandbox;
const sandboxed: WebConfig = { ...config, deployments: { ...config.deployments, sandbox: { ...pair, customerIds: ['7', '43'] } } };
const noEvents: RpcFetch = (_url, init) => {
  const { method } = JSON.parse(init.body) as { method: string };
  const result = method === 'getHealth' ? { oldestLedger: 10, latestLedger: 1000 } : { events: [], cursor: '1000-0', latestLedger: 1000 };
  return Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve({ result }) });
};

describe('the sandbox desk', () => {
  it('has no sandbox when none is recorded, and reads nothing', async () => {
    expect(sandboxConfig(config)).toBeUndefined();
    await expect(openSandboxStrays(() => Promise.reject(new Error('no read')), config)).resolves.toBeUndefined();
  });

  it('reads the sandbox treasury with only the issued customers as owners', async () => {
    const read = sandboxConfig(sandboxed);
    expect(read?.deployments.treasury.id).toBe(pair.treasury.id);
    expect(read?.customers.map((c) => c.id)).toEqual([7n, 43n]);
    const open = await openSandboxStrays(noEvents, sandboxed);
    expect(open?.strays).toEqual([]);
  });

  it('counts a stray as open until it is settled', () => {
    expect(isOpenStray(stray())).toBe(true);
    expect(isOpenStray(stray({}, { kind: 'refund', txHash: 'b'.repeat(64) }))).toBe(false);
  });

  it('offers a refund and a credit to the likely owner, labelled as a real settlement', () => {
    const item = stray();
    const labels = sandboxChoices(item, sandboxed).map((c) => c.label);
    expect(labels[0]).toBe('Settle for real: refund');
    expect(labels[1]).toMatch(/^Settle for real: credit .+ \(id \d+\)$/);
  });

  it('credits customer 43 when no owner is likely', () => {
    const item = { ...stray(), candidates: [] };
    const credit = sandboxChoices(item, sandboxed).find((c) => c.action.kind === 'credit');
    expect(credit?.action).toEqual({ kind: 'credit', customerId: 43n });
    expect(credit?.label).toContain('(id 43)');
  });

  it('offers nothing on a settled stray, and says so when no stray is open', () => {
    const done = stray({}, { kind: 'refund', txHash: 'b'.repeat(64) });
    expect(sandboxChoices(done, sandboxed)).toEqual([]);
    expect(sandboxPanel(done, sandboxed, () => '0')).toBe('');
    expect(strayCards([], config.treasury, () => '', EMPTY_SANDBOX)).toContain('No open sandbox stray right now. A new one arrives within about an hour.');
  });

  it('puts a button on each choice of the shared card', () => {
    const html = strayCards([stray()], config.treasury, (item) => sandboxPanel(item, sandboxed, () => '7'), EMPTY_SANDBOX);
    expect(html).toContain('data-sandbox="7"');
    expect(html).toContain('Settle for real: refund');
  });

  it.each([
    ['a missing or merged account', 'Account not found: GABC'],
    ['a re-keyed account', 'Error(Auth, InvalidAction)'],
    ['an approver the treasury no longer lists', 'Error(Contract, #1)'],
    ['an account out of XLM', 'transaction failed: tx_insufficient_balance'],
  ])('says the key was disabled for %s', (_name, raw) => {
    expect(sandboxOutcome({ ok: false, message: plainSettleError(new Error(raw)) })).toEqual({ ok: false, message: SANDBOX_DISABLED });
  });

  it('leaves other failures, signed results and successes alone', () => {
    const other = { ok: false, message: 'The treasury refused: the arrival was already settled.' } as const;
    const signed = { ok: false, message: 'Account not found', signed: { hash: 'a', url: 'u' } } as const;
    const done = { ok: true, hash: 'a', url: 'u' } as const;
    expect([sandboxOutcome(other), sandboxOutcome(signed), sandboxOutcome(done)]).toEqual([other, signed, done]);
  });
});
