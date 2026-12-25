import snapshotJson from '../../data/desk-snapshot.json?raw';
import { parseDeposits } from '../recovery/load.ts';
import type { RpcFetch } from '../scan/rpc.ts';
import type { WebConfig } from './config.ts';
import { readNewer, snapshotDesk } from './desk-model.ts';
import { billed } from './pay-model.ts';
import { customerInvoices, dateOf, paymentRows } from './payments.ts';

export interface AlreadyPaid {
  reference: string;
  date: string;
}

type Bill = AlreadyPaid | { reference: string; date?: undefined };

export async function alreadyPaid(
  fetchFn: RpcFetch,
  config: WebConfig,
  customerId: bigint,
  units: bigint,
  reference: string | undefined,
  snapshot = parseDeposits(snapshotJson),
): Promise<Bill | undefined> {
  const customer = config.customers.find((c) => c.id === customerId);
  const bill = billed(config, String(customerId), units, reference).filter((i) => !i.recurring);
  if (customer === undefined || bill.length === 0) return undefined;
  try {
    const { view } = await readNewer(fetchFn, config, await snapshotDesk(snapshot, config));
    const rows = paymentRows(view.items, config.treasury, config.customers, undefined, Date.now());
    const { open, settled } = customerInvoices(customer, rows);
    const due = bill.find((invoice) => open.includes(invoice));
    if (due) return { reference: due.reference };
    const last = settled.findLast(({ invoice }) => bill.includes(invoice));
    return last?.time === undefined ? undefined : { reference: last.invoice.reference, date: dateOf(last.time) };
  } catch {
    return undefined;
  }
}
