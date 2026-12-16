import { parse, usageError } from '../live/args.ts';
import type { Live } from '../live/live.ts';
import { formatAmount } from '../recovery/format.ts';
import { STELLAR_EXPLORER } from '../burn/chains.ts';
import { notStarted, type CliResult } from '../result.ts';
import { approverRefusal, loadApproved } from './refund.ts';
import { plainSettleError, type Settler } from './stellar.ts';

export const CREDIT_USAGE = 'inflowtrace credit <approvals.json> --stray <hash> --approvers <file> --deposits <file> [--deployments <file>]';

export type CreditClient = Pick<Settler, 'settleCredit'>;

/** The treasury refuses an arrival it has already settled, so a rerun cannot credit twice. */
export async function runCredit(args: string[], read: (path: string) => string, live: Live): Promise<CliResult> {
  let options;
  try {
    options = parse({ args, allowPositionals: true, options: { stray: { type: 'string' }, approvers: { type: 'string' }, deposits: { type: 'string' } } });
  } catch (error) {
    return usageError(error, CREDIT_USAGE);
  }
  const { values, positionals } = options;
  const [path] = positionals;
  if (path === undefined || positionals.length > 1 || values.stray === undefined || values.approvers === undefined || values.deposits === undefined) return { code: 2, out: `Usage: ${CREDIT_USAGE}` };
  try {
    const approved = loadApproved(path, { stray: values.stray, approvers: values.approvers, deposits: values.deposits }, read, 'credit');
    if ('code' in approved) return approved;
    const { decision, arrival } = approved;
    let approver: string;
    try {
      approver = live.preflight({ evm: false });
    } catch (error) {
      return notStarted(error);
    }
    const mismatch = approverRefusal(decision, approver);
    if (mismatch !== undefined) return { code: 1, out: `Refused: ${mismatch}` };
    const customerId = decision.customerId ?? 0n;
    const hash = await live.creditClient().settleCredit(arrival.sourceDomain, arrival.nonce, customerId);
    return { code: 0, out: `Credited ${formatAmount(decision.amount)} USDC of stray ${decision.txHash} to customer ${String(customerId)} on chain.\n  Settle transaction: ${hash} ${STELLAR_EXPLORER}${hash}` };
  } catch (error) {
    return { code: 1, out: `Credit failed: ${plainSettleError(error)}\nNothing else was sent.` };
  }
}
