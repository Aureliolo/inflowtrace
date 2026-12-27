import { formatUnits } from 'viem';
import { CHAINS, USDC_DECIMALS } from '../burn/chains.ts';
import { U64_MAX } from '../cctp.ts';
import { escapeHtml } from '../desk/html.ts';
import { VISITOR_DAILY } from '../worker/send-lock.ts';
import type { Availability, TestPayment } from '../worker/test-payment.ts';
import { TEST_AMOUNT_UNITS, TEST_INVOICE_UNITS, TEST_LARGE_UNITS } from './sandbox-model.ts';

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
  large = false,
): Promise<TestPaymentResult> {
  const body = JSON.stringify({
    ...(customerId !== undefined && { customerId: String(customerId) }),
    ...(large && { large }),
  });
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

export type Check = Partial<Pick<Availability, 'customerId' | 'left'>> & Pick<Availability, 'refused'>;

export const UNCHECKED = 'The test payment service could not be asked. The desk asks again in a minute.';

export const NO_CONNECTION = 'There is no connection. The desk asks again when it returns.';

export async function checkTestPayment(
  getFn: (url: string) => Promise<Pick<FetchResponse, 'ok' | 'status' | 'json'>>,
  endpoint: string,
): Promise<Check> {
  try {
    const response = await getFn(endpoint);
    const body = (await response.json()) as Availability & { error?: string; retryAfter?: number };
    return response.ok
      ? body
      : { refused: { status: response.status, error: body.error ?? UNCHECKED, retryAfter: body.retryAfter ?? 60 } };
  } catch {
    const offline = (navigator as Partial<Navigator>).onLine === false;
    return { refused: { status: 0, error: offline ? NO_CONNECTION : UNCHECKED, retryAfter: 60 } };
  }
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

export const BAD_ID = 'Use a whole number, such as 443.';

const NEAR_NOBODY = 999n;
export const NEAR_NOBODY_HINT = '999 is close to no customer ID, so the desk suggests a refund.';

export function testPaymentHint(customerId: bigint | undefined, stray: boolean, empty = false, name = ''): string {
  if (customerId === undefined) return BAD_ID;
  if (stray) return customerId === NEAR_NOBODY ? `${NO_SUCH_CUSTOMER} ${NEAR_NOBODY_HINT}` : NO_SUCH_CUSTOMER;
  return empty ? `Left empty, it goes to customer ID ${String(customerId)}.` : `Will be credited to ${name}.`;
}

export const testLeft = (left?: number): string =>
  `Each internet connection can send ${String(VISITOR_DAILY)} test payments a day.` +
  (left === undefined ? '' : ` ${String(left)} left today.`);

export const testCustomer = (text: string, known: readonly string[]): bigint | undefined => {
  const id = text.trim() === '' ? (known[0] ?? '') : text.trim();
  return /^\d{1,20}$/.test(id) && BigInt(id) <= U64_MAX ? BigInt(id) : undefined;
};

export function testAmount(customerId: bigint | undefined, large = false): string {
  if (customerId === undefined) return '';
  const usual = customerId === BigInt(TEST_CUSTOMER) ? TEST_INVOICE_UNITS : TEST_AMOUNT_UNITS;
  const units = large ? TEST_LARGE_UNITS : usual;
  return `Sends ${usdcText(formatUnits(units, USDC_DECIMALS))} USDC from Ethereum Sepolia.`;
}

export const CHECKING = 'Checking whether a payment can be sent now.';

const TRY_AGAIN = ' <button class="btn" type="button">Try again</button>';

const withWaiting = (why: string, hasOpen: boolean): string =>
  hasOpen ? `<span>${why} <a href="#sandbox">Settle the open deposit in Test mode</a>.</span>` : why;

export const testRefusal = (refused: Availability['refused'], stray: boolean, hasOpen: boolean): string =>
  !refused || (refused.status === 409 && !stray)
    ? ''
    : withWaiting(`<span class="bad">${escapeHtml(refused.error)}</span>`, hasOpen);

export const STILL_CHECKING = 'Still checking. This can take half a minute.';

function checking(waited: number): string {
  if (waited < 4) return `<span>${CHECKING}</span>`;
  const again = waited < 10 ? '' : TRY_AGAIN;
  return `<span>${STILL_CHECKING}${again}</span>`;
}

export function sendNote(
  check: Check | undefined,
  held: boolean,
  stray: boolean,
  hasOpen: boolean,
  waited = 0,
): string {
  if (held) return withWaiting(`<span>${HOLD_HINT}</span>`, hasOpen);
  if (!check) return checking(waited);
  return testRefusal(check.refused, stray, hasOpen) + (check.refused?.status === 0 ? TRY_AGAIN : '');
}

export function testCountdown(seconds: number): string {
  if (seconds < 60) return 'You can send in under a minute.';
  const minutes = Math.ceil(seconds / 60);
  const hours = Math.floor(minutes / 60);
  const rest = `${String(minutes % 60)} min`;
  return `You can send in about ${hours > 0 ? `${String(hours)} h ${rest}` : rest}.`;
}

export const TEST_CUSTOMER = '443';

export const testPaymentDialog = (customerId = TEST_CUSTOMER): string =>
  `<dialog id="test-payment-dialog" aria-labelledby="test-payment-title">` +
  `<form id="test-payment-form" method="dialog"><h2 id="test-payment-title">Send test payment</h2>
<div class="fld"><label for="test-payment-customer">Customer ID</label>` +
  `<input id="test-payment-customer" inputmode="numeric" value="${escapeHtml(customerId)}" autocomplete="off" aria-describedby="test-payment-hint">` +
  `<div class="hint" id="test-payment-hint" role="status"></div>` +
  `</div>
<label class="dc-sw" id="test-payment-two" hidden><input type="checkbox" role="switch" id="test-payment-large">Send 2.00 USDC, which needs two approvers</label>
<div class="hint" id="test-payment-amount">${testAmount(testCustomer(customerId, []))}</div>
<div class="hint" id="test-payment-left">${testLeft()}</div>
<div class="res" id="test-payment-refused" role="status"></div><div class="hint" id="test-payment-wait"></div>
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
      ? `It will be credited to customer ${escapeHtml(result.customerId)}.`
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
  large?: boolean,
): Promise<TestPaymentResult> =>
  requestTestPayment(fetchFn, endpoint, customerId, large).catch((): TestPaymentResult => ({
    ok: false,
    status: 0,
    message: NO_ANSWER,
  }));
