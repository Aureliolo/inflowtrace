import snapshotJson from '../../data/desk-snapshot.json?raw';
import { parseDeposits } from '../recovery/load.ts';
import type { RpcFetch } from '../scan/rpc.ts';
import type { WebConfig } from './config.ts';
import { readNewer, snapshotDesk } from './desk-model.ts';
import { customerInvoices, dateOf, paymentRows } from './payments.ts';

export interface AlreadyPaid {
  reference: string;
  date: string;
}

export async function alreadyPaid(
  fetchFn: RpcFetch,
  config: WebConfig,
  customerId: bigint,
  units: bigint,
  snapshot = parseDeposits(snapshotJson),
): Promise<AlreadyPaid | undefined> {
  const customer = config.customers.find((c) => c.id === customerId);
  const billed = customer?.openInvoices.filter((i) => !i.recurring && i.amount === units) ?? [];
  if (customer === undefined || billed.length === 0) return undefined;
  try {
    const { view } = await readNewer(fetchFn, config, await snapshotDesk(snapshot, config));
    const rows = paymentRows(view.items, config.treasury, config.customers, undefined, Date.now());
    const { open, settled } = customerInvoices(customer, rows);
    if (billed.some((invoice) => open.includes(invoice))) return undefined;
    const last = settled.findLast(({ invoice }) => billed.includes(invoice));
    return last?.time === undefined ? undefined : { reference: last.invoice.reference, date: dateOf(last.time) };
  } catch {
    return undefined;
  }
}
