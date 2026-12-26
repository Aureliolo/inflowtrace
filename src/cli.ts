import { existsSync, readFileSync } from 'node:fs';
import { withFileLock, writeFileAtomic } from './atomic-write.ts';
import { depositFactoriesOf, parseDeployments, receiversOf, treasuriesOf } from './deploy/record.ts';
import type { RecoverContext } from './recovery/cli.ts';
import type { GetFetch } from './memos/horizon.ts';
import { usageError } from './live/args.ts';
import { dispatch, netIo, type Command } from './help.ts';
import { memosCommand } from './memos/command.ts';
import type { Live } from './live/live.ts';
import { DEPLOYMENTS, root } from './paths.ts';
import type { CliResult } from './result.ts';
import type { RpcFetch } from './scan/rpc.ts';
import { realExec, setting, type Exec } from './stellar-cli.ts';

export interface Io {
  read: (path: string) => string;
  write: (path: string, text: string) => void;
  env: Record<string, string | undefined>;
  exec: Exec;
  fetch: RpcFetch & GetFetch;
  live: (deploymentsPath?: string) => Live;
  now: () => Date;
  say: (line: string) => void;
  lock?: typeof withFileLock;
}

function readText(path: string): string {
  try {
    return readFileSync(path, 'utf8').replace(/^\u{FEFF}/u, '');
  } catch (error) {
    const missing = (error as { code?: unknown }).code === 'ENOENT';
    throw new Error(missing ? `There is no file named ${path}.` : `The file ${path} cannot be read.`, { cause: error });
  }
}

async function realIo(needsLive: boolean, env: Record<string, string | undefined> = process.env): Promise<Io> {
  const read = readText;
  const realLive = needsLive ? (await import('./live/live.ts')).realLive : undefined;
  return {
    read,
    write: writeFileAtomic,
    lock: withFileLock,
    env,
    exec: realExec,
    ...netIo,
    live: (deploymentsPath = root(DEPLOYMENTS)) => {
      if (realLive === undefined) throw new Error('This command needs no live access.');
      return realLive(env, read, deploymentsPath);
    },
  };
}

function takeDeployments(args: string[]): { path: string | undefined; rest: string[] } {
  const at = args.indexOf('--deployments');
  if (at < 0) return { path: undefined, rest: args };
  const path = args[at + 1];
  if (path === undefined || path.startsWith('--')) throw new Error('--deployments needs a file name.');
  return { path, rest: [...args.slice(0, at), ...args.slice(at + 2)] };
}

async function withDeployments(
  args: string[],
  usage: string,
  run: (rest: string[], path: string | undefined) => CliResult | Promise<CliResult>,
): Promise<CliResult> {
  try {
    const { path, rest } = takeDeployments(args);
    return await run(rest, path);
  } catch (error) {
    return usageError(error, usage);
  }
}

function treasuryContext(io: Io, path: string | undefined): RecoverContext {
  try {
    const record = parseDeployments(io.read(path ?? root(DEPLOYMENTS)));
    const deployments = treasuriesOf(record);
    return {
      ownAccounts: deployments.map((d) => d.treasury),
      deployments,
      depositFactories: depositFactoriesOf(record),
    };
  } catch (error) {
    if (path === undefined) return {};
    throw error;
  }
}

