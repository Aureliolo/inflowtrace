import { ml_dsa44 } from '@noble/post-quantum/ml-dsa.js';
import { Account, Keypair, rpc, type Transaction } from '@stellar/stellar-sdk';
import { describe, expect, it, vi } from 'vitest';
import { pqKeyId } from '../refund/pq.ts';
import { RECORDED } from '../refund/stellar.ts';
import { SANDBOX_DISABLED } from '../web/sandbox-model.ts';
import { stray } from '../web/testing.ts';
import { FailedError, PlainError, RejectedError } from '../relayer/stellar.ts';
import { SendLock } from './send-lock.ts';
import { handleSettle, liveSettler, type SettleConfig, type SettleDeps } from './settle.ts';
import { memoryStorage } from './testing.ts';

const TREASURY = 'CBQC4IJRPQKJCBIPXLLQ7VFNQKR2COS4O4SD2C7BQNLZXD43HFAIFE7X';
const open = stray({ txHash: 'a'.repeat(64) });

function setup(over: { strays?: ReturnType<typeof stray>[]; allowed?: boolean; settler?: boolean } = {}) {
  const settleRefund = vi.fn(() => Promise.resolve({ hash: 'refundhash', settled: true }));
  const settleCredit = vi.fn(() => Promise.resolve({ hash: 'credithash', settled: true }));
  const strays = vi.fn(() => Promise.resolve(over.strays ?? [open]));
  const settler = vi.fn<SettleDeps['settler']>(() =>
    over.settler === false ? undefined : { settleRefund, settleCredit, approver: 'ann' },
  );
  const reread = vi.fn((item: ReturnType<typeof stray>) => Promise.resolve(item));
  const clock = { now: Date.UTC(2026, 11, 20) };
  const lock = new SendLock(memoryStorage(), () => clock.now);
  const visitors = new SendLock(memoryStorage(), () => clock.now);
  const allow = vi.fn<SettleConfig['allow']>(() => Promise.resolve(over.allowed ?? true));
  const config: SettleConfig = {
    treasury: TREASURY,
    issued: ['7', '43'],
    allow,
    lock,
    visitors,
  };
  const ask = (body: object | string, headers: Record<string, string> = {}, method = 'POST'): Promise<Response> =>
    handleSettle(
      new Request('https://relayer.example/settle', {
        method,
        headers,
        ...(method === 'POST' && { body: typeof body === 'string' ? body : JSON.stringify(body) }),
      }),
      { strays, reread, settler },
      config,
    );
  return { ask, strays, reread, settler, settleRefund, settleCredit, clock, lock, visitors, config, allow };
}

const refund = { treasury: TREASURY, deposit: 'a'.repeat(64), action: 'refund' };

const signedThen =
  (error: Error) =>
  (...args: unknown[]): Promise<never> => {
    (args[2] as (hash: string) => void)('signedhash');
    return Promise.reject(error);
  };

