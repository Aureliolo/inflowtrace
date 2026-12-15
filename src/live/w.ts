import { encodeMuxedContractAddress } from '@stellar/stellar-sdk/base';
import type { CliResult } from '../result.ts';
import { customerOf, usageError } from './args.ts';
import type { Live } from './live.ts';

export const W_USAGE = 'inflowtrace w <customerId>';

export function runW(args: string[], live: Live): CliResult {
  try {
    const id = customerOf(args[0]);
    return { code: 0, out: encodeMuxedContractAddress(live.deployments().treasury.id, String(id)) };
  } catch (error) {
    return usageError(error, W_USAGE);
  }
}
