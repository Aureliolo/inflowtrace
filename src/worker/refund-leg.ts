import { xdr } from '@stellar/stellar-sdk';
import { createPublicClient, http, parseAbi, type Hex } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { CHAINS, chainOfDomain, STELLAR_DOMAIN, type ChainName } from '../burn/chains.ts';
import { evmKey } from '../burn/send.ts';
import { MIN_SWEEP_GAS } from '../deposit/sweep.ts';
import { receiveOnEvm } from '../refund/evm.ts';
import { checkAttestation, type Attestation } from '../relayer/attestation.ts';
import { rpcCall, TESTNET_RPC, type RpcFetch } from '../scan/rpc.ts';
import { fetchEvents, settlement } from '../scan/scan.ts';
import { setting } from '../stellar-cli.ts';
import { watchRpcName } from '../watch/wiring.ts';
import { guarded, SendBusy, type Gate } from './send-lock.ts';

export const MAX_LEGS = 2;
const MAX_CHECKED = 6;
const WINDOW_LEDGERS = 5000;
const RETENTION_MARGIN = 100;
const usedNonces = parseAbi(['function usedNonces(bytes32 nonce) view returns (uint256)']);

export interface PendingRefund {
  burnTx: string;
  chain: ChainName;
}

export interface RefundLegDeps {
  refunds: () => Promise<PendingRefund[]>;
  attest: (burnTx: string) => Promise<Attestation | undefined>;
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
  for (const { burnTx, chain } of open) {
    if (sent >= MAX_LEGS) break;
    try {
      const attestation = await deps.attest(burnTx);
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
  const client = (chain: ChainName) => createPublicClient({ chain: CHAINS[chain].viemChain, transport: http(setting(env, watchRpcName(chain))) });
  return {
    refunds: async () => {
      const health = (await rpcCall(rpcFetch, rpcUrl, 'getHealth')) as { oldestLedger: number; latestLedger: number };
      const from = Math.max(health.latestLedger - WINDOW_LEDGERS, health.oldestLedger + RETENTION_MARGIN);
      const events = await fetchEvents(rpcFetch, rpcUrl, [{ type: 'contract', contractIds: [treasury] }], from);
      return events.flatMap((event) => {
        const found = settlement(event, event.topic.map((topic) => xdr.ScVal.fromXdr(topic, 'base64')));
        const chain = chainOfDomain(Number(found?.key.split(':')[0]));
        return found?.settled.kind === 'refund' && chain ? [{ burnTx: event.txHash, chain }] : [];
      });
    },
    attest: (burnTx) => checkAttestation((url) => fetch(url), STELLAR_DOMAIN, burnTx),
    received: async (chain, message) => (await client(chain).readContract({ address: CHAINS[chain].messageTransmitter, abi: usedNonces, functionName: 'usedNonces', args: [`0x${message.slice(26, 90)}`] })) !== 0n,
    funded: async (chain) => (await client(chain).getBalance({ address: key().address })) >= MIN_SWEEP_GAS,
    receive: (chain, { message, attestation }) => receiveOnEvm(chain, message as Hex, attestation as Hex, { env, rpcUrl: setting(env, watchRpcName(chain)) }),
  };
}
