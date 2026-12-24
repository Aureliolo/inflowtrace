import { STELLAR_EXPLORER } from '../burn/chains.ts';
import { escapeHtml, type StrayItem } from '../demo/page.ts';
import { icon } from './icons.ts';
import { refundRefusal } from '../recovery/decide.ts';
import { FailedError, RejectedError, VALID_SECONDS } from '../relayer/stellar.ts';
import { RECORDED, plainSettleError, type Settler } from '../refund/stellar.ts';

export const approvalImportHtml = (): string =>
  `<details class="menu-pop"><summary class="btn">Import approval file</summary><div class="pop">` +
  `<label class="btn file">${icon('up')}Choose approval file<input id="approvals" type="file" ` +
  `accept="application/json,.json" aria-label="Signed approval file"></label>` +
  `<p class="muted">Load an approval that an approver signed on their own device. ` +
  `The file is read in this browser and never uploaded.</p></div></details>`;

export type StrayAction = { kind: 'refund' } | { kind: 'credit'; customerId: bigint };

export function actionsOf(item: StrayItem): StrayAction[] {
  const { deposit } = item;
  if (
    (item.state !== 'suggested' && item.state !== 'approved') ||
    deposit.chain?.cctp === undefined ||
    deposit.chain.settled !== undefined
  )
    return [];
  const preferred = item.approval?.signature === 'valid' ? item.approval.choice : item.choice;
  const listed = item.candidates.map((c) => c.customerId);
  const credits = [
    ...(preferred.kind === 'credit' && (item.approval?.signature === 'valid' || listed.includes(preferred.customerId))
      ? [preferred.customerId]
      : []),
    ...listed,
  ].map((customerId): StrayAction => ({ kind: 'credit', customerId }));
  const refund: StrayAction[] =
    !item.viaDepositAddress && refundRefusal(deposit.sourceChain, deposit.sender, deposit.amount) === undefined
      ? [{ kind: 'refund' }]
      : [];
  const all = preferred.kind === 'refund' ? [...refund, ...credits] : [...credits, ...refund];
  return all.filter(
    (a, i) =>
      all.findIndex(
        (b) => b.kind === a.kind && (a.kind !== 'credit' || (b.kind === 'credit' && b.customerId === a.customerId)),
      ) === i,
  );
}

export function suggestsFirst(item: StrayItem): boolean {
  const { kind } = item.approval?.signature === 'valid' ? item.approval.choice : item.choice;
  return kind !== 'hold' && kind !== 'review';
}

interface Signed {
  hash: string;
  url: string;
}

export type Outcome =
  ({ ok: true } & Signed) | { ok: false; message: string; signed?: Signed; code?: string; unanswered?: true };

export const SENT_HOLD_SECONDS = VALID_SECONDS + 30;

export const LAPSED_HTML =
  '<span>The earlier transaction can no longer go through. If the deposit is still unmatched, you can approve it again.</span>';

export function releaseSent(sent: Map<string, number>, readFrom: number): string[] {
  const lapsed = [...sent].filter(([, at]) => readFrom - at >= SENT_HOLD_SECONDS).map(([tx]) => tx);
  for (const tx of lapsed) sent.delete(tx);
  return lapsed;
}

export async function perform(
  action: StrayAction,
  item: StrayItem,
  settler: Pick<Settler, 'settleRefund' | 'settleCredit'>,
): Promise<Outcome> {
  const arrival = item.deposit.chain?.cctp;
  if (arrival === undefined) return { ok: false, message: 'The deposit has no arrival on chain.' };
  const signedOf = (hash: string): Signed => ({ hash, url: STELLAR_EXPLORER + hash });
  let signed: Signed | undefined;
  const onSigned = (hash: string): void => {
    signed = signedOf(hash);
  };
  try {
    const { hash, settled } =
      action.kind === 'refund'
        ? await settler.settleRefund(arrival.sourceDomain, arrival.nonce, onSigned)
        : await settler.settleCredit(arrival.sourceDomain, arrival.nonce, action.customerId, onSigned);
    if (!settled) return { ok: false, message: RECORDED, signed: signedOf(hash) };
    return { ok: true, ...signedOf(hash) };
  } catch (error) {
    return {
      ok: false,
      message: plainSettleError(error),
      ...(signed && { signed }),
      ...(signed && !(error instanceof RejectedError || error instanceof FailedError) && { unanswered: true }),
      ...(error instanceof RejectedError && error.code !== undefined && { code: error.code }),
    };
  }
}

export function outcomeHtml(outcome: Outcome, headline = 'Settled on chain.'): string {
  if (!outcome.ok) {
    const { signed, unanswered, message } = outcome;
    if (signed === undefined) {
      return unanswered
        ? `<span class="bad">${escapeHtml(message)}</span>`
        : `<span class="bad">Nothing was sent: ${escapeHtml(message)}</span>`;
    }
    const said = unanswered
      ? 'The transaction was sent and its result is unknown, so do not send it again.'
      : message === RECORDED
        ? message
        : `The transaction did not go through: ${escapeHtml(message)}.`;
    return (
      `<span><span class="bad">${said}</span> <a href="${escapeHtml(signed.url)}" target="_blank" rel="noreferrer">` +
      `Check it on stellar.expert</a></span>`
    );
  }
  return (
    `<span>${escapeHtml(headline)} <a href="${escapeHtml(outcome.url)}" target="_blank" rel="noreferrer">Open the ` +
    `transaction on stellar.expert</a></span>`
  );
}
