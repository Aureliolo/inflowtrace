import type { Deployments } from '../deploy/record.ts';
import type { CliResult } from '../result.ts';
import { muxedContractAddress } from '../strkey.ts';
import { customerOf, usageError } from './args.ts';

export const W_USAGE = 'inflowtrace w <customerId>';

export function runW(args: string[], deployments: () => Deployments): CliResult {
  try {
    const id = customerOf(args[0]);
    return { code: 0, out: muxedContractAddress(deployments().treasury.id, id) };
  } catch (error) {
    return usageError(error, W_USAGE);
  }
}
