import { createPublicClient, http, parseAbi, type Hex } from 'viem';
import { CHAINS } from '../burn/chains.ts';
import { rpcCall, TESTNET_RPC } from '../scan/rpc.ts';
import { scan, type ScannedDeposit } from '../scan/scan.ts';
import type { WebConfig } from './config.ts';
import { rpc } from '@stellar/stellar-sdk';
import { arrivalsOf, attribute, depositAddressOf, follow, type NetworkId, type Progress, type Sent, type Session, type SourceState } from './pay-model.ts';
import { browserFetch } from './shared.ts';

const balanceAbi = parseAbi(['function balanceOf(address account) view returns (uint256)']);
const STELLAR_SCALE = 10n;

export interface Reads {
  latestLedger(): Promise<number>;
  held(network: NetworkId): Promise<bigint>;
  deposits(fromLedger: number): Promise<readonly ScannedDeposit[]>;
  source(sent: Sent): Promise<SourceState>;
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
  const known = previous?.ledger === undefined ? undefined : { ...previous, ledger: previous.ledger };
  const session = known ? (switched ? { ...known, held, base: held, baseNetwork: want.network } : known) : await reads.latestLedger().then((ledger): Session & { ledger: number } => ({ ledger, openedAt: previous?.openedAt ?? now, held, base: held, baseNetwork: want.network }), () => undefined);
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
  const stellar = new rpc.Server(TESTNET_RPC);
  return {
    source: async ({ network, tx }) => {
      if (network === 'stellar') {
        const { status } = await stellar.getTransaction(tx).catch(() => ({ status: undefined }));
        return status === rpc.Api.GetTransactionStatus.SUCCESS ? 'success' : status === rpc.Api.GetTransactionStatus.FAILED ? 'failed' : 'unknown';
      }
      const receipt = await createPublicClient({ chain: CHAINS[network].viemChain, transport: http() }).getTransactionReceipt({ hash: tx as Hex }).catch(() => undefined);
      return receipt ? (receipt.status === 'success' ? 'success' : 'failed') : 'unknown';
    },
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
