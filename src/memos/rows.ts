import type { horizon, Payment } from './horizon.ts';
import { STEADY_FROM } from '../recovery/rank.ts';
import { historyOf, ownerOf, type Owner } from './owner.ts';

const SENDER_PAGES = 5;
const ENOUGH_DEPOSITS = 30;

type Ledger = ReturnType<typeof horizon>;

export function memosInWindow(deposits: readonly Payment[], sender: string): number {
  return historyOf(deposits.filter((d) => d.sender === sender)).memos.size;
}

export type SenderRead = Awaited<ReturnType<Ledger['deposits']>>;

export function readSender(ledger: Ledger, account: string, deposit: Payment): Promise<SenderRead> {
  return ledger.deposits(deposit.sender, account, { cursor: deposit.token, maxPages: SENDER_PAGES });
}

export function unlessNewMemos(found: Owner, deposits: number, distinct: number): Owner {
  const { answer, earlier, memos, historyCutOffAt } = found;
  if (answer !== 'possible' || earlier >= STEADY_FROM) return found;
  if (deposits < ENOUGH_DEPOSITS || (deposits - distinct) * 10 >= deposits) return found;
  return { answer: 'unknown', earlier, memos, ...(historyCutOffAt !== undefined && { historyCutOffAt }) };
}

export function ownerFrom(sent: SenderRead, from: string, deposits: readonly Payment[], deposit: Payment): Owner {
  const seen = [...deposits, ...(sent?.payments ?? [])].filter(
    (d) => d.token < deposit.token && d.sender === deposit.sender,
  );
  const cutOffAt = sent === undefined ? from : sent.opened ? undefined : (sent.oldestAt ?? deposit.time);
  const named = deposits.flatMap((d) => (d.token < deposit.token && d.memo !== null ? [d.memo] : []));
  return unlessNewMemos(ownerOf(historyOf(seen), cutOffAt), named.length, new Set(named).size);
}

export async function ownerOfDeposit(
  ledger: Ledger,
  account: string,
  from: string,
  deposits: readonly Payment[],
  deposit: Payment,
): Promise<Owner> {
  return ownerFrom(await readSender(ledger, account, deposit), from, deposits, deposit);
}
