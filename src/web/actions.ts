import { STELLAR_EXPLORER } from '../burn/chains.ts';
import { escapeHtml, type StrayItem } from '../desk/html.ts';
import { refundRefusal } from '../recovery/decide.ts';
import { FailedError, RejectedError, VALID_SECONDS } from '../relayer/stellar.ts';
import { RECORDED, plainSettleError, type Settler } from '../refund/stellar.ts';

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

interface Signed {
  hash: string;
  url: string;
}

export type Outcome =
  | ({ ok: true } & Signed)
  | { ok: false; message: string; signed?: Signed; code?: string; refused?: true; unanswered?: true };

export const SENT_HOLD_SECONDS = VALID_SECONDS + 30;

export const LAPSED_HTML =
  '<span>The earlier transaction can no longer go through. If the deposit is still unmatched, you can approve it again.</span>';

export function releaseSent(sent: Map<string, number>, readFrom: number): string[] {
  const lapsed = [...sent].filter(([, at]) => readFrom - at >= SENT_HOLD_SECONDS).map(([tx]) => tx);
  for (const tx of lapsed) sent.delete(tx);
  return lapsed;
}

export function holdSent(sent: Map<string, number>, tx: string, now: number, retry: () => void): void {
  sent.set(tx, now);
  setTimeout(retry, (SENT_HOLD_SECONDS + 1) * 1000);
}

export async function perform(
  action: StrayAction,
  item: StrayItem,
  settler: Pick<Settler, 'settleRefund' | 'settleCredit'>,
  sending?: (hash: string) => void,
): Promise<Outcome> {
  const arrival = item.deposit.chain?.cctp;
  if (arrival === undefined) return { ok: false, message: 'The deposit has no arrival on chain.' };
  const signedOf = (hash: string): Signed => ({ hash, url: STELLAR_EXPLORER + hash });
  let signed: Signed | undefined;
  const onSigned = (hash: string): void => {
    signed = signedOf(hash);
    sending?.(hash);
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
      ...(error instanceof RejectedError && { refused: true }),
      ...(error instanceof RejectedError && error.code !== undefined && { code: error.code }),
    };
  }
}

export const reasonSentence = (message: string): string =>
  message
    .replace(/\n[\s\S]*/, '')
    .replace(/^Stellar transaction [0-9a-f]+ ended as FAILED$/, 'Stellar ran it and it failed')
    .replace(/\.?$/, '.');

export function outcomeHtml({ signed, unanswered, message }: Extract<Outcome, { ok: false }>): string {
  if (signed === undefined) {
    return unanswered
      ? `<span class="bad">${escapeHtml(message)}</span>`
      : `<span class="bad">Nothing was sent: ${escapeHtml(message)}</span>`;
  }
  const said = unanswered
    ? 'The transaction was sent and its result is unknown, so do not send it again.'
    : `The transaction did not go through. ${escapeHtml(reasonSentence(message))}`;
  return (
    `<span><span class="bad">${said}</span> <a href="${escapeHtml(signed.url)}" target="_blank" rel="noreferrer">` +
    `Check it on stellar.expert</a></span>`
  );
}
