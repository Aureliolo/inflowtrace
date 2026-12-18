import { describe, expect, it, vi } from 'vitest';
import { requestTestPayment } from './test-payment.ts';

const answer = (status: number, body: unknown) => vi.fn(() => Promise.resolve({ ok: status < 400, status, json: () => Promise.resolve(body) }));

describe('requestTestPayment', () => {
  it('posts the id as a string and returns the burn', async () => {
    const fetchFn = answer(200, { txHash: '0xab', customerId: '7', outcome: 'paid' });
    await expect(requestTestPayment(fetchFn, 'https://relayer.example/test-payment', 7n)).resolves.toEqual({ ok: true, txHash: '0xab', customerId: '7', outcome: 'paid' });
    expect(fetchFn).toHaveBeenCalledWith('https://relayer.example/test-payment', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"customerId":"7"}' });
  });

  it('posts an empty object when no id is named', async () => {
    const fetchFn = answer(200, { txHash: '0xab', customerId: '443', outcome: 'stray' });
    await requestTestPayment(fetchFn, 'https://relayer.example/test-payment');
    expect(fetchFn).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({ body: '{}' }));
  });

  it('returns the status and message of a refusal', async () => {
    await expect(requestTestPayment(answer(429, { error: 'Slow down.' }), 'https://relayer.example/test-payment')).resolves.toEqual({ ok: false, status: 429, message: 'Slow down.' });
  });

  it('survives an answer that is not JSON', async () => {
    const fetchFn = vi.fn(() => Promise.resolve({ ok: false, status: 502, json: () => Promise.reject(new Error('no')) }));
    await expect(requestTestPayment(fetchFn, 'https://relayer.example/test-payment')).resolves.toMatchObject({ ok: false, status: 502 });
  });
});
