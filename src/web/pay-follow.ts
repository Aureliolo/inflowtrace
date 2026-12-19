import { createPublicClient, http, parseAbi } from 'viem';
import { CHAINS } from '../burn/chains.ts';
import { rpcCall, TESTNET_RPC } from '../scan/rpc.ts';
import { scan, type ScannedDeposit } from '../scan/scan.ts';
import type { WebConfig } from './config.ts';
import { arrivalsOf, attribute, depositAddressOf, follow, type NetworkId, type Progress, type Session } from './pay-model.ts';
import { browserFetch } from './shared.ts';

const balanceAbi = parseAbi(['function balanceOf(address account) view returns (uint256)']);
const STELLAR_SCALE = 10n;

export interface Reads {
  latestLedger(): Promise<number>;
  held(network: NetworkId): Promise<bigint>;
  deposits(fromLedger: number): Promise<readonly ScannedDeposit[]>;
}

export interface Want {
  requested: bigint;
  minimum: bigint;
  customerId: bigint;
  network: NetworkId;
  burn?: bigint;
}

export interface Polled {
  session: Session;
  progress?: Progress;
}

export async function pollOnce(reads: Reads, want: Want, previous: Session | undefined, now: number): Promise<Polled | undefined> {
  const held = await reads.held(want.network).catch(() => 0n);
  const switched = previous?.baseNetwork !== undefined && previous.baseNetwork !== want.network;
  const session = previous ? (switched ? { ...previous, held, base: held, baseNetwork: want.network } : previous) : await reads.latestLedger().then((ledger): Session => ({ ledger, openedAt: now, held, base: held, baseNetwork: want.network }), () => undefined);
  if (!session) return undefined;
  const peak = held > session.held ? held : session.held;
  const deposits = await reads.deposits(session.ledger).catch(() => undefined);
  const next: Session = { ...session, held: peak };
  if (!deposits) return { session: next };
  const { mine, earlier } = attribute(arrivalsOf(deposits, want.customerId), session.base);
  const progress = follow(want.requested, want.minimum, { held: peak > session.base ? peak - session.base : 0n, ...(want.burn !== undefined && { burn: want.burn }), arrivals: mine, earlier, ...(session.receivedAt !== undefined && { receivedAt: session.receivedAt }), now });
  if (progress.stage === 'waiting' || progress.stage === 'sent' || next.receivedAt !== undefined) return { session: next, progress };
  return { session: { ...next, receivedAt: now, network: want.network }, progress };
}

export function readsOf({ deployments }: WebConfig, customerId: bigint): Reads {
  return {
    latestLedger: async () => ((await rpcCall(browserFetch, TESTNET_RPC, 'getLatestLedger')) as { sequence: number }).sequence,
    held: async (network) => {
      if (network === 'stellar') return 0n;
      const address = depositAddressOf(deployments, network, customerId);
      if (!address) return 0n;
      const chain = CHAINS[network];
      const client = createPublicClient({ chain: chain.viemChain, transport: http() });
      return (await client.readContract({ address: chain.usdc, abi: balanceAbi, functionName: 'balanceOf', args: [address] })) * STELLAR_SCALE;
    },
    deposits: async (fromLedger) => (await scan(browserFetch, { rpcUrl: TESTNET_RPC, usdc: deployments.usdc, treasury: deployments.treasury.id, receiver: deployments.receiver.id, fromLedger })).deposits,
  };
}
