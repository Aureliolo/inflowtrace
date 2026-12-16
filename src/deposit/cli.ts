import type { Deployments } from '../deploy/record.ts';
import { customerOf, unknownOption, usageError } from '../live/args.ts';
import type { CliResult } from '../result.ts';
import { privateKeyToAccount } from 'viem/accounts';
import { http } from 'viem';
import { evmKey } from '../burn/send.ts';
import { setting } from '../stellar-cli.ts';
import { watchRpcName } from '../watch/wiring.ts';
import { parseDeployments } from '../deploy/record.ts';
import { depositAddress } from './address.ts';
import { deployFactory, parseArtifact } from './deploy.ts';

/** The factory is on Ethereum Sepolia only, so the same address on another network holds no contract. */
export const WRONG_NETWORK_WARNING = 'This address exists only on Ethereum Sepolia. USDC sent to it on any other network is not swept.';

export const DEPOSIT_ADDRESS_USAGE = 'inflowtrace deposit-address <customerId>';

export const DEPLOY_FACTORY_USAGE = 'inflowtrace deploy-factory [--replace]';

/** Deploys the factory with EVM_PRIVATE_KEY and records it in the deployments file. The RPC comes from EVM_RPC_URL_ETHEREUM_SEPOLIA. */
export async function runDeployFactory(
  args: string[],
  io: { read: (path: string) => string; write: (path: string, text: string) => void; env: Record<string, string | undefined> },
  paths: { deployments: string; artifact: string },
): Promise<CliResult> {
  const unknown = args.find((a) => a !== '--replace');
  if (unknown !== undefined) return usageError(new Error(unknownOption(unknown)), DEPLOY_FACTORY_USAGE);
  try {
    const record = await deployFactory(
      parseDeployments(io.read(paths.deployments)),
      parseArtifact(io.read(paths.artifact)),
      privateKeyToAccount(evmKey(io.env)),
      http(setting(io.env, watchRpcName('ethereum-sepolia'))),
      args.includes('--replace'),
    );
    io.write(paths.deployments, JSON.stringify(record, null, 2) + '\n');
    return { code: 0, out: `factory ${record.depositFactory?.address ?? ''}\ntransaction ${record.depositFactory?.deployTx ?? ''}` };
  } catch (error) {
    return { code: 1, out: `Deploy failed: ${error instanceof Error ? error.message : String(error)}` };
  }
}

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
  return { code: 0, out: `${depositAddress(depositFactory, id)}\n${WRONG_NETWORK_WARNING}` };
}
