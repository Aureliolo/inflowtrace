import type { Deployments } from '../deploy/record.ts';
import { customerOf, unknownOption, usageError } from '../live/args.ts';
import type { CliResult } from '../result.ts';
import { depositAddress } from './address.ts';

export const DEPOSIT_ADDRESS_USAGE = 'inflowtrace deposit-address <customerId>';

export function runDepositAddress(args: string[], deployments: () => Deployments): CliResult {
  let id: bigint;
  try {
    const flag = args.find((a) => a.startsWith('--'));
    if (flag !== undefined) throw new Error(unknownOption(flag));
    if (args.length > 1) throw new Error('Unexpected argument.');
    id = customerOf(args[0]);
  } catch (error) {
    return usageError(error, DEPOSIT_ADDRESS_USAGE);
  }
  const { depositFactory, customerIds } = deployments();
  if (!depositFactory) return { code: 1, out: 'No deposit factory is recorded in the deployments file. Deploy one first.' };
  if (customerIds && !customerIds.includes(String(id))) {
    return { code: 1, out: `Customer ${String(id)} is not issued on the treasury. Money sent to that address would arrive as a stray.` };
  }
  return { code: 0, out: depositAddress(depositFactory, id) };
}
