import { Keypair, Networks, rpc } from '@stellar/stellar-sdk';
import { http } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import type { ChainName } from '../burn/chains.ts';
import { CHAINS, STELLAR_DOMAIN } from '../burn/chains.ts';
import { evmKey } from '../burn/send.ts';
import { depositFactoryOn, type Deployments } from '../deploy/record.ts';
import { evmSweeps } from '../deposit/sweep.ts';
import { checkAttestationsTo } from '../relayer/attestation.ts';
import { createReceiveClient, type StellarAccess } from '../relayer/stellar.ts';
import { TESTNET_RPC } from '../scan/rpc.ts';
import { setting } from '../stellar-cli.ts';
import { evmReader, receiverBytes32 } from './reader.ts';
import type { Live } from '../live/live.ts';

export const watchRpcName = (chain: ChainName): string => `EVM_RPC_URL_${chain.toUpperCase().replaceAll('-', '_')}`;

export const watchRpc = (env: Record<string, string | undefined>, chain: ChainName): string =>
  setting(env, watchRpcName(chain)) ?? CHAINS[chain].rpc;

function signerOf(secret: string): Keypair {
  try {
    return Keypair.fromSecret(secret);
  } catch (error) {
    throw new Error('STELLAR_SECRET_KEY is not a Stellar secret key (S...).', { cause: error });
  }
}

export function stellarAccess(
  env: Record<string, string | undefined>,
  secret: () => string,
): () => StellarAccess & { server: rpc.Server } {
  let signer: Keypair | undefined;
  return () => ({
    server: new rpc.Server(setting(env, 'STELLAR_RPC_URL') ?? TESTNET_RPC),
    signer: (signer ??= signerOf(secret())),
    networkPassphrase: Networks.TESTNET,
  });
}

export type WatchWiring = Pick<Live, 'attestOnce' | 'burnReader' | 'depositSweeps' | 'receiveClient'>;

export function watchWiring(
  env: Record<string, string | undefined>,
  deployments: () => Deployments,
  stellar: () => StellarAccess,
): WatchWiring {
  return {
    attestOnce: (chain, burnTx) =>
      checkAttestationsTo(
        (url) => fetch(url),
        CHAINS[chain].domain,
        burnTx,
        STELLAR_DOMAIN,
        receiverBytes32(deployments().receiver.id),
      ),
    burnReader: (chain) =>
      evmReader(chain, receiverBytes32(deployments().receiver.id), { rpcUrl: watchRpc(env, chain) }),
    depositSweeps: (chain) => {
      const record = deployments();
      const factory = depositFactoryOn(record, chain);
      if (!factory) return undefined;
      return evmSweeps({
        chain,
        factory,
        customerIds: (record.customerIds ?? []).map(BigInt),
        account: privateKeyToAccount(evmKey(env)),
        transport: http(watchRpc(env, chain)),
      });
    },
    receiveClient: () => createReceiveClient({ ...stellar(), receiver: deployments().receiver.id }),
  };
}
