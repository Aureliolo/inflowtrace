import { STELLAR_DOMAIN, chainOfDomain } from '../burn/chains.ts';
import type { DeskItem } from '../desk/items.ts';
import type { Deposit, RecordedDecision, Settled } from '../recovery/types.ts';
import { formatUsdc } from '../recovery/usdc.ts';
import { namesSender } from '../recovery/address.ts';

export interface WebhookEvent {
  id: string;
  type: string;
  created: number;
  data: Record<string, string>;
}

export interface Source {
  treasury: string;
  network: string;
}

// The key names one payment: its source domain and nonce, else the chain event id of its transfer.
const event = (type: string, created: number, data: Record<string, string>, key: string): WebhookEvent => ({
  id: `${type}:${key}`,
  type,
  created,
  data,
});

export function originOf({
  sender,
  sourceChain,
  txHash,
  chain,
}: Pick<Deposit, 'sender' | 'sourceChain' | 'chain'> & { txHash?: string | undefined }): Record<string, string> {
  const domain = sourceChain === 'stellar' ? STELLAR_DOMAIN : sourceChain;
  const name = domain === STELLAR_DOMAIN ? 'stellar' : chainOfDomain(domain);
  const sourceTx = chain?.cctp?.burnTx ?? (name === 'stellar' ? txHash : undefined);
  return {
    ...(namesSender(sender) && { sender }),
    ...(name !== undefined && { sourceChain: name }),
    ...(sourceTx !== undefined && { sourceTx }),
  };
}

export function settlementEvents(
  settled: Settled,
  at: number,
  base: Record<string, string>,
  origin: Record<string, string>,
  key: string,
): WebhookEvent[] {
  const customer = settled.customerId !== undefined && { customerId: settled.customerId };
  const unmatched = (type: string, settlementTx: string, created = at): WebhookEvent =>
    event(`unmatched_deposit.${type}`, created, { ...base, ...origin, ...customer, settlementTx }, key);
  if (settled.kind === 'refund') return [unmatched('refunded', settled.txHash)];
  if (settled.kind === 'credit') return [unmatched('credited', settled.txHash)];
  if (settled.kind !== 'release') return [];
  return [
    ...(settled.creditTx === undefined ? [] : [unmatched('credited', settled.creditTx, settled.creditAt)]),
    event(
      'deposit.released',
      at,
      { ...base, ...customer, ...(settled.to !== undefined && { to: settled.to }), settlementTx: settled.txHash },
      key,
    ),
  ];
}

export function approvalEvents(
  decisions: readonly RecordedDecision[],
  at: number,
  base: Record<string, string>,
  origin: Record<string, string>,
  key: string,
): WebhookEvent[] {
  return decisions.map(({ approver, choice, ledger, began, at: recorded }) => {
    const target: Record<string, string> =
      choice.kind === 'credit'
        ? { customerId: choice.customerId }
        : choice.kind === 'refund'
          ? { burner: choice.burner }
          : { payoutAmount: formatUsdc(choice.amount), to: choice.to };
    return event(
      'deposit.approval_recorded',
      recorded ?? at,
      {
        ...base,
        ...origin,
        choice: choice.kind,
        ...target,
        approver: approver.id,
        approverKind: approver.kind,
        secondApprovalNeeded: 'true',
      },
      [key, approver.id, choice.kind, ...Object.values(target), String(began ?? ledger)].join(':'),
    );
  });
}

export function eventsOf(items: readonly DeskItem[], source: Source): WebhookEvent[] {
  return items.flatMap((item): WebhookEvent[] => {
    const { deposit } = item;
    if (item.status === 'own' || deposit.chain?.unread) return [];
    const base = { txHash: deposit.txHash, amount: formatUsdc(deposit.amount), ...source };
    const origin = originOf(deposit);
    const cctp = deposit.chain?.cctp;
    const key = cctp ? `${String(cctp.sourceDomain)}:${cctp.nonce}` : (deposit.chain?.eventId ?? deposit.txHash);
    const first =
      item.status === 'paid'
        ? event('deposit.credited', deposit.ledgerTime, { ...base, customerId: String(item.customerId) }, key)
        : event(
            'unmatched_deposit.received',
            deposit.ledgerTime,
            { ...base, ...origin, reason: item.exception.explanation },
            key,
          );
    const settled = deposit.chain?.settled;
    return [
      first,
      ...approvalEvents(deposit.decisions ?? [], deposit.ledgerTime, base, origin, key),
      ...(settled ? settlementEvents(settled, settled.at ?? deposit.ledgerTime, base, origin, key) : []),
    ];
  });
}