describe('the settle route', () => {
  it('signs and submits a refund of an open deposit and returns the hash and outcome', async () => {
    const run = setup();
    const response = await run.ask(refund);
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ ok: true, hash: 'refundhash' });
    expect(run.settleRefund).toHaveBeenCalledOnce();
    expect(run.settler).toHaveBeenCalledWith(open, false, expect.any(Function));
  });

  it('credits an issued customer and asks for the post-quantum settler when told to', async () => {
    const run = setup();
    const response = await run.ask({ ...refund, action: 'credit', customerId: '43', postQuantum: true });
    expect(await response.json()).toMatchObject({ ok: true, hash: 'credithash' });
    expect(run.settleCredit).toHaveBeenCalledWith(0, expect.any(String), 43n, expect.any(Function));
    expect(run.settler).toHaveBeenCalledWith(open, true, expect.any(Function));
  });

  it('credits an issued customer the deposit does not rank', async () => {
    const run = setup();
    const response = await run.ask({ ...refund, action: 'credit', customerId: '7' });
    expect(response.status).toBe(200);
    expect(run.settleCredit).toHaveBeenCalledWith(0, expect.any(String), 7n, expect.any(Function));
  });

  it('reports a settlement the chain refused as an outcome, not an error', async () => {
    const run = setup();
    run.settleRefund.mockRejectedValueOnce(new Error('no'));
    const answer = (await (await run.ask(refund)).json()) as { ok: boolean };
    expect(answer.ok).toBe(false);
  });

  it('reports a first approval that only waits as not settled', async () => {
    const run = setup();
    run.settleRefund.mockResolvedValueOnce({ hash: 'refundhash', settled: false });
    const answer: unknown = await (await run.ask(refund)).json();
    expect(answer).toMatchObject({ ok: false, message: RECORDED, signed: { hash: 'refundhash' } });
    expect(await run.visitors.visits('settle:unknown')).toBe(1);
  });

  const holding = (...decisions: [approver: string, customerId?: string][]) => ({
    ...open,
    deposit: {
      ...open.deposit,
      decisions: decisions.map(([id, customerId]) => ({
        approver: { kind: 'stellar' as const, id },
        choice:
          customerId === undefined
            ? { kind: 'refund' as const, burner: '0x1' }
            : { kind: 'credit' as const, customerId },
        ledger: 1,
      })),
    },
  });

  it('refuses an approval the same approver already holds, before it signs anything', async () => {
    const run = setup({ strays: [holding(['ann'])] });
    expect((await run.ask(refund)).status).toBe(409);
    expect(run.settleRefund).not.toHaveBeenCalled();
  });

  it.each([
    ['a credit after a refund', holding(['ann']), { ...refund, action: 'credit', customerId: '43' }],
    ['a refund after a credit', holding(['ann', '43']), refund],
    ['a choice neither of two approvers holds', holding(['ann', '7'], ['ben', '43']), refund],
  ])('refuses %s by the same approver and signs nothing', async (_name, item, body) => {
    const run = setup({ strays: [item] });
    const response = await run.ask(body);
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({
      error: expect.stringContaining('already made a choice') as string,
    });
    expect(run.settleRefund).not.toHaveBeenCalled();
    expect(run.settleCredit).not.toHaveBeenCalled();
  });

  it('refuses a vote recorded while it waited for the send lock, without counting it', async () => {
    const run = setup();
    run.reread.mockResolvedValueOnce(holding(['ann']));
    const response = await run.ask(refund);
    expect(response.status).toBe(409);
    expect(run.settleRefund).not.toHaveBeenCalled();
    expect(await run.visitors.visits('settle:unknown')).toBe(0);
  });

  it('refuses when the approvals cannot be read again, and signs and counts nothing', async () => {
    const run = setup();
    run.reread.mockResolvedValueOnce({ ...open, deposit: { ...open.deposit, approvalsUnread: true } });
    const response = await run.ask(refund);
    expect(response.status).toBe(503);
    expect(await response.json()).toMatchObject({ error: expect.stringContaining('Try again later') as string });
    expect(run.settleRefund).not.toHaveBeenCalled();
    expect(await run.visitors.visits('settle:unknown')).toBe(0);
  });

  it.each([
    ['the choice another approver holds, when the two differ', holding(['ann', '7'], ['ben'])],
    ['the choice of another approver', holding(['ben'])],
    ['a repeat that another approver agrees with', holding(['ann'], ['ben'])],
  ])('signs %s', async (_name, item) => {
    const run = setup({ strays: [item] });
    expect((await run.ask(refund)).status).toBe(200);
    expect(run.settleRefund).toHaveBeenCalledOnce();
  });

  it('refuses another treasury before it reads any deposit', async () => {
    const run = setup();
    const response = await run.ask({ ...refund, treasury: 'CAAAA' });
    expect(response.status).toBe(403);
    expect(await response.text()).toContain('This page is out of date. Reload it');
    expect(run.strays).not.toHaveBeenCalled();
    expect(run.settler).not.toHaveBeenCalled();
  });

  it('refuses a deposit that is settled or unknown', async () => {
    const run = setup({ strays: [] });
    expect((await run.ask(refund)).status).toBe(409);
    expect(run.settler).not.toHaveBeenCalled();
  });

  it.each([
    ['an unknown action', { ...refund, action: 'withdraw' }, 400],
    ['a credit with no customer', { ...refund, action: 'credit' }, 400],
    ['a refund that names a customer', { ...refund, customerId: '7' }, 400],
    ['a field the route does not know', { ...refund, to: 'GABC' }, 400],
    ['a hash that is not a hash', { ...refund, deposit: 'nope' }, 400],
    ['a credit to a customer the treasury never issued', { ...refund, action: 'credit', customerId: '9' }, 409],
  ])('refuses %s', async (_name, body, status) => {
    const run = setup();
    expect((await run.ask(body)).status).toBe(status);
    expect(run.settler).not.toHaveBeenCalled();
  });

  it('refuses a body that is not JSON, one that is too large and other methods', async () => {
    const run = setup();
    expect((await run.ask('{')).status).toBe(400);
    expect((await run.ask(' '.repeat(600))).status).toBe(413);
    expect((await run.ask('', {}, 'GET')).status).toBe(405);
    expect((await run.ask('', {}, 'OPTIONS')).status).toBe(204);
  });

  it('refuses any origin but the desk', async () => {
    expect((await setup().ask(refund, { origin: 'https://evil.example' })).status).toBe(403);
    expect((await setup().ask(refund, { origin: 'https://inflowtrace.paradisia.ch' })).status).toBe(200);
  });

  it('refuses a call over the rate limit before it reads the chain', async () => {
    const run = setup({ allowed: false });
    const response = await run.ask(refund);
    expect(response.status).toBe(429);
    expect(run.strays).not.toHaveBeenCalled();
  });

  it('says so when the Worker holds no key to sign with', async () => {
    expect((await setup({ settler: false }).ask(refund)).status).toBe(503);
  });

  it('answers 502 when the deposits cannot be read', async () => {
    const run = setup();
    run.strays.mockRejectedValueOnce(new Error('rpc down'));
    expect((await run.ask(refund)).status).toBe(502);
  });

  it('sends nothing while another send holds the lock and asks to try again', async () => {
    const run = setup();
    await run.lock.claim(false, 'other');
    const response = await run.ask(refund);
    expect(response.status).toBe(409);
    expect(await response.json()).toEqual({ error: 'Another settlement is being sent. Try again in a moment.' });
    expect(run.settleRefund).not.toHaveBeenCalled();
  });

  it('frees the lock after a settlement, a refusal and a failure before signing', async () => {
    const run = setup();
    const free = async (): Promise<void> => {
      expect(await run.lock.claim(false, 'next')).toBe(true);
      await run.lock.release(false, 'next');
    };
    await run.ask(refund);
    await free();
    run.settleRefund.mockRejectedValueOnce(new Error('no'));
    await run.ask(refund);
    await free();
    vi.spyOn(run.visitors, 'visits').mockRejectedValueOnce(new Error('down'));
    expect((await run.ask(refund)).status).toBe(502);
    await free();
  });

  it('keeps the lock while a settlement with an unknown result can still land', async () => {
    const run = setup();
    run.settleRefund.mockImplementationOnce(signedThen(new Error('timeout')));
    await run.ask(refund);
    const other = { 'cf-connecting-ip': '203.0.113.8' };
    run.clock.now += 65_000;
    expect((await run.ask(refund, other)).status).toBe(409);
    expect(run.settleRefund).toHaveBeenCalledOnce();
    run.clock.now += 26_000;
    expect((await run.ask(refund, other)).status).toBe(200);
  });

  it('holds the daily cap against a request that passed it before another settled', async () => {
    const run = setup();
    for (let n = 0; n < 7; n += 1) await run.ask(refund);
    let answer: (() => void) | undefined;
    run.strays.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          answer = () => {
            resolve([open]);
          };
        }),
    );
    const slow = run.ask(refund);
    await vi.waitFor(() => {
      expect(answer).toBeDefined();
    });
    expect((await run.ask(refund)).status).toBe(200);
    answer?.();
    expect((await slow).status).toBe(429);
    expect(run.settleRefund).toHaveBeenCalledTimes(8);
  });

  it('limits each visitor on their own address', async () => {
    const run = setup();
    await run.ask(refund, { 'cf-connecting-ip': '203.0.113.9' });
    expect(run.allow).toHaveBeenCalledWith('203.0.113.9');
  });

  it('keeps the settlement alive if the visitor leaves', async () => {
    const run = setup();
    const keepAlive = vi.fn<(work: Promise<unknown>) => void>();
    run.config.keepAlive = keepAlive;
    await run.ask(refund);
    expect(keepAlive).toHaveBeenCalledOnce();
    await expect(keepAlive.mock.calls[0]?.[0]).resolves.toBeInstanceOf(Response);
  });

  it('allows eight settlements a visitor and UTC day', async () => {
    const run = setup();
    const from = { 'cf-connecting-ip': '203.0.113.7' };
    for (let n = 0; n < 8; n += 1) expect((await run.ask(refund, from)).status).toBe(200);
    const over = await run.ask(refund, from);
    expect(over.status).toBe(429);
    expect(await over.json()).toEqual({
      error: 'Each internet connection can approve 8 times a day in Test mode. A 2.00 USDC deposit takes two.',
    });
    expect(run.settleRefund).toHaveBeenCalledTimes(8);
    expect(run.strays).toHaveBeenCalledTimes(8);
    expect((await run.ask(refund, { 'cf-connecting-ip': '203.0.113.8' })).status).toBe(200);
    run.clock.now += 86_400_000;
    expect((await run.ask(refund, from)).status).toBe(200);
  });

  it('notes an approval that was sent, so the refill holds back', async () => {
    const run = setup();
    expect(await run.visitors.justApproved()).toBe(false);
    await run.ask(refund);
    expect(await run.visitors.justApproved()).toBe(true);
  });

  it('answers 200 when the approval cannot be noted', async () => {
    const run = setup();
    const note = vi.spyOn(run.visitors, 'approved').mockRejectedValue(new Error('down'));
    expect((await run.ask(refund)).status).toBe(200);
    expect(note).toHaveBeenCalled();
  });

  it('notes no approval when nothing was sent', async () => {
    const run = setup();
    run.settleRefund.mockRejectedValueOnce(new Error('no'));
    await run.ask(refund);
    expect(await run.visitors.justApproved()).toBe(false);
  });

  it('counts an accepted settlement while its result is awaited', async () => {
    const run = setup();
    run.settleRefund.mockImplementationOnce(async () => {
      await run.settler.mock.lastCall?.[2]?.();
      return new Promise<never>(() => undefined);
    });
    void run.ask(refund);
    await vi.waitFor(async () => {
      expect(await run.visitors.visits('settle:unknown')).toBe(1);
    });
  });

  it('counts an accepted settlement once', async () => {
    const run = setup();
    run.settleRefund.mockImplementationOnce(async () => {
      await run.settler.mock.lastCall?.[2]?.();
      return { hash: 'refundhash', settled: true };
    });
    await run.ask(refund);
    expect(await run.visitors.visits('settle:unknown')).toBe(1);
  });

  it.each([
    [
      'an unknown error',
      new Error('fetch failed at https://rpc.example/key'),
      'failed',
      'The Stellar network gave an error. Try again later.',
    ],
    [
      'a known refusal',
      new Error('Error(Contract, #3)'),
      'failed',
      'The treasury refused: the arrival was already settled.',
    ],
    ['a disabled key', new Error('Account not found: GABC'), 'disabled', SANDBOX_DISABLED],
    [
      'a sentence of our own',
      new PlainError('The network fee is too high right now. Nothing was sent.'),
      'failed',
      'The network fee is too high right now. Nothing was sent.',
    ],
  ])('answers %s in a fixed sentence', async (_name, thrown, kind, message) => {
    const run = setup();
    run.settleRefund.mockRejectedValueOnce(thrown);
    expect(await (await run.ask(refund)).json()).toEqual({ ok: false, kind, message });
  });

  it.each([
    ['failed on chain', signedThen(new FailedError('failed')), 1],
    ['with an unknown result', signedThen(new Error('timeout')), 1],
    ['rejected by the network', signedThen(new RejectedError('rejected', 'txBadSeq')), 0],
    ['refused by the network with no code', signedThen(new RejectedError('rejected')), 0],
    ['that never signed', () => Promise.reject(new Error('simulation')), 0],
  ])('counts only a sent settlement: one %s', async (_name, send, counted) => {
    const run = setup();
    run.settleRefund.mockImplementationOnce(send);
    await run.ask(refund);
    expect(await run.visitors.visits('settle:unknown')).toBe(counted);
  });
});

