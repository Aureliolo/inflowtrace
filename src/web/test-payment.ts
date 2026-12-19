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

export const NO_ANSWER = 'The test payment service did not answer. It may still be sending. Check the Sandbox list in a minute before trying again.';

export async function requestTestPayment(fetchFn: Fetch, endpoint: string, customerId?: bigint): Promise<TestPaymentResult> {
  const body = JSON.stringify(customerId === undefined ? {} : { customerId: String(customerId) });
  const response = await fetchFn(endpoint, { method: 'POST', headers: { 'content-type': 'application/json' }, body });
  const answer = (await response.json().catch(() => ({}))) as Partial<TestPayment> & { error?: string; retryAfter?: number };
  if (response.ok && answer.txHash && answer.customerId && answer.outcome) return { ok: true, txHash: answer.txHash, customerId: answer.customerId, outcome: answer.outcome };
  return { ok: false, status: response.status, message: answer.error ?? 'The test payment service did not answer.', ...(typeof answer.retryAfter === 'number' && { retryAfter: answer.retryAfter }) };
}

export const TEST_CHOICES: readonly { label: string; customerId: bigint | undefined }[] = [
  { label: 'Pays customer 7', customerId: 7n },
  { label: 'Unknown customer', customerId: undefined },
];

export const testPaymentBlock = (open: number | undefined, choice: number): string | undefined => (open !== undefined && open >= MAX_OPEN_STRAYS && TEST_CHOICES[choice]?.customerId === undefined ? SANDBOX_FULL : undefined);

export const testPaymentForm = (): string => `<h3>Send a test payment</h3>
<p class="muted">Burns test USDC on Ethereum Sepolia and sends it to the receiver. The relayer then delivers it to Stellar.</p>
<fieldset class="choose"><legend>Who is it for?</legend>${TEST_CHOICES.map((c, i) => `<label><input type="radio" name="test-payment" value="${String(i)}"${i === 0 ? ' checked' : ''}>${escapeHtml(c.label)}</label>`).join('')}</fieldset>
<p class="actions"><button type="button" class="btn primary" id="test-payment-send">Send test payment</button></p>
<p class="muted" id="test-payment-block" role="status"></p>
<p class="res" id="test-payment-result" role="status" aria-live="polite"></p>`;

function wait(seconds: number): string {
  const [count, unit] = seconds >= 3600 ? [Math.ceil(seconds / 3600), 'hour'] : [Math.max(1, Math.ceil(seconds / 60)), 'minute'];
  return `${String(count)} ${unit}${count === 1 ? '' : 's'}`;
}

function testPaymentHtml(result: TestPaymentResult): string {
  if (!result.ok) return `<span class="bad">${escapeHtml(result.status === 429 && result.retryAfter ? `${result.message} Try again in ${wait(result.retryAfter)}.` : result.message)}</span>`;
  const lands = result.outcome === 'paid' ? `It lands paid for customer ${escapeHtml(result.customerId)}.` : 'It lands on the desk as a stray.';
  return `Test payment sent. <a href="${escapeHtml(CHAINS['ethereum-sepolia'].explorer + result.txHash)}" target="_blank" rel="noreferrer">Burn on Ethereum Sepolia</a>. It arrives in about 5 minutes. ${lands}`;
}

export async function sendTestPayment(fetchFn: Fetch, endpoint: string, choice: number): Promise<string> {
  const picked = TEST_CHOICES[choice];
  if (!picked) throw new Error('Pick who the test payment is for.');
  return testPaymentHtml(await requestTestPayment(fetchFn, endpoint, picked.customerId).catch((): TestPaymentResult => ({ ok: false, status: 0, message: NO_ANSWER })));
}
