import { Keypair, rpc } from '@stellar/stellar-sdk';
import { http } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { CHAINS, STELLAR_DOMAIN } from "../burn/chains.js";
import { evmKey } from "../burn/send.js";
import { depositFactoryOn } from "../deploy/record.js";
import { evmSweeps } from "../deposit/sweep.js";
import { checkAttestationsTo } from "../relayer/attestation.js";
import { createReceiveClient } from "../relayer/stellar.js";
import { TESTNET_RPC } from "../scan/rpc.js";
import { setting } from "../stellar-cli.js";
import { evmReader, receiverBytes32 } from "./reader.js";
const TESTNET_PASSPHRASE = 'Test SDF Network ; September 2015';
export const watchRpcName = (chain) => `EVM_RPC_URL_${chain.toUpperCase().replaceAll('-', '_')}`;
export const watchRpc = (env, chain) => setting(env, watchRpcName(chain)) ?? CHAINS[chain].rpc;
export function stellarAccess(env, secret) {
    let signer;
    return () => ({
        server: new rpc.Server(setting(env, 'STELLAR_RPC_URL') ?? TESTNET_RPC),
        signer: (signer ??= Keypair.fromSecret(secret())),
        networkPassphrase: TESTNET_PASSPHRASE,
    });
}
export function watchWiring(env, deployments, stellar) {
    return {
        attestOnce: (chain, burnTx) => checkAttestationsTo((url) => fetch(url), CHAINS[chain].domain, burnTx, STELLAR_DOMAIN, receiverBytes32(deployments().receiver.id)),
        burnReader: (chain) => evmReader(chain, receiverBytes32(deployments().receiver.id), { rpcUrl: watchRpc(env, chain) }),
        depositSweeps: (chain) => {
            const record = deployments();
            const factory = depositFactoryOn(record, chain);
            if (!factory)
                return undefined;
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
