import type { Hex } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import type { ChainName } from '../burn/chains.ts';
import { CHAINS, STELLAR_DOMAIN } from '../burn/chains.ts';
import type { BurnCall } from '../burn/plan.ts';
import { evmKey, sendBurn } from '../burn/send.ts';
import { parseDeployments, type Deployments } from '../deploy/record.ts';
import { receiveOnEvm } from '../refund/evm.ts';
import type { RefundClient } from '../refund/refund.ts';
import type { CreditClient } from '../refund/credit.ts';
import type { ReleaseClient } from '../refund/release.ts';
import { createSettler } from '../refund/stellar.ts';
import { fetchFastFeeBps } from '../burn/fee.ts';
import { waitForAttestation, type Attestation, type Attested } from '../relayer/attestation.ts';
import type { ReceiveClient } from '../relayer/deliver.ts';
import type { DepositSweeps } from '../deposit/sweep.ts';
import type { ChainReader } from '../watch/reader.ts';
import { stellarAccess, watchWiring } from '../watch/wiring.ts';
import { identitySecret, realExec, setting, type Exec } from '../stellar-cli.ts';

/** Everything the burn, relay and demo commands reach outside the process for. */
export interface Live {
  deployments: () => Deployments;
  /** The EVM address that signs the burns. */
  sender: () => string;
  sendBurn: (call: BurnCall) => Promise<Hex>;
  attest: (chain: ChainName, burnTx: string) => Promise<Attestation>;
  /** One look at Iris, without waiting: every message of the transaction bound for Stellar. Undefined while any is not attested. */
  attestOnce: (chain: ChainName, burnTx: string) => Promise<Attested | undefined>;
  /** Circle's fast transfer fee in basis points from this chain to Stellar. Throws when there is none or it is too high. */
  fastFeeBps: (chain: ChainName) => Promise<number>;
  /** Reads the burns that name our receiver on one chain. */
  burnReader: (chain: ChainName) => ChainReader;
  /** The deposit addresses to sweep, or undefined when no factory is recorded. Needs the EVM key. */
  depositSweeps: () => DepositSweeps | undefined;
  receiveClient: () => ReceiveClient;
  refundClient: () => RefundClient;
  creditClient: () => CreditClient;
  releaseClient: () => ReleaseClient;
  /** Checks the stellar CLI and every key the command needs, before anything is sent. Returns the Stellar address that signs, and throws a plain message when something is missing. */
  preflight: (needs: { evm: boolean }) => string;
}

const POLL_MS = 15_000;
const WAIT_MS = 45 * 60_000;

export function realLive(env: Record<string, string | undefined>, readFile: (path: string) => string, deploymentsPath: string, exec: Exec = realExec): Live {
  const deployments = (): Deployments => parseDeployments(readFile(deploymentsPath));
  const stellar = stellarAccess(env, () => setting(env, 'STELLAR_SECRET_KEY') ?? identitySecret(exec, env));
  const settler = () => createSettler({ ...stellar(), treasury: deployments().treasury.id });
  return {
    deployments,
    sender: () => privateKeyToAccount(evmKey(env)).address,
    sendBurn: (call) => sendBurn(call, { env, rpcUrl: setting(env, 'EVM_RPC_URL') }),
    attest: (chain, burnTx) =>
      waitForAttestation((url) => fetch(url), CHAINS[chain].domain, burnTx, { intervalMs: POLL_MS, timeoutMs: WAIT_MS }),
    ...watchWiring(env, deployments, stellar),
    fastFeeBps: (chain) => fetchFastFeeBps((url) => fetch(url), CHAINS[chain].domain, STELLAR_DOMAIN),
    creditClient: settler,
    releaseClient: settler,
    preflight: ({ evm }) => {
      if (evm) evmKey(env);
      return stellar().signer.publicKey();
    },
    refundClient: () => {
      return {
        ...settler(),
        attest: (burnTx) => waitForAttestation((url) => fetch(url), STELLAR_DOMAIN, burnTx, { intervalMs: POLL_MS, timeoutMs: WAIT_MS }),
        receive: (chain, { message, attestation }) => receiveOnEvm(chain, message as Hex, attestation as Hex, { env, rpcUrl: setting(env, 'EVM_RPC_URL') }),
      };
    },
  };
}
