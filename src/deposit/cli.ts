import type { Deployments } from '../deploy/record.ts';
import { CHAINS, type ChainName } from '../burn/chains.ts';
import { customerOf, parse, usageError } from '../live/args.ts';
import { chainOf } from '../live/commands.ts';
import { chainLabel } from '../recovery/format.ts';
import type { CliResult } from '../result.ts';
import { privateKeyToAccount } from 'viem/accounts';
import { http } from 'viem';
import { evmKey } from '../burn/send.ts';
import { setting } from '../stellar-cli.ts';
import { watchRpcName } from '../watch/wiring.ts';
import { depositFactoryOn, parseDeployments } from '../deploy/record.ts';
import { depositAddress } from './address.ts';
import { deployFactory, parseArtifact } from './deploy.ts';

const CHAIN_NAMES = Object.keys(CHAINS).join('|');
const WORKING = (Object.keys(CHAINS) as ChainName[]).map((name) => chainLabel(CHAINS[name].domain)).join(' and ');

export const wrongNetworkWarning = (chain: ChainName): string =>
  `Deposit addresses work on ${WORKING}. This one is for ${chainLabel(CHAINS[chain].domain)}, and USDC sent to it on any other network is not swept.`;

export const DEPOSIT_ADDRESS_USAGE = `inflowtrace deposit-address <customerId> [--network <${CHAIN_NAMES}>]`;

export const DEPLOY_FACTORY_USAGE = `inflowtrace deploy-factory [--network <${CHAIN_NAMES}>] [--replace]`;

export async function runDeployFactory(
  args: string[],
  io: { read: (path: string) => string; write: (path: string, text: string) => void; env: Record<string, string | undefined> },
  paths: { deployments: string; artifact: string },
): Promise<CliResult> {
  let network: ChainName;
  let replace: boolean;
  try {
    const { values } = parse({ args, options: { network: { type: 'string' }, replace: { type: 'boolean' } } });
    network = values.network === undefined ? 'ethereum-sepolia' : chainOf(values.network);
    replace = values.replace === true;
  } catch (error) {
    return usageError(error, DEPLOY_FACTORY_USAGE);
  }
  try {
    const record = await deployFactory(
      parseDeployments(io.read(paths.deployments)),
      parseArtifact(io.read(paths.artifact)),
      privateKeyToAccount(evmKey(io.env)),
      http(setting(io.env, watchRpcName(network))),
      replace,
      network,
    );
    io.write(paths.deployments, JSON.stringify(record, null, 2) + '\n');
    const deployed = depositFactoryOn(record, network);
    return { code: 0, out: `factory ${deployed?.address ?? ''}\ntransaction ${deployed?.deployTx ?? ''}` };
  } catch (error) {
    return { code: 1, out: `Deploy failed: ${error instanceof Error ? error.message : String(error)}` };
  }
}

export function runDepositAddress(args: string[], deployments: () => Deployments): CliResult {
  let id: bigint;
  let network: ChainName;
  try {
    const { values, positionals } = parse({ args, options: { network: { type: 'string' } }, allowPositionals: true });
    if (positionals.length > 1) throw new Error('Unexpected argument.');
    id = customerOf(positionals[0]);
    network = values.network === undefined ? 'ethereum-sepolia' : chainOf(values.network);
  } catch (error) {
    return usageError(error, DEPOSIT_ADDRESS_USAGE);
  }
  const record = deployments();
  const factory = depositFactoryOn(record, network);
  if (!factory) return { code: 1, out: `No deposit factory is recorded for ${network} in the deployments file. Deploy one first.` };
  if (record.customerIds && !record.customerIds.includes(String(id))) {
    return { code: 1, out: `Customer ${String(id)} is not issued on the treasury. Money sent to that address would arrive as an unmatched deposit.` };
  }
  return { code: 0, out: `${depositAddress(factory, id)}\n${wrongNetworkWarning(network)}` };
}
