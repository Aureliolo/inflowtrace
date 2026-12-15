import { Keypair, rpc } from '@stellar/stellar-sdk';
import type { Hex } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import type { ChainName } from '../burn/chains.ts';
import { CHAINS } from '../burn/chains.ts';
import type { BurnCall } from '../burn/plan.ts';
import { evmKey, sendBurn } from '../burn/send.ts';
import { parseDeployments, type Deployments } from '../deploy/record.ts';
import { waitForAttestation, type Attestation } from '../relayer/attestation.ts';
import type { ReceiveClient } from '../relayer/deliver.ts';
import { createReceiveClient } from '../relayer/stellar.ts';
import { identitySecret, realExec, setting, type Exec } from '../stellar-cli.ts';

/** Everything the burn, relay and demo commands reach outside the process for. */
export interface Live {
  deployments: () => Deployments;
  /** The EVM address that signs the burns. */
  sender: () => string;
  sendBurn: (call: BurnCall) => Promise<Hex>;
  attest: (chain: ChainName, burnTx: string) => Promise<Attestation>;
  receiveClient: () => ReceiveClient;
}

const TESTNET_RPC = 'https://soroban-testnet.stellar.org';
const TESTNET_PASSPHRASE = 'Test SDF Network ; September 2015';
const POLL_MS = 15_000;
const WAIT_MS = 45 * 60_000;

export function realLive(env: Record<string, string | undefined>, readFile: (path: string) => string, deploymentsPath: string, exec: Exec = realExec): Live {
  const deployments = (): Deployments => parseDeployments(readFile(deploymentsPath));
  return {
    deployments,
    sender: () => privateKeyToAccount(evmKey(env)).address,
    sendBurn: (call) => sendBurn(call, { env, rpcUrl: setting(env, 'EVM_RPC_URL') }),
    attest: (chain, burnTx) =>
      waitForAttestation((url) => fetch(url), CHAINS[chain].domain, burnTx, { intervalMs: POLL_MS, timeoutMs: WAIT_MS }),
    receiveClient: () =>
      createReceiveClient({
        server: new rpc.Server(setting(env, 'STELLAR_RPC_URL') ?? TESTNET_RPC),
        receiver: deployments().receiver.id,
        signer: Keypair.fromSecret(setting(env, 'STELLAR_SECRET_KEY') ?? identitySecret(exec, env)),
        networkPassphrase: TESTNET_PASSPHRASE,
      }),
  };
}
