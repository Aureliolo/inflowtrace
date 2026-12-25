import type { Hex } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import type { ChainName } from '../burn/chains.ts';
import { CHAINS, STELLAR_DOMAIN } from '../burn/chains.ts';
import type { BurnCall } from '../burn/plan.ts';
import { evmKey, sendBurn } from '../burn/send.ts';
import { parseDeployments, type Deployments } from '../deploy/record.ts';
import { receivedOnEvm, receiveOnEvm } from '../refund/evm.ts';
import type { RefundClient } from '../refund/refund.ts';
import type { CreditClient } from '../refund/credit.ts';
import type { ReleaseClient } from '../refund/release.ts';
import { createSettler } from '../refund/stellar.ts';
import { fetchFastFeeBps } from '../burn/fee.ts';
import { waitForAttestation, type Attestation, type Attested } from '../relayer/attestation.ts';
import type { ReceiveClient } from '../relayer/deliver.ts';
import { createPayClient, type PayClient } from '../relayer/stellar.ts';
import type { DepositSweeps } from '../deposit/sweep.ts';
import type { ChainReader } from '../watch/reader.ts';
import { stellarAccess, watchRpc, watchWiring } from '../watch/wiring.ts';
import { identitySecret, realExec, setting, type Exec } from '../stellar-cli.ts';

export interface Live {
  deployments: () => Deployments;
  sender: () => string;
  sendBurn: (call: BurnCall) => Promise<Hex>;
  attest: (chain: ChainName, burnTx: string) => Promise<Attestation>;
  attestOnce: (chain: ChainName, burnTx: string) => Promise<Attested | undefined>;
  fastFeeBps: (chain: ChainName) => Promise<number>;
  burnReader: (chain: ChainName) => ChainReader;
  depositSweeps: (chain: ChainName) => DepositSweeps | undefined;
  receiveClient: () => ReceiveClient;
  refundClient: () => RefundClient;
  creditClient: () => CreditClient;
  releaseClient: () => ReleaseClient;
  payClient: () => PayClient;
  preflight: (needs: { evm: boolean }) => string;
}

const POLL_MS = 15_000;
const WAIT_MS = 45 * 60_000;

export function realLive(
  env: Record<string, string | undefined>,
  readFile: (path: string) => string,
  deploymentsPath: string,
  exec: Exec = realExec,
): Live {
  const deployments = (): Deployments => parseDeployments(readFile(deploymentsPath));
  const stellar = stellarAccess(env, () => setting(env, 'STELLAR_SECRET_KEY') ?? identitySecret(exec, env));
  const settler = () => createSettler({ ...stellar(), treasury: deployments().treasury.id });
  return {
    deployments,
    sender: () => privateKeyToAccount(evmKey(env)).address,
    sendBurn: (call) => sendBurn(call, { env, rpcUrl: watchRpc(env, call.chain) }),
    attest: (chain, burnTx) =>
      waitForAttestation((url) => fetch(url), CHAINS[chain].domain, burnTx, {
        intervalMs: POLL_MS,
        timeoutMs: WAIT_MS,
      }),
    ...watchWiring(env, deployments, stellar),
    fastFeeBps: (chain) => fetchFastFeeBps((url) => fetch(url), CHAINS[chain].domain, STELLAR_DOMAIN),
    creditClient: settler,
    releaseClient: settler,
    payClient: () => createPayClient({ ...stellar(), receiver: deployments().receiver.id }),
    preflight: ({ evm }) => {
      if (evm) evmKey(env);
      return stellar().signer.publicKey();
    },
    refundClient: () => {
      return {
        ...settler(),
        attest: (burnTx) =>
          waitForAttestation((url) => fetch(url), STELLAR_DOMAIN, burnTx, { intervalMs: POLL_MS, timeoutMs: WAIT_MS }),
        received: (chain, message) => receivedOnEvm(chain, message, watchRpc(env, chain)),
        receive: (chain, { message, attestation }) =>
          receiveOnEvm(chain, message as Hex, attestation as Hex, { env, rpcUrl: watchRpc(env, chain) }),
      };
    },
  };
}
