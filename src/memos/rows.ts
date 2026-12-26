import type { horizon, Payment } from './horizon.ts';
import { STEADY_FROM } from '../recovery/steady.ts';
import { historyOf, ownerOf, type History, type Owner } from './owner.ts';

const SENDER_PAGES = 5;
const ENOUGH_DEPOSITS = 30;

type Ledger = ReturnType<typeof horizon>;

export function historiesBySender(deposits: readonly Payment[]): Map<string, History> {
  return new Map(
    Array.from(
      Map.groupBy(deposits, (d) => d.sender),
      ([sender, sent]) => [sender, historyOf(sent)],
    ),
  );
}

export type SenderRead = Awaited<ReturnType<Ledger['deposits']>>;

export function readSender(ledger: Ledger, account: string, deposit: Payment, least?: bigint): Promise<SenderRead> {
  const options = { cursor: deposit.token, maxPages: SENDER_PAGES, ...(least !== undefined && { least }) };
  return ledger.deposits(deposit.sender, account, options);
}

export function unlessNewMemos(found: Owner, { transactions: { size }, memos: distinct }: History): Owner {
  if (size < ENOUGH_DEPOSITS || (size - distinct.size) * 10 >= size) return found;
  return overBar(found);
}

export function overBar(found: Owner): Owner {
  const { answer, earlier, memos, withoutMemo = 0, historyCutOffAt } = found;
  if (answer !== 'possible' || earlier >= STEADY_FROM) return found;
  return { answer: 'unnamed', earlier, memos, withoutMemo, ...(historyCutOffAt !== undefined && { historyCutOffAt }) };
}

export function ownerFrom(
  sent: SenderRead,
  from: string,
  deposits: readonly Payment[],
  deposit: Payment,
  account: History = historyOf(deposits),
): Owner {
  const seen = [...deposits, ...(sent?.payments ?? [])].filter(
    (d) => d.token < deposit.token && d.sender === deposit.sender && d.hash !== deposit.hash,
  );
  const cutOffAt = sent === undefined ? from : sent.opened ? undefined : (sent.oldestAt ?? deposit.time);
  return unlessNewMemos(ownerOf(historyOf(seen), cutOffAt), account);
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
