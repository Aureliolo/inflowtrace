import type { SettleRequest } from '../worker/settle.ts';
import { RECORDED } from '../refund/stellar.ts';
import type { Outcome } from './actions.ts';
import { SANDBOX_DISABLED } from './sandbox-model.ts';
import type { Fetch } from './test-payment.ts';

export const NO_SETTLE_ANSWER =
  'The Test mode service did not answer, so the transaction may have been sent. Do not send it again. Reload the page to see the result.';

type Failure = Extract<Outcome, { ok: false }>;

// The Worker of the previous deploy answers without a kind.
function withKind(outcome: Outcome): Outcome {
  if (outcome.ok) return outcome;
  const answered: Omit<Failure, 'kind'> & Partial<Pick<Failure, 'kind'>> = outcome;
  const { kind, message, unanswered } = answered;
  if (kind !== undefined) return outcome;
  if (unanswered) return { ...answered, kind: 'unanswered' };
  if (message === RECORDED) return { ...answered, kind: 'recorded' };
  return { ...answered, kind: message === SANDBOX_DISABLED ? 'disabled' : 'failed' };
}

export async function requestSettlement(fetchFn: Fetch, endpoint: string, request: SettleRequest): Promise<Outcome> {
  try {
    const response = await fetchFn(endpoint, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(request),
    });
    const answer = (await response.json().catch(() => ({}))) as Partial<Outcome> & { error?: string };
    if (typeof answer.ok === 'boolean') return withKind(answer as Outcome);
    if (typeof answer.error === 'string') return { ok: false, kind: 'failed', message: answer.error };
    return { ok: false, kind: 'unanswered', message: NO_SETTLE_ANSWER, unanswered: true };
  } catch {
    return { ok: false, kind: 'unanswered', message: NO_SETTLE_ANSWER, unanswered: true };
  }
}
