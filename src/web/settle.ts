import type { SettleRequest } from '../worker/settle.ts';
import type { Outcome } from './actions.ts';
import type { Fetch } from './test-payment.ts';

export const NO_SETTLE_ANSWER =
  'The Test mode service did not answer, so the transaction may have been sent. Do not send it again. Reload the page to see the result.';

export async function requestSettlement(fetchFn: Fetch, endpoint: string, request: SettleRequest): Promise<Outcome> {
  try {
    const response = await fetchFn(endpoint, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(request),
    });
    const answer = (await response.json().catch(() => ({}))) as Partial<Outcome> & { error?: string };
    if (typeof answer.ok === 'boolean') return answer as Outcome;
    if (typeof answer.error === 'string') return { ok: false, message: answer.error };
    return { ok: false, message: NO_SETTLE_ANSWER, unanswered: true };
  } catch {
    return { ok: false, message: NO_SETTLE_ANSWER, unanswered: true };
  }
}
