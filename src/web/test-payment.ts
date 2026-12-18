import type { TestPayment } from '../worker/test-payment.ts';

interface FetchResponse {
  ok: boolean;
  status: number;
  json(): Promise<unknown>;
}
type Fetch = (url: string, init: { method: 'POST'; headers: Record<string, string>; body: string }) => Promise<FetchResponse>;

export type TestPaymentResult = ({ ok: true } & TestPayment) | { ok: false; status: number; message: string };

export async function requestTestPayment(fetchFn: Fetch, endpoint: string, customerId?: bigint): Promise<TestPaymentResult> {
  const body = JSON.stringify(customerId === undefined ? {} : { customerId: String(customerId) });
  const response = await fetchFn(endpoint, { method: 'POST', headers: { 'content-type': 'application/json' }, body });
  const answer = (await response.json().catch(() => ({}))) as Partial<TestPayment> & { error?: string };
  if (response.ok && answer.txHash && answer.customerId && answer.outcome) return { ok: true, txHash: answer.txHash, customerId: answer.customerId, outcome: answer.outcome };
  return { ok: false, status: response.status, message: answer.error ?? 'The test payment service did not answer.' };
}
