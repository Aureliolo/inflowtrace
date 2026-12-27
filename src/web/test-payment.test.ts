import { describe, expect, it, vi } from 'vitest';
import deployments from '../../data/deployments.json' with { type: 'json' };
import { SANDBOX_FULL } from './sandbox-model.ts';
import {
  BAD_ID,
  checkTestPayment,
  testAmount,
  testCountdown,
  testRefusal,
  sendNote,
  CHECKING,
  STILL_CHECKING,
  HOLD_HINT,
  HOLD_MS,
  holdAfter,
  answerTestPayment,
  pokeRelay,
  requestTestPayment,
  NO_CONNECTION,
  NO_SUCH_CUSTOMER,
  NEAR_NOBODY_HINT,
  testCustomer,
  testPaymentDialog,
  testPaymentHint,
  testPaymentHtml,
  TEST_CUSTOMER,
  UNCHECKED,
  type Fetch,
} from './test-payment.ts';

const answer = (status: number, body: unknown) =>
  vi.fn(() => Promise.resolve({ ok: status < 400, status, json: () => Promise.resolve(body) }));

describe('a 2.00 USDC test payment', () => {
  it('asks the service for a large one and says what it sends', async () => {
    const bodies: string[] = [];
    await requestTestPayment(
      (_url, init) => {
        bodies.push(init.body);
        return Promise.resolve({ ok: false, status: 400, json: () => Promise.resolve({}) });
      },
      'https://relayer.example/test-payment',
      443n,
      true,
    );
    expect(bodies).toEqual(['{"customerId":"443","large":true}']);
    expect(testAmount(443n, true)).toBe('Sends 2.00 USDC from Ethereum Sepolia.');
    expect(testPaymentDialog()).toContain('id="test-payment-large"');
  });
});

describe('requestTestPayment', () => {
  it('posts the id as a string and returns the burn', async () => {
    const fetchFn = answer(200, { txHash: '0xab', customerId: '7', outcome: 'paid', amount: '1' });
    await expect(requestTestPayment(fetchFn, 'https://relayer.example/test-payment', 7n)).resolves.toEqual({
      ok: true,
      txHash: '0xab',
      customerId: '7',
      outcome: 'paid',
      amount: '1',
    });
    expect(fetchFn).toHaveBeenCalledWith('https://relayer.example/test-payment', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{"customerId":"7"}',
    });
  });

  it('posts an empty object when no id is named', async () => {
    const fetchFn = answer(200, { txHash: '0xab', customerId: '443', outcome: 'stray', amount: '1.35' });
    await requestTestPayment(fetchFn, 'https://relayer.example/test-payment');
    expect(fetchFn).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({ body: '{}' }));
  });

  it('returns the status and message of a refusal', async () => {
    await expect(
      requestTestPayment(answer(429, { error: 'Slow down.' }), 'https://relayer.example/test-payment'),
    ).resolves.toEqual({ ok: false, status: 429, message: 'Slow down.' });
  });

  it('survives an answer that is not JSON', async () => {
    const fetchFn = vi.fn(() =>
      Promise.resolve({ ok: false, status: 502, json: () => Promise.reject(new Error('no')) }),
    );
    await expect(requestTestPayment(fetchFn, 'https://relayer.example/test-payment')).resolves.toMatchObject({
      ok: false,
      status: 502,
    });
  });
});

describe('testPaymentHint', () => {
  it('names a bad ID or an unknown customer, and nothing for a listed one', () => {
    expect(testPaymentHint(888n, true)).toBe(NO_SUCH_CUSTOMER);
    expect(testPaymentHint(undefined, false)).toBe(BAD_ID);
    expect(testPaymentHint(7n, false, false, 'Alice Ltd')).toBe('Will be credited to Alice Ltd.');
    expect(testPaymentHint(7n, false, true)).toBe('Left empty, it goes to customer ID 7.');
  });

  it('says why the desk suggests a refund for customer ID 999 only', () => {
    expect(testPaymentHint(999n, true)).toBe(`${NO_SUCH_CUSTOMER} ${NEAR_NOBODY_HINT}`);
    expect(testPaymentHint(443n, true)).toBe(NO_SUCH_CUSTOMER);
  });
});

const sendTestPayment = async (fetchFn: Fetch, endpoint: string, customerId: bigint | undefined): Promise<string> =>
  testPaymentHtml(await answerTestPayment(fetchFn, endpoint, customerId));

