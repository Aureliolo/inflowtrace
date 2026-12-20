import { CHAINS } from '../burn/chains.ts';
import { escapeHtml } from '../demo/page.ts';
import type { TestPayment } from '../worker/test-payment.ts';
import { MAX_OPEN_STRAYS, SANDBOX_FULL } from './sandbox-model.ts';

interface FetchResponse {
  ok: boolean;
  status: number;
  json(): Promise<unknown>;
}
export type Fetch = (url: string, init: { method: 'POST'; headers: Record<string, string>; body: string }) => Promise<FetchResponse>;

export type TestPaymentResult = ({ ok: true } & TestPayment) | { ok: false; status: number; message: string; retryAfter?: number };

export const NO_ANSWER = 'The test payment service did not answer. It may still be sending. Check Sandbox in a minute before trying again.';

export async function requestTestPayment(fetchFn: Fetch, endpoint: string, customerId?: bigint): Promise<TestPaymentResult> {
  const body = JSON.stringify(customerId === undefined ? {} : { customerId: String(customerId) });
  const response = await fetchFn(endpoint, { method: 'POST', headers: { 'content-type': 'application/json' }, body });
  const answer = (await response.json().catch(() => ({}))) as Partial<TestPayment> & { error?: string; retryAfter?: number };
  if (response.ok && answer.txHash && answer.customerId && answer.outcome) return { ok: true, txHash: answer.txHash, customerId: answer.customerId, outcome: answer.outcome };
  return { ok: false, status: response.status, message: answer.error ?? 'The test payment service did not answer.', ...(typeof answer.retryAfter === 'number' && { retryAfter: answer.retryAfter }) };
}

const DEFAULT_CUSTOMER = '7';

export const testPaymentBlock = (open: number | undefined, customerId: bigint | undefined): string | undefined => (open !== undefined && open >= MAX_OPEN_STRAYS && customerId === undefined ? SANDBOX_FULL : undefined);

export const testCustomer = (text: string, known: readonly string[]): bigint | undefined => {
  const id = text.trim() === '' ? DEFAULT_CUSTOMER : text.trim();
  return known.includes(id) ? BigInt(id) : undefined;
};

export const testPaymentDialog = (): string => `<dialog id="test-payment-dialog" aria-labelledby="test-payment-title"><form id="test-payment-form" method="dialog"><h2 id="test-payment-title">Send test payment</h2>
<label class="fld">Customer<input id="test-payment-customer" inputmode="numeric" value="7" autocomplete="off"><span class="hint" id="test-payment-hint" hidden>No such customer. Lands in Sandbox unmatched.</span></label>
<div class="hint">1.00 USDC on Ethereum Sepolia.</div>
<div class="hint" id="test-payment-block" role="status"></div>
<div class="res" id="test-payment-result" role="status" aria-live="polite"></div>
<div class="dfoot"><button class="btn" type="button" id="test-payment-cancel">Cancel</button><button class="btn primary" type="submit" id="test-payment-send">Send payment</button></div></form></dialog>`;

function wait(seconds: number): string {
  const [count, unit] = seconds >= 3600 ? [Math.ceil(seconds / 3600), 'hour'] : [Math.max(1, Math.ceil(seconds / 60)), 'minute'];
  return `${String(count)} ${unit}${count === 1 ? '' : 's'}`;
}

export function testPaymentHtml(result: TestPaymentResult): string {
  if (!result.ok) return `<span class="bad">${escapeHtml(result.status === 429 && result.retryAfter ? `${result.message} Try again in ${wait(result.retryAfter)}.` : result.message)}</span>`;
  const lands = result.outcome === 'paid' ? `It lands paid for customer ${escapeHtml(result.customerId)}.` : 'It lands in Sandbox unmatched.';
  return `Test payment sent. <a href="${escapeHtml(CHAINS['ethereum-sepolia'].explorer + result.txHash)}" target="_blank" rel="noreferrer">Burn on Ethereum Sepolia</a>. It arrives in about 5 minutes. ${lands}`;
}

export const answerTestPayment = (fetchFn: Fetch, endpoint: string, customerId: bigint | undefined): Promise<TestPaymentResult> =>
  requestTestPayment(fetchFn, endpoint, customerId).catch((): TestPaymentResult => ({ ok: false, status: 0, message: NO_ANSWER }));

export async function sendTestPayment(fetchFn: Fetch, endpoint: string, customerId: bigint | undefined): Promise<string> {
  return testPaymentHtml(await answerTestPayment(fetchFn, endpoint, customerId));
}