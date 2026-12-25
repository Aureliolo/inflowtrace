import { parse, usageError } from '../live/args.ts';
import type { Live } from '../live/live.ts';
import { formatExact } from '../recovery/format.ts';
import { STELLAR_EXPLORER } from '../burn/chains.ts';
import { notStarted, type CliResult } from '../result.ts';
import { approverRefusal, loadApproved, ownApproval } from './refund.ts';
import { plainSettleError, recordedText, sentLine, type Settler } from './stellar.ts';

export const CREDIT_USAGE =
  'inflowtrace credit <approvals.json> --tx <hash> --approvers <file> --deposits <file> [--deployments <file>]';

export type CreditClient = Pick<Settler, 'settleCredit'>;

export async function runCredit(args: string[], read: (path: string) => string, live: Live): Promise<CliResult> {
  let options;
  try {
    options = parse({
      args,
      allowPositionals: true,
      options: { tx: { type: 'string' }, approvers: { type: 'string' }, deposits: { type: 'string' } },
    });
  } catch (error) {
    return usageError(error, CREDIT_USAGE);
  }
  const { values, positionals } = options;
  const [path] = positionals;
  if (
    path === undefined ||
    positionals.length > 1 ||
    values.tx === undefined ||
    values.approvers === undefined ||
    values.deposits === undefined
  )
    return { code: 2, out: `Usage: ${CREDIT_USAGE}` };
  let signed: string | undefined;
  try {
    const approved = loadApproved(
      path,
      { stray: values.tx, approvers: values.approvers, deposits: values.deposits },
      read,
      'credit',
    );
    if ('code' in approved) return approved;
    const { arrival } = approved;
    let approver: string;
    try {
      approver = live.preflight({ evm: false });
    } catch (error) {
      return notStarted(error);
    }
    const decision = ownApproval(approved, approver);
    const mismatch = approverRefusal(decision, approver);
    if (mismatch !== undefined) return { code: 1, out: `Refused: ${mismatch}` };
    const { customerId } = decision;
    if (customerId === null) throw new Error('The credit names no customer.');
    const { hash, settled } = await live
      .creditClient()
      .settleCredit(arrival.sourceDomain, arrival.nonce, customerId, (h) => {
        signed = h;
      });
    if (!settled) return { code: 0, out: recordedText('Settle transaction', hash) };
    return {
      code: 0,
      out: `Credited ${formatExact(decision.amount)} USDC of deposit ${decision.txHash} to customer ${String(customerId)} on chain.\n  Settle transaction: ${hash} ${STELLAR_EXPLORER}${hash}`,
    };
  } catch (error) {
    return { code: 1, out: `Credit failed: ${plainSettleError(error)}\n${sentLine(signed, error)}` };
  }
}