const COMMANDS: Record<string, Command<Io>> = {
  guard: {
    summary: 'Check a planned cross-chain burn and refuse one that would strand the USDC.',
    options: [
      'check <plan.json>  The plan file. It names its route, inflowtrace or forwarder.',
      '--tx <hash> --chain <name>  Read a testnet burn that was already sent, in place of the plan file.',
      '--live              Also look the recipient up on the network of the plan. Reads public data only.',
      '--json              Print the result as JSON.',
    ],
    needsLive: false,
    usage: async () => (await import('./guard/cli.ts')).GUARD_USAGE,
    run: async (args, io) =>
      (await import('./guard/cli.ts')).runGuard(args, io.read, { fetch: io.fetch }, () =>
        receiversOf(parseDeployments(io.read(root(DEPLOYMENTS)))),
      ),
  },
  recover: {
    summary: 'Explain deposits that cannot be attributed, with ranked likely owners.',
    options: [
      '<deposits.json>  The deposits to classify.',
      '<customers.json> The treasury and the customers, with integers as strings.',
      "--deployments <file>  The contract record whose treasury contracts count as the treasury's own accounts, and " +
        'whose history names older deployments. Defaults to data/deployments.json.',
      '--html <out.html>  Also write a self-contained review page.',
      '--decisions <out.json>  Also write the suggested decisions for approve to read.',
      '--approvals <file>  The approval record that approve wrote. Each unmatched deposit shows as approved, invalid, disagreed or not approved yet. Needs --approvers.',
      '--approvers <file>  The public keys that may approve.',
      '--csv <file>  Also write the valid approvals as CSV. Needs --approvals.',
    ],
    needsLive: false,
    usage: async () => (await import('./recovery/cli.ts')).RECOVER_USAGE,
    run: async (args, io) => {
      const { runRecover, RECOVER_USAGE } = await import('./recovery/cli.ts');
      return withDeployments(args, RECOVER_USAGE, (rest, path) =>
        runRecover(rest, io.read, io.write, treasuryContext(io, path)),
      );
    },
  },
  approve: {
    summary: 'Sign a suggested decision as a named approver. Reads STELLAR_APPROVER_SECRET.',
    options: [
      '<decisions.json>  The suggestions that recover --decisions wrote.',
      '--tx <hash>  The deposit to approve.',
      '--decision <choice>  credit:<id>, refund or hold. Defaults to the suggestion.',
      '--approvers <file>  The public keys that may approve. Required. The tool ships no default list.',
      '--out <file>  Where the approval record goes. Defaults to approvals.json.',
      '--replace  Add a new approval for an unmatched deposit you already approved. The earlier record stays in the file.',
    ],
    needsLive: false,
    usage: async () => (await import('./recovery/approve-cli.ts')).APPROVE_USAGE,
    run: async (args, io) => (await import('./recovery/approve-cli.ts')).runApprove(args, io),
  },
  w: {
    summary: 'Print the Stellar W address of a customer on the treasury.',
    options: [
      '<customerId>  A whole number from 0 to 18446744073709551615.',
      '--deployments <file>  The contract record to read. Defaults to data/deployments.json.',
    ],
    needsLive: false,
    usage: async () => (await import('./live/w.ts')).W_USAGE,
    run: async (args, io) => {
      const { runW, W_USAGE } = await import('./live/w.ts');
      return withDeployments(args, W_USAGE, (rest, path) =>
        runW(rest, () => parseDeployments(io.read(path ?? root(DEPLOYMENTS)))),
      );
    },
  },
  'deposit-address': {
    summary:
      'Print the deposit address of an issued customer on Ethereum Sepolia (default), Base Sepolia, Arbitrum Sepolia, ' +
      'OP Sepolia or Avalanche Fuji. A plain USDC transfer to it is swept to the treasury by watch.',
    options: [
      '<customerId>  An id issued on the treasury.',
      '--network <ethereum-sepolia|base-sepolia|arbitrum-sepolia|op-sepolia|avalanche-fuji>  The network of the address. Defaults to ethereum-sepolia.',
      '--deployments <file>  The contract record to read. Defaults to data/deployments.json.',
    ],
    needsLive: false,
    usage: async () => (await import('./deposit/cli.ts')).DEPOSIT_ADDRESS_USAGE,
    run: async (args, io) => {
      const { runDepositAddress, DEPOSIT_ADDRESS_USAGE } = await import('./deposit/cli.ts');
      return withDeployments(args, DEPOSIT_ADDRESS_USAGE, (rest, path) =>
        runDepositAddress(rest, () => parseDeployments(io.read(path ?? root(DEPLOYMENTS)))),
      );
    },
  },
  burn: {
    summary: 'Run the guard on a burn, then send it from the EVM chain.',
    options: [
      '--chain <name>     The source chain.',
      '--deployments <file>  The contract record to read. Defaults to data/deployments.json.',
      '--amount <usdc>    Whole USDC, for example 12.5.',
      '--customer <id>    The customer who is paid.',
      '--customers <file>  The customers file. The guard refuses an id it does not list.',
      '--any-customer    Send for any id, with no issued-customer check. Unsafe.',
      '--allow-dust      Send below the 1 USDC minimum, to make a deliberate dust deposit. Unsafe.',
      "--fast            Mint at Circle's fast finality. The amount is grossed up by Circle's fee so the customer receives at least what you asked.",
      '--dry-run         Run the guard only and send nothing.',
    ],
    needsLive: true,
    usage: async () => (await import('./live/commands.ts')).BURN_USAGE,
    run: async (args, io) => {
      const { runBurn, BURN_USAGE } = await import('./live/commands.ts');
      return withDeployments(args, BURN_USAGE, (rest, path) => runBurn(rest, io.live(path), io.read));
    },
  },
  relay: {
    summary: 'Wait for Circle to attest a burn, then deliver it to the receiver once.',
    options: [
      '--chain <name>  The chain the burn was sent on.',
      '--deployments <file>  The contract record to read. Defaults to data/deployments.json.',
      '<burnTxHash>   The hash that burn printed.',
    ],
    needsLive: true,
    usage: async () => (await import('./live/commands.ts')).RELAY_USAGE,
    run: async (args, io) => {
      const { runRelay, RELAY_USAGE } = await import('./live/commands.ts');
      return withDeployments(args, RELAY_USAGE, (rest, path) => runRelay(rest, io.live(path)));
    },
  },
  watch: {
    summary: 'Find every burn to our receiver on every source chain, and deliver each once Circle attests it.',
    options: [
      '--once  Run one pass and exit. Without it the command keeps polling until stopped.',
      '--interval <seconds>  The wait between passes. Defaults to 30, at least 5.',
      '--state <file>  Where the next block to read and the burns still waiting are kept. Defaults to watch-state.json.',
      '--from-block <chain>:<block>  Where to start a chain that has no state yet. ' +
        'Without it a chain starts a few minutes to a few hours back. Repeat for each other chain.',
      '--deployments <file>  The contract record to read. Defaults to data/deployments.json.',
      'Reads STELLAR_IDENTITY, STELLAR_SECRET_KEY, and one EVM_RPC_URL_<NETWORK> per source chain, such as ' +
        'EVM_RPC_URL_BASE_SEPOLIA. A burn that another relayer received first is skipped.',
    ],
    needsLive: true,
    usage: async () => (await import('./watch/cli.ts')).WATCH_USAGE,
    run: async (args, io) => {
      const { runWatch, WATCH_USAGE } = await import('./watch/cli.ts');
      return withDeployments(args, WATCH_USAGE, (rest, path) =>
        runWatch(rest, { ...io, sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)) }, io.live(path)),
      );
    },
  },
  refund: {
    summary:
      'Run an approved refund: the treasury burns the unmatched deposit on Stellar, then it is received on the source chain.',
    options: [
      '<approvals.json>  The approval record that approve wrote.',
      '--tx <hash>  The unmatched deposit to refund. Its approval must be a refund signed by a listed approver.',
      '--approvers <file>  The public keys that may approve. Required.',
      '--deposits <file>  The deposits file from scan. The approval must match the deposit it refunds.',
      '--record <file>  The refund record, which stops an unmatched deposit being refunded twice. Defaults to refunds.json. ' +
        'A live run also writes refunds.json in the working folder.',
      '--deployments <file>  The contract record to read. Defaults to data/deployments.json.',
      'Reads EVM_PRIVATE_KEY, STELLAR_IDENTITY and STELLAR_SECRET_KEY as burn and relay do. ' +
        'The stellar key must be the approver who signed, and an approver on the treasury.',
    ],
    needsLive: true,
    usage: async () => (await import('./refund/refund.ts')).REFUND_USAGE,
    run: async (args, io) => {
      const { runRefund, REFUND_USAGE } = await import('./refund/refund.ts');
      return withDeployments(args, REFUND_USAGE, (rest, path) => runRefund(rest, io, io.live(path)));
    },
  },
  'receive-refund': {
    summary: "Finish a refund that the desk started: attest the treasury's burn and receive it on the source chain.",
    options: [
      "--chain <name>  The unmatched deposit's source chain.",
      '--deployments <file>  The contract record to read. Defaults to data/deployments.json.',
      '<refundBurnTxHash>  The Stellar transaction the desk showed.',
      'Reads EVM_PRIVATE_KEY, STELLAR_IDENTITY and STELLAR_SECRET_KEY as refund does.',
    ],
    needsLive: true,
    usage: async () => (await import('./refund/receive.ts')).RECEIVE_REFUND_USAGE,
    run: async (args, io) => {
      const { runReceiveRefund, RECEIVE_REFUND_USAGE } = await import('./refund/receive.ts');
      return withDeployments(args, RECEIVE_REFUND_USAGE, (rest, path) => runReceiveRefund(rest, io.live(path)));
    },
  },
  credit: {
    summary: 'Run an approved credit: the treasury books the unmatched deposit to the customer on chain.',
    options: [
      '<approvals.json>  The approval record that approve wrote.',
      '--tx <hash>  The unmatched deposit to credit. Its approval must be a credit signed by a listed approver.',
      '--approvers <file>  The public keys that may approve. Required.',
      '--deposits <file>  The deposits file from scan. The approval must match the deposit it credits.',
      '--deployments <file>  The contract record to read. Defaults to data/deployments.json.',
      'Reads STELLAR_IDENTITY and STELLAR_SECRET_KEY. The stellar key must be the approver who signed, and an approver on the treasury.',
    ],
    needsLive: true,
    usage: async () => (await import('./refund/credit.ts')).CREDIT_USAGE,
    run: async (args, io) => {
      const { runCredit, CREDIT_USAGE } = await import('./refund/credit.ts');
      return withDeployments(args, CREDIT_USAGE, (rest, path) => runCredit(rest, io.read, io.live(path)));
    },
  },
  release: {
    summary: 'Have the admin release paid arrivals or credited deposits to an address.',
    options: [
      '--tx <hash>  A deposit to release, as the receive transaction hash. Repeat it for up to 50 deposits.',
      '--deposits <file>  The deposits file from scan. Each deposit must have an arrival.',
      '--to <address>  The Stellar address that is paid. Any G or C address.',
      '--deployments <file>  The contract record to read. Defaults to data/deployments.json.',
      'Reads STELLAR_IDENTITY and STELLAR_SECRET_KEY. The stellar key must be the treasury admin.',
    ],
    needsLive: true,
    usage: async () => (await import('./refund/release.ts')).RELEASE_USAGE,
    run: async (args, io) => {
      const { runRelease, RELEASE_USAGE } = await import('./refund/release.ts');
      return withDeployments(args, RELEASE_USAGE, (rest, path) => runRelease(rest, io.read, io.live(path)));
    },
  },
  payout: {
    summary: 'Have an approver pay out USDC that no arrival record holds, for one named deposit.',
    options: [
      '--deposit <hash>  The transaction hash of the deposit. The same tag is refused twice.',
      '--deposits <file>  The deposits file from scan. The deposit must be in it, plain (no arrival), unsettled and at least the amount.',
      '--amount <usdc>  Whole USDC, for example 0.5. At most the unrecorded funds.',
      '--to <address>  The Stellar address that is paid. Any G or C address.',
      '--deployments <file>  The contract record to read. Defaults to data/deployments.json.',
      'Reads STELLAR_IDENTITY and STELLAR_SECRET_KEY. The stellar key must be an approver on the treasury.',
    ],
    needsLive: true,
    usage: async () => (await import('./refund/release.ts')).PAYOUT_USAGE,
    run: async (args, io) => {
      const { runPayout, PAYOUT_USAGE } = await import('./refund/release.ts');
      return withDeployments(args, PAYOUT_USAGE, (rest, path) => runPayout(rest, io.read, io.live(path)));
    },
  },
  pay: {
    summary: 'Pay USDC to a customer from your Stellar account and book it on chain as a paid arrival.',
    options: [
      '--customer <id>  The issued customer who is paid.',
      '--amount <usdc>  Whole USDC, for example 2.5. At least the treasury minimum.',
      '--deployments <file>  The contract record to read. Defaults to data/deployments.json.',
      'Reads STELLAR_IDENTITY and STELLAR_SECRET_KEY. The stellar key pays and must hold the USDC.',
    ],
    needsLive: true,
    usage: async () => (await import('./live/pay.ts')).PAY_USAGE,
    run: async (args, io) => {
      const { runPay, PAY_USAGE } = await import('./live/pay.ts');
      return withDeployments(args, PAY_USAGE, (rest, path) => runPay(rest, io.live(path)));
    },
  },
  scan: {
    summary: 'Read the treasury deposits from Stellar testnet into a deposits file.',
    options: [
      '--out <deposits.json>  Where to write the deposits, in the format recover reads.',
      '--from-ledger <n>  Start at this ledger. Defaults to the oldest one the RPC holds.',
      '--merge  Keep the deposits already in the --out file that the RPC no longer holds.',
      '--deployments <file>  The contract record to read. Defaults to data/deployments.json.',
      'The testnet RPC keeps about seven days of events, so keep the output file as your record.',
      'Reads STELLAR_RPC_URL.',
    ],
    needsLive: false,
    usage: async () => (await import('./scan/cli.ts')).SCAN_USAGE,
    run: async (args, io) => {
      const { runScan, SCAN_USAGE } = await import('./scan/cli.ts');
      return withDeployments(args, SCAN_USAGE, (rest, path) =>
        runScan(rest, {
          deployments: () => parseDeployments(io.read(path ?? root(DEPLOYMENTS))),
          fetch: io.fetch,
          read: (file) => (existsSync(file) ? io.read(file) : undefined),
          write: io.write,
          rpcUrl: setting(io.env, 'STELLAR_RPC_URL'),
        }),
      );
    },
  },
  attack: {
    summary:
      'Simulate attacks on the deployed treasury and receiver and check each is refused with the expected contract ' +
      'error. Nothing is submitted and no key is needed.',
    options: [
      '--deployments <file>  The contract record to read. Defaults to data/deployments.json.',
      'Reads STELLAR_RPC_URL.',
    ],
    needsLive: false,
    usage: async () => (await import('./attack/cli.ts')).ATTACK_USAGE,
    run: async (args, io) => {
      const { runAttack, ATTACK_USAGE, scanDeposits } = await import('./attack/cli.ts');
      const { realSimulate } = await import('./attack/simulate.ts');
      return withDeployments(args, ATTACK_USAGE, (rest, path) =>
        runAttack(rest, {
          read: io.read,
          deposits: scanDeposits(io.fetch),
          simulate: realSimulate,
          rpcUrl: setting(io.env, 'STELLAR_RPC_URL'),
          root,
          deploymentsPath: path ?? root(DEPLOYMENTS),
        }),
      );
    },
  },
  memos: memosCommand,
  demo: {
    summary: 'Replay the recorded testnet run from fixtures, with no keys.',
    options: [
      '--live            Burn on Ethereum Sepolia for real. Needs keys and about 15 minutes.',
      '--record <file>  Save the live arrivals to a file.',
      '--html <out.html>  Also write the review page.',
    ],
    needsLive: true,
    usage: async () => (await import('./demo/run.ts')).DEMO_USAGE,
    run: async (args, io) =>
      (await import('./demo/run.ts')).runDemo(args, {
        ...io,
        fixtures: root('test/fixtures/demo'),
        customers: root('data/customers.json'),
        approvers: root('data/approvers.json'),
        deployments: root(DEPLOYMENTS),
      }),
  },
  'deploy-factory': {
    summary: 'Deploy the deposit factory of a network for the recorded receiver and add it to the contract record.',
    options: [
      '--network <ethereum-sepolia|base-sepolia|arbitrum-sepolia|op-sepolia|avalanche-fuji>  Where to deploy. Defaults to ethereum-sepolia.',
      '--replace  Keep the old factory of that network in the history.',
      '--deployments <file>  The contract record to read and update. Defaults to data/deployments.json.',
      'Needs npm run build:evm first. Reads EVM_PRIVATE_KEY and the network RPC, EVM_RPC_URL_<NETWORK>, such as EVM_RPC_URL_BASE_SEPOLIA.',
    ],
    needsLive: false,
    usage: async () => (await import('./deposit/cli.ts')).DEPLOY_FACTORY_USAGE,
    run: async (args, io) => {
      const { runDeployFactory, DEPLOY_FACTORY_USAGE } = await import('./deposit/cli.ts');
      return withDeployments(args, DEPLOY_FACTORY_USAGE, (rest, path) =>
        runDeployFactory(rest, io, {
          deployments: path ?? root(DEPLOYMENTS),
          artifact: root('contracts/evm/artifacts/contracts/evm/src/DepositFactory.sol/DepositFactory.json'),
        }),
      );
    },
  },
  deploy: {
    summary: 'Build and deploy the treasury and receiver contracts to testnet.',
    options: [
      '--out <file>  Write the record there instead of data/deployments.json.',
      '--force       Overwrite an existing record.',
      '--customers <ids>  Issues these customer IDs, such as 7,43. Without it every deposit is unmatched. Not used with --sandbox.',
      '--approver <address>  The Stellar approver of the new treasury. It cannot be the admin. ' +
        'Defaults to the approver of the record it replaces. Not used with --sandbox.',
      '--limit <usdc>  The most the Stellar approver settles alone. 0 means always two approvers.',
      '--pq-limit <usdc>  With --sandbox: the same limit for the post-quantum approver.',
      '--sandbox     Add a Test mode receiver and treasury to the existing record. ' +
        'Its approvers are a fresh Stellar key and a fresh post-quantum key. ' +
        'Only their public keys are kept, in data/sandbox-approver.json and data/sandbox-pq-approver.json.',
      '--rotate-approver  With --sandbox: swap the Test mode Stellar approver for a new key.',
      '--rotate-pq-approver  With --sandbox: swap the Test mode post-quantum approver for a new key.',
      '--approver-secret-file <file>  With --sandbox: use this Stellar key instead of a new one.',
      '--approver-secret-out <file>  With --sandbox: write the new Stellar secret there. The file must sit outside the repository.',
      '--pq-secret-out <file>  With --sandbox: write the new post-quantum secret there. The file must sit outside the repository.',
      'Needs the stellar CLI and Rust with the wasm32v1-none target. The admin of the new contracts is the stellar CLI ' +
        'identity STELLAR_IDENTITY, which defaults to inflowtrace-testnet and is made and funded if missing.',
      'Reads STELLAR_BIN and STELLAR_IDENTITY. STELLAR_SECRET_KEY is not used.',
    ],
    needsLive: false,
    usage: async () => (await import('./deploy/cli.ts')).DEPLOY_USAGE,
    run: async (args, io) => (await import('./deploy/cli.ts')).runDeploy(args, io),
  },
};

export function run(args: string[], io?: Io): Promise<CliResult> {
  return dispatch(args, COMMANDS, root('package.json'), async (command) => io ?? (await realIo(command.needsLive)));
}
