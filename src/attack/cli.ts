import {
  Account,
  Contract,
  Networks,
  TransactionBuilder,
  nativeToScVal,
  rpc,
  scValToNative,
} from '@stellar/stellar-sdk';
import { approverOf, parseDeployments, type Deployments } from '../deploy/record.ts';
import { parse, usageError } from '../live/args.ts';
import { pqApproverMatches, SANDBOX_PQ_KEY_FILE } from '../refund/pq.ts';
import type { CliResult } from '../result.ts';
import { TESTNET_RPC, type RpcFetch } from '../scan/rpc.ts';
import type { Deposit } from '../recovery/types.ts';
import { scan } from '../scan/scan.ts';
import {
  failed,
  openDeposit,
  plan,
  PROVED_IN_RUST,
  report,
  runAttacks,
  type Call,
  type MainPair,
  type Pinned,
  type PqKey,
  type Simulate,
} from './attack.ts';
import { MADE_UP, SIGNATURE_FILE, verifiedSignatures } from './signatures.ts';

export const ATTACK_USAGE = 'inflowtrace attack [--deployments <file>]';
const PINNED_FILE = 'data/attack-deposits.json';

export interface AttackIo {
  read: (path: string) => string;
  deposits: (
    rpcUrl: string,
    record: Pick<Deployments, 'usdc' | 'treasury' | 'receiver'>,
  ) => Promise<readonly Deposit[]>;
  simulate: (rpcUrl: string, source: string) => Simulate;
  rpcUrl: string | undefined;
  root: (path: string) => string;
  deploymentsPath: string;
}

export function realSimulate(rpcUrl: string, source: string): Simulate {
  const server = new rpc.Server(rpcUrl);
  return async ({ contract, method, args, enforceAuth }: Call) => {
    const account = await server.getAccount(source);
    const tx = new TransactionBuilder(new Account(source, account.sequenceNumber()), {
      fee: '1000000',
      networkPassphrase: Networks.TESTNET,
    })
      .addOperation(new Contract(contract).call(method, ...args))
      .setTimeout(60)
      .build();
    const sim = await server.simulateTransaction(tx, undefined, enforceAuth ? 'enforce' : undefined);
    if (rpc.Api.isSimulationError(sim)) return { error: sim.error };
    return { error: undefined, value: sim.result && (scValToNative(sim.result.retval) as unknown) };
  };
}

export const scanDeposits =
  (fetch: RpcFetch): AttackIo['deposits'] =>
  async (rpcUrl, { usdc, treasury, receiver }) =>
    (await scan(fetch, { rpcUrl, usdc, treasury: treasury.id, receiver: receiver.id })).deposits;

type Role = 'open' | 'paid' | 'refunded' | 'credited';

const STATE: Record<Role, string | undefined> = {
  open: undefined,
  paid: undefined,
  refunded: 'Refunded',
  credited: 'Credited',
};

async function read(simulate: Simulate, contract: string, method: string, at: Pinned): Promise<unknown> {
  const args = [
    nativeToScVal(at.domain, { type: 'u32' }),
    nativeToScVal(Buffer.from(at.nonce.replace(/^0x/, ''), 'hex'), { type: 'bytes' }),
  ];
  const { error, value } = await simulate({ contract, method, args });
  if (error !== undefined)
    throw new Error(`Reading ${method} from ${contract} failed: ${error.split('\n')[0] ?? error}`);
  return value ?? undefined;
}

async function checkPinned(simulate: Simulate, main: MainPair): Promise<void> {
  for (const [role, state] of Object.entries(STATE) as [Role, string | undefined][]) {
    const at = main[role];
    const [arrival, settlement] = await Promise.all([
      read(simulate, main.receiver, 'arrival', at),
      read(simulate, main.treasury, 'settlement', at),
    ]);
    if (arrival === undefined)
      throw new Error(`The ${role} deposit in ${PINNED_FILE} is not recorded on the main receiver.`);
    if ((settlement as [string] | undefined)?.[0] !== state)
      throw new Error(`The ${role} deposit in ${PINNED_FILE} is no longer ${role} on the main treasury.`);
  }
}

async function checkMadeUp(simulate: Simulate, receivers: string[]): Promise<void> {
  for (const receiver of receivers) {
    if ((await read(simulate, receiver, 'arrival', MADE_UP)) !== undefined)
      throw new Error(
        'The made-up deposit of the committed signatures is recorded on chain, so they cannot be presented.',
      );
  }
}

export async function runAttack(args: string[], io: AttackIo): Promise<CliResult> {
  try {
    parse({ args, options: {} });
  } catch (error) {
    return usageError(error, ATTACK_USAGE);
  }
  try {
    const record = parseDeployments(io.read(io.deploymentsPath));
    const { sandbox } = record;
    if (sandbox === undefined)
      throw new Error('The deployment record has no Test mode pair, which the post-quantum attacks need.');
    const rpcUrl = io.rpcUrl ?? TESTNET_RPC;
    const key = JSON.parse(io.read(io.root(SANDBOX_PQ_KEY_FILE))) as PqKey;
    if (!pqApproverMatches(sandbox.pqApprover, key.publicKey))
      throw new Error(
        `The key in ${SANDBOX_PQ_KEY_FILE} is not the post-quantum key the record lists for the Test mode treasury.`,
      );
    const signatures = verifiedSignatures(
      io.read(io.root(SIGNATURE_FILE)),
      key.publicKey,
      sandbox.treasury.id,
      record.treasury.id,
    );
    const simulate = io.simulate(rpcUrl, record.deployer);
    const balance = (
      await simulate({
        contract: record.usdc,
        method: 'balance',
        args: [nativeToScVal(record.treasury.id, { type: 'address' })],
      })
    ).value;
    if (typeof balance !== 'bigint') throw new Error('The balance of the main treasury cannot be read.');
    const main: MainPair = {
      ...(JSON.parse(io.read(io.root(PINNED_FILE))) as Pick<MainPair, Role | 'forged'>),
      balance,
      treasury: record.treasury.id,
      receiver: record.receiver.id,
      admin: record.deployer,
      approver: approverOf(record, record.treasury.id),
    };
    await checkPinned(simulate, main);
    await checkMadeUp(simulate, [sandbox.receiver.id, record.receiver.id]);
    const open = openDeposit(await io.deposits(rpcUrl, sandbox), sandbox.customerIds ?? []);
    const { attacks, skipped } = plan(main, { treasury: sandbox.treasury.id, open }, key, signatures);
    const results = await runAttacks(attacks, simulate);
    return {
      code: failed(results, skipped) ? 1 : 0,
      out: `Attacks against the testnet contracts, simulated only. Nothing is submitted.\n${PROVED_IN_RUST}\n${report(results, skipped)}`,
    };
  } catch (error) {
    return { code: 1, out: `Attack check failed: ${error instanceof Error ? error.message : String(error)}` };
  }
}
