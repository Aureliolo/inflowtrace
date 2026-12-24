import type { horizon, Payment } from './horizon.ts';
import { historyOf, ownerOf, type Owner } from './owner.ts';

const SENDER_PAGES = 5;

type Ledger = ReturnType<typeof horizon>;

export function memosInWindow(deposits: readonly Payment[], sender: string): number {
  return historyOf(deposits.filter((d) => d.sender === sender)).memos.size;
}

export async function ownerOfDeposit(
  ledger: Ledger,
  account: string,
  from: string,
  deposits: readonly Payment[],
  deposit: Payment,
): Promise<Owner> {
  const sent = await ledger.deposits(deposit.sender, account, { cursor: deposit.token, maxPages: SENDER_PAGES });
  const window = deposits.filter((d) => d.token < deposit.token);
  const seen = [...window, ...(sent?.payments ?? [])].filter((d) => d.sender === deposit.sender);
  const cutOffAt = sent === undefined ? from : sent.opened ? undefined : (sent.oldestAt ?? deposit.time);
  return ownerOf(historyOf(seen), cutOffAt);
}
