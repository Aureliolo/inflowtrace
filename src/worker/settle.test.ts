import { ml_dsa44 } from '@noble/post-quantum/ml-dsa.js';
import { Keypair } from '@stellar/stellar-sdk';
import { describe, expect, it, vi } from 'vitest';
import { pqKeyId } from '../refund/pq.ts';
import { RECORDED } from '../refund/stellar.ts';
import { stray } from '../web/testing.ts';
import { handleSettle, liveSettler, type SettleConfig, type SettleDeps } from './settle.ts';

const TREASURY = 'CBQC4IJRPQKJCBIPXLLQ7VFNQKR2COS4O4SD2C7BQNLZXD43HFAIFE7X';
const open = stray({ txHash: 'a'.repeat(64) });

function setup(over: { strays?: ReturnType<typeof stray>[]; allowed?: boolean; settler?: boolean } = {}) {
  const settleRefund = vi.fn(() => Promise.resolve({ hash: 'refundhash', settled: true }));
  const settleCredit = vi.fn(() => Promise.resolve({ hash: 'credithash', settled: true }));
  const strays = vi.fn(() => Promise.resolve(over.strays ?? [open]));
  const settler = vi.fn((): ReturnType<SettleDeps['settler']> =>
    over.settler === false ? undefined : { settleRefund, settleCredit, approver: 'ann' },
  );
  const config: SettleConfig = {
    treasury: TREASURY,
    issued: ['7', '43'],
    allow: () => Promise.resolve(over.allowed ?? true),
  };
  const ask = (body: object | string, headers: Record<string, string> = {}, method = 'POST'): Promise<Response> =>
    handleSettle(
      new Request('https://relayer.example/settle', {
        method,
        headers,
        ...(method === 'POST' && { body: typeof body === 'string' ? body : JSON.stringify(body) }),
      }),
      { strays, settler },
      config,
    );
  return { ask, strays, settler, settleRefund, settleCredit };
}

const refund = { treasury: TREASURY, deposit: 'a'.repeat(64), action: 'refund' };

describe('the settle route', () => {
  it('signs and submits a refund of an open deposit and returns the hash and outcome', async () => {
    const run = setup();
    const response = await run.ask(refund);
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ ok: true, hash: 'refundhash' });
    expect(run.settleRefund).toHaveBeenCalledOnce();
    expect(run.settler).toHaveBeenCalledWith(open, false);
  });

  it('credits an issued customer and asks for the post-quantum settler when told to', async () => {
    const run = setup();
    const response = await run.ask({ ...refund, action: 'credit', customerId: '43', postQuantum: true });
    expect(await response.json()).toMatchObject({ ok: true, hash: 'credithash' });
    expect(run.settleCredit).toHaveBeenCalledWith(0, expect.any(String), 43n, expect.any(Function));
    expect(run.settler).toHaveBeenCalledWith(open, true);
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
});

describe('the live settler', () => {
  const approver = Keypair.random();
  const seed = '07'.repeat(32);
  const publicKey = Buffer.from(ml_dsa44.keygen(Buffer.from(seed, 'hex')).publicKey).toString('hex');
  const env = { TEST_MODE_APPROVER_SECRET: approver.secret(), TEST_MODE_PQ_SECRET: seed };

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
