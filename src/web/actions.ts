import { STELLAR_EXPLORER, chainOfDomain } from '../burn/chains.ts';
import { escapeHtml, type StrayItem } from '../demo/page.ts';
import { refundRefusal } from '../recovery/decide.ts';
import { plainSettleError, type Settler } from '../refund/stellar.ts';
import type { Wallet } from './freighter.ts';

export type StrayAction = { kind: 'refund' } | { kind: 'credit'; customerId: bigint };

/** What an approver can settle on chain for one open stray, the decision the desk suggests (or the approval names) first. */
export function actionsOf(item: StrayItem): StrayAction[] {
  const { deposit } = item;
  if ((item.state !== 'suggested' && item.state !== 'approved') || deposit.chain?.cctp === undefined || deposit.chain.settled !== undefined) return [];
  const preferred = item.approval?.signature === 'valid' ? item.approval.choice : item.choice;
  const credits = [...(preferred.kind === 'credit' ? [preferred.customerId] : []), ...item.candidates.map((c) => c.customerId)].map((customerId): StrayAction => ({ kind: 'credit', customerId }));
  const refund: StrayAction[] = refundRefusal(deposit.sourceChain, deposit.sender, deposit.amount) === undefined ? [{ kind: 'refund' }] : [];
  const all = preferred.kind === 'refund' ? [...refund, ...credits] : [...credits, ...refund];
  return all.filter((a, i) => all.findIndex((b) => b.kind === a.kind && (a.kind !== 'credit' || (b.kind === 'credit' && b.customerId === a.customerId))) === i);
}

function labelOf(action: StrayAction, item: StrayItem, suggested: boolean): string {
  const text = action.kind === 'refund' ? 'Refund to the payer' : `Credit ${item.candidates.find((c) => c.customerId === action.customerId)?.label ?? 'customer'} (id ${String(action.customerId)})`;
  return suggested ? `${text} (suggested)` : text;
}

/** The buttons of one stray, or nothing when the connected account is not an approver or there is nothing to settle. */
export function actionPanel(item: StrayItem, wallet: Wallet | undefined, register: (action: StrayAction) => string): string {
  if (wallet?.status !== 'approver') return '';
  const actions = actionsOf(item);
  const first = item.approval?.signature === 'valid' ? item.approval.choice : item.choice;
  const buttons = actions.map((a, i) => `<button type="button" data-action="${register(a)}">${escapeHtml(labelOf(a, item, i === 0 && first.kind !== 'hold' && first.kind !== 'review'))}</button>`);
  return buttons.length ? `<p class="actions">${buttons.join(' ')}</p>` : '';
}

export type Outcome = { ok: true; hash: string; url: string; next?: string } | { ok: false; message: string };

/** Sends the settle call for one stray through the wallet's signer. A refund is only half done, since the burn is still to be received on the source chain. */
export async function perform(action: StrayAction, item: StrayItem, settler: Pick<Settler, 'settleRefund' | 'settleCredit'>): Promise<Outcome> {
  const arrival = item.deposit.chain?.cctp;
  if (arrival === undefined) return { ok: false, message: 'The deposit has no arrival on chain.' };
  try {
    const hash = action.kind === 'refund' ? await settler.settleRefund(arrival.sourceDomain, arrival.nonce) : await settler.settleCredit(arrival.sourceDomain, arrival.nonce, action.customerId);
    const chain = chainOfDomain(item.deposit.sourceChain);
    return { ok: true, hash, url: STELLAR_EXPLORER + hash, ...(action.kind === 'refund' && chain ? { next: `inflowtrace receive-refund --chain ${chain} ${hash}` } : {}) };
  } catch (error) {
    return { ok: false, message: plainSettleError(error) };
  }
}

export function outcomeHtml(outcome: Outcome): string {
  if (!outcome.ok) return `<span class="bad">Nothing was sent: ${escapeHtml(outcome.message)}</span>`;
  const next = outcome.next ? ` The refund is burned on Stellar. To receive it on the source chain, run <code>${escapeHtml(outcome.next)}</code> with EVM_PRIVATE_KEY set.` : '';
  return `Settled on chain. <a href="${escapeHtml(outcome.url)}" target="_blank" rel="noreferrer">Open the transaction on stellar.expert</a>.${next}`;
}
