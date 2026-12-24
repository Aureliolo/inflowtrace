import { privateKeyToAccount } from 'viem/accounts';
import { CHAINS, STELLAR_DOMAIN } from "../burn/chains.js";
import { evmKey, sendBurn } from "../burn/send.js";
import { parseDeployments } from "../deploy/record.js";
import { receiveOnEvm } from "../refund/evm.js";
import { createSettler } from "../refund/stellar.js";
import { fetchFastFeeBps } from "../burn/fee.js";
import { waitForAttestation } from "../relayer/attestation.js";
import { createPayClient } from "../relayer/stellar.js";
import { stellarAccess, watchRpc, watchWiring } from "../watch/wiring.js";
import { identitySecret, realExec, setting } from "../stellar-cli.js";
const POLL_MS = 15_000;
const WAIT_MS = 45 * 60_000;
export function realLive(env, readFile, deploymentsPath, exec = realExec) {
    const deployments = () => parseDeployments(readFile(deploymentsPath));
    const stellar = stellarAccess(env, () => setting(env, 'STELLAR_SECRET_KEY') ?? identitySecret(exec, env));
    const settler = () => createSettler({ ...stellar(), treasury: deployments().treasury.id });
    return {
        deployments,
        sender: () => privateKeyToAccount(evmKey(env)).address,
        sendBurn: (call) => sendBurn(call, { env, rpcUrl: watchRpc(env, call.chain) }),
        attest: (chain, burnTx) => waitForAttestation((url) => fetch(url), CHAINS[chain].domain, burnTx, {
            intervalMs: POLL_MS,
            timeoutMs: WAIT_MS,
        }),
        ...watchWiring(env, deployments, stellar),
        fastFeeBps: (chain) => fetchFastFeeBps((url) => fetch(url), CHAINS[chain].domain, STELLAR_DOMAIN),
        creditClient: settler,
        releaseClient: settler,
        payClient: () => createPayClient({ ...stellar(), receiver: deployments().receiver.id }),
        preflight: ({ evm }) => {
            if (evm)
                evmKey(env);
            return stellar().signer.publicKey();
        },
        refundClient: () => {
            return {
                ...settler(),
                attest: (burnTx) => waitForAttestation((url) => fetch(url), STELLAR_DOMAIN, burnTx, { intervalMs: POLL_MS, timeoutMs: WAIT_MS }),
                receive: (chain, { message, attestation }) => receiveOnEvm(chain, message, attestation, { env, rpcUrl: watchRpc(env, chain) }),
            };
        },
    };
}
