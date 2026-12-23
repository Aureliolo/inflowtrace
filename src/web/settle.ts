import type { SettleRequest } from '../worker/settle.ts';
import type { Outcome } from './actions.ts';
import type { Fetch } from './test-payment.ts';

export const NO_SETTLE_ANSWER =
  'the Test mode service did not answer. If a settlement ran, it shows on the desk after a refresh.';

export async function requestSettlement(fetchFn: Fetch, endpoint: string, request: SettleRequest): Promise<Outcome> {
  try {
    const response = await fetchFn(endpoint, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(request),
    });
    const answer = (await response.json().catch(() => ({}))) as Partial<Outcome> & { error?: string };
    if (typeof answer.ok === 'boolean') return answer as Outcome;
    return { ok: false, message: answer.error ?? NO_SETTLE_ANSWER };
  } catch {
    return { ok: false, message: NO_SETTLE_ANSWER };
  }
}
