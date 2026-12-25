import { scValToNative, xdr } from '@stellar/stellar-sdk';
import { StrKey } from '@stellar/stellar-sdk/base';
import { createPublicClient, http, parseAbi, type Hex } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { CHAINS, chainOfDomain, STELLAR_DOMAIN, toCctpAmount, type ChainName } from '../burn/chains.ts';
import { evmKey } from '../burn/send.ts';
import { hasGas } from '../deposit/sweep.ts';
import { receiveOnEvm } from '../refund/evm.ts';
import { classifyAttestations, type Attestation } from '../relayer/attestation.ts';
import { isStellarBurn } from '../scan/message.ts';
import { rpcCall, TESTNET_RPC, type RpcFetch } from '../scan/rpc.ts';
import { fetchEvents, settlement } from '../scan/scan.ts';
import { setting } from '../stellar-cli.ts';
import { watchRpc } from '../watch/wiring.ts';
import { REFUND_WINDOW_LEDGERS } from './routes.ts';
import { guarded, SendBusy, type Gate } from './send-lock.ts';

export const MAX_LEGS = 2;
const MAX_CHECKED = 20;
const RETENTION_MARGIN = 100;
const usedNonces = parseAbi(['function usedNonces(bytes32 nonce) view returns (uint256)']);

export interface PendingRefund {
  burnTx: string;
  chain: ChainName;
  burner: string;
  amount: bigint;
}

export const FOREIGN = 'foreign';

export interface RefundLegDeps {
  refunds: () => Promise<PendingRefund[]>;
  attest: (refund: PendingRefund) => Promise<Attestation | typeof FOREIGN | undefined>;
  received: (chain: ChainName, message: string) => Promise<boolean>;
  funded: (chain: ChainName) => Promise<boolean>;
  receive: (chain: ChainName, attestation: Attestation) => Promise<Hex>;
}

export async function completeRefunds(deps: RefundLegDeps, gate: Gate, say: (line: string) => void): Promise<number> {
  const open: PendingRefund[] = [];
  for (const refund of (await deps.refunds()).reverse()) {
    if (open.length < MAX_CHECKED && (await gate.find(refund.burnTx)) === undefined) open.push(refund);
  }
  let sent = 0;
  let problems = 0;
  for (const refund of open) {
    const { burnTx, chain } = refund;
    if (sent >= MAX_LEGS) break;
    try {
      const attestation = await deps.attest(refund);
      if (attestation === FOREIGN) {
        say(`refund ${burnTx}: no single message to the refunded payer for the refunded amount, skipped`);
        await gate.save(burnTx, FOREIGN);
        continue;
      }
      if (!attestation) continue;
      if (await deps.received(chain, attestation.message)) {
        await gate.save(burnTx, chain);
        continue;
      }
      if (!(await deps.funded(chain))) {
        say(`refund ${burnTx}: the relayer key is low on gas on ${chain}, receive skipped`);
        continue;
      }
      const hash = await guarded(gate, () => deps.receive(chain, attestation));
      sent += 1;
      await gate.save(burnTx, `${chain} ${hash}`);
      say(`refund ${burnTx}: received on ${chain}, transaction ${hash} ${CHAINS[chain].explorer}${hash}`);
    } catch (error) {
      if (error instanceof SendBusy) {
        say(`refund ${burnTx}: another send holds the relayer key, receive postponed`);
        break;
      }
      problems += 1;
      say(`refund ${burnTx} on ${chain}: ${error instanceof Error ? error.name : 'Error'}`);
    }
  }
  return problems;
}

export function liveRefundLegs(env: Record<string, string | undefined>, treasury: string): RefundLegDeps {
  const rpcFetch: RpcFetch = (url, init) => fetch(url, init);
  const rpcUrl = setting(env, 'STELLAR_RPC_URL') ?? TESTNET_RPC;
  const key = (): ReturnType<typeof privateKeyToAccount> => privateKeyToAccount(evmKey(env));
  const client = (chain: ChainName) =>
    createPublicClient({ chain: CHAINS[chain].viemChain, transport: http(watchRpc(env, chain)) });
  return {
    refunds: async () => {
      const health = (await rpcCall(rpcFetch, rpcUrl, 'getHealth')) as { oldestLedger: number; latestLedger: number };
      const from = Math.max(health.latestLedger - REFUND_WINDOW_LEDGERS, health.oldestLedger + RETENTION_MARGIN);
      const events = await fetchEvents(rpcFetch, rpcUrl, [{ type: 'contract', contractIds: [treasury] }], from);
      return events.flatMap((event) => {
        const found = settlement(
          event,
          event.topic.map((topic) => xdr.ScVal.fromXdr(topic, 'base64')),
        );
        const chain = chainOfDomain(Number(found?.key.split(':')[0]));
        if (found?.settled.kind !== 'refund' || !chain) return [];
        const { burner, amount } = scValToNative(xdr.ScVal.fromXdr(event.value, 'base64')) as {
          burner: Uint8Array;
          amount: bigint;
        };
        return [{ burnTx: event.txHash, chain, burner: `0x${Buffer.from(burner).toString('hex')}`, amount }];
      });
    },
    attest: async ({ burnTx, chain, burner, amount }) => {
      const found = await classifyAttestations(
        (url) => fetch(url),
        STELLAR_DOMAIN,
        burnTx,
        CHAINS[chain].domain,
        burner,
        undefined,
        (bytes) => isStellarBurn(bytes, chain, toCctpAmount(amount), StrKey.decodeContract(treasury)),
      );
      if (found === undefined || found.listed === 0) return undefined;
      return found.ours === 1 ? found.done[0] : FOREIGN;
    },
    received: async (chain, message) =>
      (await client(chain).readContract({
        address: CHAINS[chain].messageTransmitter,
        abi: usedNonces,
        functionName: 'usedNonces',
        args: [`0x${message.slice(26, 90)}`],
      })) !== 0n,
    funded: (chain) => hasGas(client(chain), key().address),
    receive: (chain, { message, attestation }) =>
      receiveOnEvm(chain, message as Hex, attestation as Hex, { env, rpcUrl: watchRpc(env, chain) }),
  };
}