describe('the test payment answer', () => {
  const endpoint = 'https://relayer.example/test-payment';

  it('names customer 7 and links the burn on the Ethereum Sepolia explorer', async () => {
    const fetchFn = answer(200, { txHash: '0xab', customerId: '7', outcome: 'paid', amount: '1' });
    const html = await sendTestPayment(fetchFn, endpoint, 7n);
    expect(fetchFn).toHaveBeenCalledWith(endpoint, expect.objectContaining({ body: '{"customerId":"7"}' }));
    expect(html).toContain('href="https://sepolia.etherscan.io/tx/0xab"');
    expect(html).toContain('arrives in about 2 minutes, at least 1.00 USDC');
    expect(html).toContain('will be credited to customer 7');
  });

  it('sends no id when none is named and says it lands as a stray', async () => {
    const fetchFn = answer(200, { txHash: '0xcd', customerId: '443', outcome: 'stray', amount: '1.35' });
    const html = await sendTestPayment(fetchFn, endpoint, undefined);
    expect(fetchFn).toHaveBeenCalledWith(endpoint, expect.objectContaining({ body: '{}' }));
    expect(html).toContain('Test mode unmatched');
    expect(html).toContain('at least 1.35 USDC');
  });

  it('shows the refusal text as it is, escaped', async () => {
    expect(await sendTestPayment(answer(429, { error: 'Slow down <now>.' }), endpoint, 7n)).toBe(
      '<span class="bad">Slow down &lt;now&gt;.</span>',
    );
  });

  it('says nothing was sent when the service says so, and does not hold Send', async () => {
    const text = 'The test payment could not be sent, so nothing was sent. Try again later.';
    const result = await answerTestPayment(answer(502, { error: text, nothingSent: true }), endpoint, 7n);
    expect(testPaymentHtml(result)).toBe(`<span class="bad">${text}</span>`);
    expect(holdAfter(result, 1000)).toBeUndefined();
  });

  it('shows no second message beside the hold hint when the burn may have gone out', async () => {
    expect(await sendTestPayment(answer(502, { error: 'The test payment may still be sending.' }), endpoint, 7n)).toBe(
      '',
    );
    expect(await sendTestPayment(() => Promise.reject(new Error('dns')), endpoint, 7n)).toBe('');
  });

  it('holds Send for ten minutes when the answer is lost or the burn may have gone out, and not for a plain refusal', async () => {
    const lost = await answerTestPayment(() => Promise.reject(new Error('dns')), endpoint, 7n);
    expect(holdAfter(lost, 1000)).toBe(1000 + HOLD_MS);
    expect(
      holdAfter(
        await answerTestPayment(answer(502, { error: 'The test payment could not be sent right now.' }), endpoint, 7n),
        1000,
      ),
    ).toBe(1000 + HOLD_MS);
    for (const status of [409, 429, 503])
      expect(holdAfter(await answerTestPayment(answer(status, { error: 'No.' }), endpoint, 7n), 1000)).toBeUndefined();
    expect(
      holdAfter(
        await answerTestPayment(
          answer(200, { txHash: '0xab', customerId: '7', outcome: 'paid', amount: '1' }),
          endpoint,
          7n,
        ),
        1000,
      ),
    ).toBeUndefined();
  });

  it.each([200, 500, 503, 524])('holds Send when a %i answer cannot be read', async (status) => {
    const unreadable = () =>
      Promise.resolve({ ok: status < 400, status, json: () => Promise.reject(new Error('html')) });
    const result = await answerTestPayment(unreadable, endpoint, 7n);
    expect(holdAfter(result, 1000)).toBe(1000 + HOLD_MS);
    expect(testPaymentHtml(result)).toBe('');
  });

  it.each([
    [60, 'Try again in 1 minute.'],
    [600, 'Try again in 10 minutes.'],
    [3600, 'Try again in 1 hour.'],
  ])('names when to try again for a 429 with a wait of %i seconds', async (retryAfter, text) => {
    expect(
      await sendTestPayment(answer(429, { error: 'One test payment every 10 minutes.', retryAfter }), endpoint, 7n),
    ).toBe(`<span class="bad">One test payment every 10 minutes. ${text}</span>`);
  });

  it('adds no wait to a refusal that is not a 429', async () => {
    expect(await sendTestPayment(answer(409, { error: SANDBOX_FULL, retryAfter: 60 }), endpoint, undefined)).toBe(
      `<span class="bad">${SANDBOX_FULL}</span>`,
    );
    expect(SANDBOX_FULL).toContain('Settle one of them first, or clear the customer ID to pay a real one.');
  });

  it('defaults to a customer the sandbox never issued, so the payment lands unmatched', () => {
    expect(deployments.sandbox.customerIds).not.toContain(TEST_CUSTOMER);
    expect(testPaymentDialog()).toContain(`value="${TEST_CUSTOMER}"`);
  });

  it('asks who it is for with a customer number, and sends an unknown customer for any other number', () => {
    const dialog = testPaymentDialog('7');
    expect(dialog).toContain('id="test-payment-customer"');
    expect(dialog).toContain('<label for="test-payment-customer">Customer ID</label>');
    expect(dialog).toContain('Sends 1.00 USDC from Ethereum Sepolia.');
    expect(dialog).toContain('Each internet connection can send 2 test payments a day.');
    expect(dialog).toContain('value="7"');
    expect(dialog.match(/class="hint"/g)).toHaveLength(4);
    expect(dialog).not.toContain('test-payment-block');
    expect(dialog).toContain('aria-live="polite"');
    const known = ['7', '43', '258'];
    expect(testCustomer(' 7 ', known)).toBe(7n);
    expect(testCustomer('43', known)).toBe(43n);
    expect(testCustomer('', known)).toBe(7n);
    expect(testCustomer('', [])).toBeUndefined();
    expect(testCustomer('888', known)).toBe(888n);
    for (const bad of ['abc', '-1', '1.5', '18446744073709551616']) expect(testCustomer(bad, known)).toBeUndefined();
  });

  it('names the amount for what is typed', () => {
    expect(testAmount(443n)).toBe('Sends 1.35 USDC from Ethereum Sepolia.');
    expect(testAmount(888n)).toBe('Sends 1.00 USDC from Ethereum Sepolia.');
    expect(testAmount(undefined)).toBe('');
  });
});

