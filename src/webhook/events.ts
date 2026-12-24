import { STELLAR_DOMAIN, chainOfDomain } from '../burn/chains.ts';
import type { DeskItem } from '../demo/demo.ts';
import type { Deposit, Settled } from '../recovery/types.ts';
import { formatUsdc } from '../recovery/usdc.ts';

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

const event = (type: string, created: number, data: Record<string, string>): WebhookEvent => ({
  id: `${type}:${data['txHash'] ?? data['settlementTx'] ?? ''}`,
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
    ...(sender !== '' && !sender.startsWith('unknown') && { sender }),
    ...(name !== undefined && { sourceChain: name }),
    ...(sourceTx !== undefined && { sourceTx }),
  };
}

export function settlementEvents(
  settled: Settled,
  at: number,
  base: Record<string, string>,
  origin: Record<string, string>,
): WebhookEvent[] {
  const customer = settled.customerId !== undefined && { customerId: settled.customerId };
  const unmatched = (type: string, settlementTx: string): WebhookEvent =>
    event(`unmatched_deposit.${type}`, at, { ...base, ...origin, ...customer, settlementTx });
  if (settled.kind === 'refund') return [unmatched('refunded', settled.txHash)];
  if (settled.kind === 'credit') return [unmatched('credited', settled.txHash)];
  if (settled.kind !== 'release') return [];
  return [
    ...(settled.creditTx === undefined ? [] : [unmatched('credited', settled.creditTx)]),
    event('deposit.released', at, {
      ...base,
      ...customer,
      ...(settled.to !== undefined && { to: settled.to }),
      settlementTx: settled.txHash,
    }),
  ];
}

export function eventsOf(items: readonly DeskItem[], source: Source): WebhookEvent[] {
  return items.flatMap((item): WebhookEvent[] => {
    const { deposit } = item;
    if (item.status === 'own') return [];
    const base = { txHash: deposit.txHash, amount: formatUsdc(deposit.amount), ...source };
    const origin = originOf(deposit);
    const first =
      item.status === 'paid'
        ? event('deposit.credited', deposit.ledgerTime, { ...base, customerId: String(item.customerId) })
        : event('unmatched_deposit.received', deposit.ledgerTime, {
            ...base,
            ...origin,
            reason: item.exception.explanation,
          });
    const settled = deposit.chain?.settled;
    return [first, ...(settled ? settlementEvents(settled, settled.at ?? deposit.ledgerTime, base, origin) : [])];
  });
}
