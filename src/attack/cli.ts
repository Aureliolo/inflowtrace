import { Account, Contract, Networks, TransactionBuilder, rpc } from '@stellar/stellar-sdk';
import { parseDeployments, type Deployments } from '../deploy/record.ts';
import { SANDBOX_KEY_FILE } from '../deploy/sandbox-key.ts';
import { parse, usageError } from '../live/args.ts';
import { pqApproverMatches, SANDBOX_PQ_KEY_FILE } from '../refund/pq.ts';
import type { CliResult } from '../result.ts';
import { TESTNET_RPC, type RpcFetch } from '../scan/rpc.ts';
import type { Deposit } from '../recovery/types.ts';
import { scan } from '../scan/scan.ts';
import { failed, pairOf, plan, report, runAttacks, type Call, type Pair, type PqKey, type Simulate } from './attack.ts';

export const ATTACK_USAGE = 'inflowtrace attack [--deployments <file>]';

export interface AttackIo {
  read: (path: string) => string;
  deposits: (rpcUrl: string, record: Pick<Deployments, 'usdc' | 'treasury' | 'receiver'>) => Promise<readonly Deposit[]>;
  simulate: (rpcUrl: string, source: string) => Simulate;
  rpcUrl: string | undefined;
  root: (path: string) => string;
  deploymentsPath: string;
}

export function realSimulate(rpcUrl: string, source: string): Simulate {
  const server = new rpc.Server(rpcUrl);
  return async ({ contract, method, args, enforceAuth }: Call) => {
    const account = await server.getAccount(source);
    const tx = new TransactionBuilder(new Account(source, account.sequenceNumber()), { fee: '1000000', networkPassphrase: Networks.TESTNET }).addOperation(new Contract(contract).call(method, ...args)).setTimeout(60).build();
    const sim = await server.simulateTransaction(tx, undefined, enforceAuth ? 'enforce' : undefined);
    return { error: rpc.Api.isSimulationError(sim) ? sim.error : undefined };
  };
}

export const scanDeposits = (fetch: RpcFetch): AttackIo['deposits'] => async (rpcUrl, { usdc, treasury, receiver }) => (await scan(fetch, { rpcUrl, usdc, treasury: treasury.id, receiver: receiver.id })).deposits;

const pairFor = async (io: AttackIo, rpcUrl: string, record: Pick<Deployments, 'usdc' | 'treasury' | 'receiver' | 'customerIds'>, approver: string): Promise<Pair> => pairOf(await io.deposits(rpcUrl, record), record, approver);

export async function runAttack(args: string[], io: AttackIo): Promise<CliResult> {
  try {
    parse({ args, options: {} });
  } catch (error) {
    return usageError(error, ATTACK_USAGE);
  }
  try {
    const record = parseDeployments(io.read(io.deploymentsPath));
    const { sandbox } = record;
    if (sandbox === undefined) throw new Error('The deployment record has no Test mode pair, which the replay attacks need.');
    const rpcUrl = io.rpcUrl ?? TESTNET_RPC;
    const approver = (JSON.parse(io.read(io.root(SANDBOX_KEY_FILE))) as { publicKey: string }).publicKey;
    const key = JSON.parse(io.read(io.root(SANDBOX_PQ_KEY_FILE))) as PqKey;
    const [main, test] = await Promise.all([pairFor(io, rpcUrl, record, record.deployer), pairFor(io, rpcUrl, sandbox, approver)]);
    const { attacks, skipped } = plan(main, test, key, pqApproverMatches(sandbox.pqApprover, key.publicKey));
    const results = await runAttacks(attacks, io.simulate(rpcUrl, record.deployer));
    return { code: failed(results, skipped) ? 1 : 0, out: `Attacks against the testnet contracts, simulated only. Nothing is submitted.\n${report(results, skipped)}` };
  } catch (error) {
    return { code: 1, out: `Attack check failed: ${error instanceof Error ? error.message : String(error)}` };
  }
}