describe('asking before the press', () => {
  const full = { status: 409, error: SANDBOX_FULL };

  const check = (fetchFn: Parameters<typeof checkTestPayment>[0]) =>
    checkTestPayment(fetchFn, 'https://r.example/test-payment');

  it('reads the answer', async () => {
    await expect(check(answer(200, { customerId: '999' }))).resolves.toEqual({ customerId: '999' });
  });

  it('turns a failed check into a refusal that is asked again', async () => {
    await expect(check(answer(429, { error: 'Too many requests.', retryAfter: 30 }))).resolves.toEqual({
      refused: { status: 429, error: 'Too many requests.', retryAfter: 30 },
    });
    await expect(check(answer(502, {}))).resolves.toEqual({
      refused: { status: 502, error: UNCHECKED, retryAfter: 60 },
    });
    await expect(check(() => Promise.reject(new Error('dns')))).resolves.toEqual({
      refused: { status: 0, error: UNCHECKED, retryAfter: 60 },
    });
  });

  it('says at once that there is no connection when the browser is offline', async () => {
    vi.stubGlobal('navigator', { onLine: false });
    await expect(check(() => Promise.reject(new Error('offline')))).resolves.toEqual({
      refused: { status: 0, error: NO_CONNECTION, retryAfter: 60 },
    });
  });

  it('gives a reason by the button while it is checking or held, and points to the waiting deposit', () => {
    expect(sendNote(undefined, false, false, false)).toBe(`<span>${CHECKING}</span>`);
    expect(sendNote(undefined, false, false, false, 4)).toBe(`<span>${STILL_CHECKING}</span>`);
    expect(STILL_CHECKING).toBe('Still checking. This can take half a minute.');
    expect(sendNote(undefined, false, false, false, 10)).toContain('>Try again</button>');
    const unasked = { refused: { status: 0, error: UNCHECKED, retryAfter: 60 } };
    expect(sendNote(unasked, false, false, false)).toContain('>Try again</button>');
    expect(sendNote(undefined, false, false, true)).toBe(`<span>${CHECKING}</span>`);
    expect(sendNote(undefined, false, false, true, 4)).not.toContain('<a ');
    expect(sendNote({}, true, false, true)).toContain(HOLD_HINT);
    expect(sendNote({}, true, false, true)).toContain('<a href="#sandbox">');
    expect(sendNote({}, false, false, true)).toBe('');
  });

  it('says why, points to an open deposit, and lets an issued customer past a full Test mode', () => {
    expect(testRefusal(full, true, true)).toContain(
      `<span><span class="bad">${SANDBOX_FULL}</span> <a href="#sandbox">Settle the open deposit in Test mode</a>`,
    );
    expect(testRefusal(full, true, true)).not.toContain('You send nothing');
    expect(testRefusal(full, true, false)).not.toContain('<a ');
    expect(testRefusal(full, false, true)).toBe('');
    expect(testRefusal(undefined, true, true)).toBe('');
  });

  it('counts the wait down', () => {
    expect(testCountdown(599)).toBe('You can send in about 10 min.');
    expect(testCountdown(540)).toBe('You can send in about 9 min.');
    expect(testCountdown(59)).toBe('You can send in under a minute.');
    expect(testCountdown(16_236)).toBe('You can send in about 4 h 31 min.');
  });
});

describe('poking the relay after a test payment', () => {
  const response = (body: object, ok = true) => ({ ok, status: ok ? 200 : 429, json: () => Promise.resolve(body) });
  const pause = () => Promise.resolve();

  it('asks again until the relay says done', async () => {
    const fetchFn = vi
      .fn()
      .mockResolvedValueOnce(response({ done: false }))
      .mockResolvedValueOnce(response({ done: true }));
    expect(await pokeRelay(fetchFn, 'https://r.example/relay', '0xab', pause)).toBe(true);
    expect(fetchFn).toHaveBeenCalledTimes(2);
    expect(fetchFn.mock.calls[0]?.[0]).toBe('https://r.example/relay?chain=ethereum-sepolia&tx=0xab');
  });

  it('stops on a refusal and gives up after its tries', async () => {
    const refused = vi.fn().mockResolvedValue(response({}, false));
    expect(await pokeRelay(refused, 'https://r.example/relay', '0xab', pause)).toBe(false);
    expect(refused).toHaveBeenCalledTimes(1);
    const waiting = vi.fn().mockResolvedValue(response({ done: false }));
    expect(await pokeRelay(waiting, 'https://r.example/relay', '0xab', pause)).toBe(false);
    expect(waiting).toHaveBeenCalledTimes(12);
  });
});
