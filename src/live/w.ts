import type { Deployments } from '../deploy/record.ts';
import type { CliResult } from '../result.ts';
import { muxedContractAddress } from '../strkey.ts';
import { customerOf, unknownOption, usageError } from './args.ts';

export const W_USAGE = 'inflowtrace w <customerId> [--deployments <file>]';

export function runW(args: string[], deployments: () => Deployments): CliResult {
  try {
    const flag = args.find((a) => a.startsWith('--'));
    if (flag !== undefined) throw new Error(unknownOption(flag));
    if (args.length > 1) throw new Error('Unexpected argument.');
    const id = customerOf(args[0]);
    return { code: 0, out: muxedContractAddress(deployments().treasury.id, id) };
  } catch (error) {
    return usageError(error, W_USAGE);
  }
}
