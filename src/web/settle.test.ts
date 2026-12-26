import { describe, expect, it, vi } from 'vitest';
import { RECORDED } from '../refund/stellar.ts';
import { SANDBOX_DISABLED } from './sandbox-model.ts';
import { NO_SETTLE_ANSWER, requestSettlement } from './settle.ts';

const request = {
  treasury: 'C',
  deposit: 'a'.repeat(64),
  action: 'credit',
  customerId: '7',
  postQuantum: true,
} as const;
const answering = (status: number, body: unknown) =>
  vi.fn(() => Promise.resolve({ ok: status < 400, status, json: () => Promise.resolve(body) }));

describe('the settlement request', () => {
  it('posts the request as JSON and hands back the outcome', async () => {
    const fetchFn = answering(200, { ok: true, hash: 'h', url: 'u' });
    expect(await requestSettlement(fetchFn, 'https://relayer.example/settle', request)).toEqual({
      ok: true,
      hash: 'h',
      url: 'u',
    });
    expect(fetchFn).toHaveBeenCalledWith('https://relayer.example/settle', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(request),
    });
  });

  it('keeps a failed outcome as it came, with the hash of a signed transaction', async () => {
    const failed = { ok: false, message: 'late', signed: { hash: 'h', url: 'u' } };
    expect(await requestSettlement(answering(200, failed), 'x', request)).toEqual({ ...failed, kind: 'failed' });
  });

  it.each([
    ['recorded', { message: RECORDED }],
    ['disabled', { message: SANDBOX_DISABLED }],
    ['unanswered', { message: 'late', unanswered: true }],
  ])('reads an answer without a kind, from an older Worker, as %s', async (kind, said) => {
    const outcome = await requestSettlement(answering(200, { ok: false, ...said }), 'x', request);
    expect(outcome).toEqual({ ok: false, ...said, kind });
  });

  it('turns a refusal into a failed outcome with its reason', async () => {
    expect(await requestSettlement(answering(429, { error: 'Too many requests.' }), 'x', request)).toEqual({
      ok: false,
      message: 'Too many requests.',
      kind: 'failed',
    });
  });

  it('says it is unknown when the service does not answer or sends nothing readable', async () => {
    expect(
      await requestSettlement(
        vi.fn(() => Promise.reject(new Error('offline'))),
        'x',
        request,
      ),
    ).toEqual({ ok: false, kind: 'unanswered', message: NO_SETTLE_ANSWER, unanswered: true });
    const unreadable = vi.fn(() =>
      Promise.resolve({ ok: false, status: 502, json: () => Promise.reject(new Error('html')) }),
    );
    expect(await requestSettlement(unreadable, 'x', request)).toEqual({
      ok: false,
      kind: 'unanswered',
      message: NO_SETTLE_ANSWER,
      unanswered: true,
    });
  });
});
