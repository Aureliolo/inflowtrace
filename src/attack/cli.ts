import { nativeToScVal } from '@stellar/stellar-sdk';
import { approverOf, parseDeployments, type Deployments } from '../deploy/record.ts';
import { parse, usageError } from '../live/args.ts';
import { pqApproverMatches, SANDBOX_PQ_KEY_FILE } from '../refund/pq.ts';
import { messageOf, type CliResult } from '../result.ts';
import { TESTNET_RPC, type RpcFetch } from '../scan/rpc.ts';
import type { Deposit } from '../recovery/types.ts';
import { scan } from '../scan/scan.ts';
import {
  failed,
  openDeposits,
  payoutByOne,
  plan,
  PROVED_IN_RUST,
  report,
  runAttacks,
  type MainPair,
  type Held,
  type Pinned,
  type PqKey,
  type Simulate,
  type TwoApprovers,
  type Vote,
} from './attack.ts';
import { SANDBOX_KEY_FILE } from '../deploy/sandbox-key.ts';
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

function thrownText(thrown: unknown): string {
  if (thrown instanceof Error || typeof thrown !== 'object' || thrown === null) return messageOf(thrown);
  const { code, message } = thrown as { code?: unknown; message?: unknown };
  if (typeof message !== 'string') return JSON.stringify(thrown);
  return typeof code === 'number' || typeof code === 'string' ? `${message} (code ${String(code)})` : message;
}

const askedTwice =
  <A extends unknown[], R>(ask: (...args: A) => Promise<R>): ((...args: A) => Promise<R>) =>
  async (...args) => {
    try {
      return await ask(...args);
    } catch {
      return ask(...args);
    }
  };

interface Decision {
  approver: [string, unknown];
  choice: [string, unknown];
}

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

async function voteOf(
  simulate: Simulate,
  treasury: string,
  approver: string,
  waiting: readonly Held[],
): Promise<Vote | undefined> {
  for (const at of waiting) {
    const decisions = ((await read(simulate, treasury, 'decisions', at)) ?? []) as Decision[];
    const mine = decisions.find(({ approver: [kind, who] }) => kind === 'Stellar' && who === approver);
    if (mine === undefined) continue;
    const [choice, target] = mine.choice;
    return choice === 'Credit'
      ? { ...at, method: 'settle_credit', customerId: target as bigint }
      : { ...at, method: 'settle_refund' };
  }
  return undefined;
}

async function firstWithoutOtherRefund(
  simulate: Simulate,
  treasury: string,
  approver: string,
  waiting: readonly Held[],
): Promise<Held | undefined> {
  for (const at of waiting) {
    const decisions = ((await read(simulate, treasury, 'decisions', at)) ?? []) as Decision[];
    const othersRefund = decisions.some(
      ({ approver: [kind, who], choice: [choice] }) => choice === 'Refund' && !(kind === 'Stellar' && who === approver),
    );
    if (!othersRefund) return at;
  }
  return undefined;
}

async function twoApprovers(
  simulate: Simulate,
  sandbox: NonNullable<Deployments['sandbox']>,
  approver: string,
  open: readonly Held[],
): Promise<TwoApprovers> {
  const limit = BigInt(sandbox.approverLimit ?? 0);
  const above = open.filter(({ amount }) => amount > limit);
  const payout = await simulate(payoutByOne(sandbox.treasury.id, approver));
  const target = await firstWithoutOtherRefund(simulate, sandbox.treasury.id, approver, above);
  return {
    limit,
    approver,
    admin: sandbox.deployer,
    above: target,
    aboveWaiting: target === undefined && above.length > 0,
    voted: await voteOf(simulate, sandbox.treasury.id, approver, above),
    unrecorded: payout.error?.includes('Error(Contract, #10)') !== true,
  };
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
    const simulate = askedTwice(io.simulate(rpcUrl, record.deployer));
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
    const open = openDeposits(await askedTwice(io.deposits)(rpcUrl, sandbox), sandbox.customerIds ?? []);
    const two =
      sandbox.approverLimit === undefined
        ? undefined
        : await twoApprovers(
            simulate,
            sandbox,
            (JSON.parse(io.read(io.root(SANDBOX_KEY_FILE))) as { publicKey: string }).publicKey,
            open,
          );
    const { attacks, skipped } = plan(main, { treasury: sandbox.treasury.id, open: open[0], two }, key, signatures);
    const results = await runAttacks(attacks, simulate);
    return {
      code: failed(results) ? 1 : 0,
      out: `Attacks against the testnet contracts, simulated only. Nothing is submitted.\n${PROVED_IN_RUST}\n${report(results, skipped)}`,
    };
  } catch (error) {
    return { code: 1, out: `Attack check failed: ${thrownText(error)}` };
  }
}