describe('the live settler', () => {
  const approver = Keypair.random();
  const seed = '07'.repeat(32);
  const publicKey = Buffer.from(ml_dsa44.keygen(Buffer.from(seed, 'hex')).publicKey).toString('hex');
  const env = { TEST_MODE_APPROVER_SECRET: approver.secret(), TEST_MODE_PQ_SECRET: seed };

  it('passes the acceptance on to the send', async () => {
    const server = rpc.Server.prototype;
    vi.spyOn(server, 'getAccount').mockResolvedValue(new Account(approver.publicKey(), '1'));
    vi.spyOn(server, 'prepareTransaction').mockImplementation((tx) => Promise.resolve(tx as Transaction));
    vi.spyOn(server, 'sendTransaction').mockResolvedValue({
      status: 'PENDING',
      hash: 'h',
    } as unknown as rpc.Api.SendTransactionResponse);
    vi.spyOn(server, 'pollTransaction').mockResolvedValue({
      status: 'SUCCESS',
      events: { contractEventsXdr: [[]] },
    } as unknown as rpc.Api.GetTransactionResponse);
    const accepted = vi.fn(() => Promise.resolve());
    await liveSettler(env, TREASURY, undefined)(open, false, accepted)?.settleRefund(0, '12'.repeat(32));
    expect(accepted).toHaveBeenCalledOnce();
  });

  it('signs only with keys the Worker secrets hold', () => {
    expect(liveSettler({}, TREASURY, undefined)(open, false)).toBeUndefined();
    expect(liveSettler({ TEST_MODE_PQ_SECRET: seed }, TREASURY, pqKeyId(publicKey))(open, true)).toBeUndefined();
    expect(liveSettler(env, TREASURY, undefined)(open, false)).toBeDefined();
  });

  it('names the approver each settler signs as', () => {
    const settler = liveSettler(env, TREASURY, pqKeyId(publicKey));
    expect(settler(open, false)?.approver).toBe(approver.publicKey());
    expect(settler(open, true)?.approver).toBe(pqKeyId(publicKey));
  });

  it('uses the post-quantum key only when the treasury lists it', () => {
    expect(
      liveSettler({ TEST_MODE_APPROVER_SECRET: approver.secret() }, TREASURY, pqKeyId(publicKey))(open, true),
    ).toBeUndefined();
    expect(liveSettler(env, TREASURY, '0'.repeat(64))(open, true)).toBeUndefined();
    expect(liveSettler(env, TREASURY, undefined)(open, true)).toBeUndefined();
    expect(liveSettler(env, TREASURY, pqKeyId(publicKey))(open, true)).toBeDefined();
  });
});
