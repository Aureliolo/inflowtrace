import { parseUnits } from 'viem';
import { STELLAR_DECIMALS, STELLAR_EXPLORER } from '../burn/chains.ts';
import { sentLine } from '../refund/stellar.ts';
import { notStarted, type CliResult } from '../result.ts';
import { customerOf, parse, usageError } from './args.ts';
import type { Live } from './live.ts';

export const PAY_USAGE = 'inflowtrace pay --customer <id> --amount <usdc> [--deployments <file>]';

const REFUSALS: Record<string, string> = {
  '7': 'the amount must be more than zero',
  '8': 'the amount is below the treasury minimum, or the customer id was not issued earlier',
};

function plainPayError(error: unknown): string {
  const text = error instanceof Error ? error.message : String(error);
  const code = /Error\(Contract, #(\d+)\)/.exec(text)?.[1];
  if (text.includes('Error(Auth')) return 'The receiver refused: the stellar key in use did not authorise the payment.';
  const reason = code === undefined ? undefined : REFUSALS[code];
  return reason === undefined ? text : `The receiver refused: ${reason}.`;
}

export async function runPay(args: string[], live: Live): Promise<CliResult> {
  let customer;
  let amount;
  try {
    const { values } = parse({ args, options: { customer: { type: 'string' }, amount: { type: 'string' } } });
    customer = customerOf(values.customer);
    amount = values.amount;
    if (amount === undefined || !/^[0-9]+(\.[0-9]{1,7})?$/.test(amount) || parseUnits(amount, STELLAR_DECIMALS) === 0n)
      throw new Error('The amount must be more than zero, in whole USDC with up to 7 decimals.');
  } catch (error) {
    return usageError(error, PAY_USAGE);
  }
  try {
    live.preflight({ evm: false });
  } catch (error) {
    return notStarted(error);
  }
  let signed: string | undefined;
  try {
    const hash = await live.payClient().pay(customer, parseUnits(amount, STELLAR_DECIMALS), (h) => {
      signed = h;
    });
    return {
      code: 0,
      out: `Booked ${amount} USDC for customer ${String(customer)}.\n  Pay transaction: ${hash} ${STELLAR_EXPLORER}${hash}`,
    };
  } catch (error) {
    return { code: 1, out: `Payment failed: ${plainPayError(error)}\n${sentLine(signed, error)}` };
  }
}
