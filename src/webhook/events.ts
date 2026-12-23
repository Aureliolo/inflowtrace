import type { DeskItem } from '../demo/demo.ts';
import { formatUsdc } from '../recovery/usdc.ts';

export interface WebhookEvent {
  id: string;
  type: string;
  created: number;
  data: Record<string, string>;
}

const event = (type: string, created: number, data: Record<string, string>): WebhookEvent => ({
  id: `${type}:${data['txHash'] ?? ''}`,
  type,
  created,
  data,
});

export function eventsOf(items: readonly DeskItem[]): WebhookEvent[] {
  return items.flatMap((item): WebhookEvent[] => {
    const { deposit } = item;
    const base = { txHash: deposit.txHash, amount: formatUsdc(deposit.amount) };
    if (item.status === 'paid')
      return [event('deposit.credited', deposit.ledgerTime, { ...base, customerId: String(item.customerId) })];
    if (item.status !== 'stray') return [];
    const received = event('unmatched_deposit.received', deposit.ledgerTime, {
      ...base,
      reason: item.exception.explanation,
    });
    const settled = deposit.chain?.settled;
    const at = settled?.at ?? deposit.ledgerTime;
    if (settled?.kind === 'refund')
      return [received, event('unmatched_deposit.refunded', at, { ...base, settlementTx: settled.txHash })];
    if (settled?.kind === 'credit' || settled?.kind === 'release')
      return [
        received,
        event('unmatched_deposit.credited', at, {
          ...base,
          ...(settled.customerId !== undefined && { customerId: settled.customerId }),
          settlementTx: settled.txHash,
        }),
      ];
    return [received];
  });
}
