import { CHAINS } from '../burn/chains.ts';
import { escapeHtml } from '../demo/page.ts';
import type { TestPayment } from '../worker/test-payment.ts';
import { MAX_OPEN_STRAYS, SANDBOX_FULL } from './sandbox-model.ts';

interface FetchResponse {
  ok: boolean;
  status: number;
  json(): Promise<unknown>;
}
export type Fetch = (
  url: string,
  init: { method: 'POST'; headers: Record<string, string>; body: string },
) => Promise<FetchResponse>;

export type TestPaymentResult =
  | ({ ok: true } & TestPayment)
  | { ok: false; status: number; message: string; retryAfter?: number; nothingSent?: boolean };

export const HOLD_MS = 600_000;

const NO_ANSWER = 'The test payment service did not answer.';

const mayBeSending = (result: TestPaymentResult): boolean =>
  !result.ok &&
  (result.status === 502
    ? result.nothingSent !== true
    : result.message === NO_ANSWER && (result.status < 300 || result.status >= 500));

export const holdAfter = (result: TestPaymentResult, now: number): number | undefined =>
  mayBeSending(result) ? now + HOLD_MS : undefined;

export const HOLD_HINT =
  'A test payment may still be sending. Send stays off for 10 minutes so a second one is not made by mistake. Check Test mode first.';

export async function requestTestPayment(
  fetchFn: Fetch,
  endpoint: string,
  customerId?: bigint,
): Promise<TestPaymentResult> {
  const body = JSON.stringify(customerId === undefined ? {} : { customerId: String(customerId) });
  const response = await fetchFn(endpoint, { method: 'POST', headers: { 'content-type': 'application/json' }, body });
  const answer = (await response.json().catch(() => ({}))) as Partial<TestPayment> & {
    error?: string;
    retryAfter?: number;
    nothingSent?: boolean;
  };
  if (response.ok && answer.txHash && answer.customerId && answer.outcome && answer.amount)
    return {
      ok: true,
      txHash: answer.txHash,
      customerId: answer.customerId,
      outcome: answer.outcome,
      amount: answer.amount,
    };
  return {
    ok: false,
    status: response.status,
    message: answer.error ?? NO_ANSWER,
    ...(typeof answer.retryAfter === 'number' && { retryAfter: answer.retryAfter }),
    ...(answer.nothingSent === true && { nothingSent: true }),
  };
}

const RELAY_TRIES = 12;

const RELAY_EVERY_MS = 10_000;

export async function pokeRelay(
  fetchFn: Fetch,
  endpoint: string,
  txHash: string,
  pause: (ms: number) => Promise<void>,
): Promise<boolean> {
  for (let tried = 0; tried < RELAY_TRIES; tried += 1) {
    await pause(RELAY_EVERY_MS);
    const response = await fetchFn(`${endpoint}?chain=ethereum-sepolia&tx=${txHash}`, {
      method: 'POST',
      headers: {},
      body: '',
    }).catch(() => undefined);
    const answer = (await response?.json().catch(() => ({}))) as { done?: boolean } | undefined;
    if (answer?.done === true) return true;
    if (response !== undefined && !response.ok) return false;
  }
  return false;
}

export const usdcText = (amount: string): string => Number(amount).toFixed(2);

export const NO_SUCH_CUSTOMER = 'No such customer. Lands in Test mode unmatched.';

export const testPaymentBlock = (open: number | undefined, customerId: bigint | undefined): string | undefined =>
  open !== undefined && open >= MAX_OPEN_STRAYS && customerId === undefined ? SANDBOX_FULL : undefined;

export const testPaymentHint = (open: number | undefined, customerId: bigint | undefined): string =>
  testPaymentBlock(open, customerId) ?? (customerId === undefined ? NO_SUCH_CUSTOMER : '');

export const testCustomer = (text: string, known: readonly string[]): bigint | undefined => {
  const id = text.trim() === '' ? known[0] : text.trim();
  return id !== undefined && known.includes(id) ? BigInt(id) : undefined;
};

export const TEST_CUSTOMER = '443';

export const testPaymentDialog = (customerId = TEST_CUSTOMER): string =>
  `<dialog id="test-payment-dialog" aria-labelledby="test-payment-title">` +
  `<form id="test-payment-form" method="dialog"><h2 id="test-payment-title">Send test payment</h2>
<div class="fld"><label for="test-payment-customer">Customer</label>` +
  `<input id="test-payment-customer" inputmode="numeric" value="${escapeHtml(customerId)}" autocomplete="off">` +
  `<div class="hint" id="test-payment-hint" role="status"></div>` +
  `</div>
<div class="hint">The amount is 1.00 USDC, or 1.35 USDC for the first payment of the day to an unknown ` +
  `customer, sent from Ethereum Sepolia.</div>
<div class="res" id="test-payment-result" role="status" aria-live="polite"></div>
<div class="dfoot"><button class="btn" type="button" id="test-payment-cancel">Cancel</button>` +
  `<button class="btn primary" type="submit" id="test-payment-send">Send payment</button></div></form></dialog>`;

function wait(seconds: number): string {
  const [count, unit] =
    seconds >= 3600 ? [Math.ceil(seconds / 3600), 'hour'] : [Math.max(1, Math.ceil(seconds / 60)), 'minute'];
  return `${String(count)} ${unit}${count === 1 ? '' : 's'}`;
}

export function testPaymentHtml(result: TestPaymentResult): string {
  if (mayBeSending(result)) return '';
  if (!result.ok)
    return (
      `<span class="bad">` +
      escapeHtml(
        result.status === 429 && result.retryAfter
          ? `${result.message} Try again in ${wait(result.retryAfter)}.`
          : result.message,
      ) +
      `</span>`
    );
  const lands =
    result.outcome === 'paid'
      ? `It lands paid for customer ${escapeHtml(result.customerId)}.`
      : 'It lands in Test mode unmatched.';
  return (
    `Test payment sent. <a href="${escapeHtml(CHAINS['ethereum-sepolia'].explorer + result.txHash)}" target="_blank" ` +
    `rel="noreferrer">Sent from Ethereum Sepolia</a>. It arrives in about 2 minutes, at least ` +
    `${usdcText(result.amount)} USDC after the bridge fee. ${lands}`
  );
}

export const answerTestPayment = (
  fetchFn: Fetch,
  endpoint: string,
  customerId: bigint | undefined,
): Promise<TestPaymentResult> =>
  requestTestPayment(fetchFn, endpoint, customerId).catch((): TestPaymentResult => ({
    ok: false,
    status: 0,
    message: NO_ANSWER,
  }));
