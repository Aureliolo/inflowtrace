import { Keypair, rpc } from '@stellar/stellar-sdk';
import { http } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import type { ChainName } from '../burn/chains.ts';
import { CHAINS, STELLAR_DOMAIN } from '../burn/chains.ts';
import { evmKey } from '../burn/send.ts';
import type { Deployments } from '../deploy/record.ts';
import { evmSweeps } from '../deposit/sweep.ts';
import { checkAttestationsTo } from '../relayer/attestation.ts';
import { createReceiveClient, type StellarAccess } from '../relayer/stellar.ts';
import { TESTNET_RPC } from '../scan/rpc.ts';
import { setting } from '../stellar-cli.ts';
import { evmReader, receiverBytes32 } from './reader.ts';
import type { Live } from '../live/live.ts';

const TESTNET_PASSPHRASE = 'Test SDF Network ; September 2015';

/** The setting that names the RPC watch reads one chain through. Never shared, since one endpoint serves one chain. */
export const watchRpcName = (chain: ChainName): string => `EVM_RPC_URL_${chain.toUpperCase().replaceAll('-', '_')}`;

/** The Stellar side of a run. The secret is read on first use and kept. */
export function stellarAccess(env: Record<string, string | undefined>, secret: () => string): () => StellarAccess & { server: rpc.Server } {
  let signer: Keypair | undefined;
  return () => ({
    server: new rpc.Server(setting(env, 'STELLAR_RPC_URL') ?? TESTNET_RPC),
    signer: (signer ??= Keypair.fromSecret(secret())),
    networkPassphrase: TESTNET_PASSPHRASE,
  });
}

export type WatchWiring = Pick<Live, 'attestOnce' | 'burnReader' | 'depositSweeps' | 'receiveClient'>;

/** What `watch` needs from the outside, free of the file system and the stellar CLI, so the command and the hosted relayer share it. */
export function watchWiring(env: Record<string, string | undefined>, deployments: () => Deployments, stellar: () => StellarAccess): WatchWiring {
  return {
    attestOnce: (chain, burnTx) => checkAttestationsTo((url) => fetch(url), CHAINS[chain].domain, burnTx, STELLAR_DOMAIN, receiverBytes32(deployments().receiver.id)),
    burnReader: (chain) => evmReader(chain, receiverBytes32(deployments().receiver.id), { rpcUrl: setting(env, watchRpcName(chain)) }),
    depositSweeps: () => {
      const { depositFactory: factory, customerIds } = deployments();
      if (!factory) return undefined;
      return evmSweeps({
        chain: 'ethereum-sepolia',
        factory,
        customerIds: (customerIds ?? []).map(BigInt),
        account: privateKeyToAccount(evmKey(env)),
        transport: http(setting(env, watchRpcName('ethereum-sepolia'))),
      });
    },
    receiveClient: () => createReceiveClient({ ...stellar(), receiver: deployments().receiver.id }),
  };
}
