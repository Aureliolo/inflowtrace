import { createPublicClient, custom, parseAbi, TransactionReceiptNotFoundError, type Address, type Hex } from 'viem';
import { CHAINS, USDC_ASSET, type ChainName } from '../burn/chains.ts';
import { rpcCall, TESTNET_RPC } from '../scan/rpc.ts';
import { scan, type ScannedDeposit } from '../scan/scan.ts';
import type { WebConfig } from './config.ts';
import { Asset, Networks, rpc } from '@stellar/stellar-sdk';
import {
  arrivalsOf,
  attribute,
  depositAddressOf,
  follow,
  ofThisLink,
  LEDGER_LAG_SECONDS,
  type NetworkId,
  type Progress,
  type Sent,
  type Session,
  type SourceReport,
} from './pay-model.ts';
import { browserFetch, rpcFetch } from './shared.ts';
import { sourceTransport, sourceTransports } from './transit.ts';
import { BURN_TO_STELLAR } from '../scan/message.ts';
import type { Invoice } from '../recovery/types.ts';

const balanceAbi = parseAbi(['function balanceOf(address account) view returns (uint256)']);
const LEDGER_MARGIN = 12;

export interface Reads {
  latestLedger(): Promise<number>;
  held(network: NetworkId): Promise<bigint>;
  deposits(fromLedger: number): Promise<readonly ScannedDeposit[]>;
  source(sent: Sent, nowSeconds: number): Promise<SourceReport>;
}

export interface Want {
  requested: bigint;
  minimum: bigint;
  customerId: bigint;
  network: NetworkId;
  burn?: bigint;
  open?: readonly Invoice[];
}

export interface Polled {
  session: Session;
  progress?: Progress;
}

export async function pollOnce(
  reads: Reads,
  want: Want,
  previous: Session | undefined,
  now: number,
): Promise<Polled | undefined> {
  const held = await reads.held(want.network).catch(() => undefined);
  if (held === undefined) return undefined;
  const left = previous?.baseNetwork;
  const switched = left !== undefined && left !== want.network;
  const known = previous?.ledger === undefined ? undefined : { ...previous, ledger: previous.ledger };
  const startedAt = (latest: number): number =>
    previous?.sent ? Math.max(1, latest - Math.ceil((now - previous.sent.at) / 5000) - LEDGER_MARGIN) : latest;
  const session = known
    ? switched
      ? {
          ...known,
          held,
          base: known.bases?.[want.network] ?? held,
          baseNetwork: want.network,
          bases: { ...known.bases, [left]: known.base },
        }
      : known
    : await reads.latestLedger().then(
        (ledger): Session & { ledger: number } => ({
          ledger: startedAt(ledger),
          openedAt: previous?.openedAt ?? now,
          held,
          base: held,
          baseNetwork: want.network,
        }),
        () => undefined,
      );
  if (!session) return undefined;
  const deposits = await reads.deposits(session.ledger).catch(() => undefined);
  const attributed = attribute(arrivalsOf(deposits ?? [], want.customerId), session.base);
  const fresh = attributed.mine.filter((a) => a.at > (session.after ?? 0));
  const above = (units: bigint): bigint => (units > session.base ? units - session.base : 0n);
  const retained = (units: bigint): bigint =>
    session.receivedAt !== undefined && session.held > units ? session.held : units;
  const link = ofThisLink(fresh, want.requested, want.minimum, want.network, want.open ?? [], {
    pending: above(retained(held)),
    ...(want.burn !== undefined && { burn: want.burn }),
  });
  const elsewhere = above(held) > 0n && link.held(above(held)) === 0n;
  const peak = retained(elsewhere ? session.base : held);
  const next: Session = { ...session, held: peak };
  if (!deposits) return { session: next };
  const followed = follow(want.requested, want.minimum, {
    held: above(peak),
    ...(want.burn !== undefined && { burn: want.burn }),
    arrivals: link.mine,
    earlier: attributed.earlier,
    ...(session.receivedAt !== undefined && { receivedAt: session.receivedAt }),
    now,
  });
  const covered =
    followed.stage === 'underpaid' &&
    link.mine.some((a) => a.amount >= want.minimum) &&
    link.held(above(held)) >= followed.remaining;
  const asked = covered ? { ...followed, sent: true as const } : followed;
  const progress =
    link.elsewhere && (asked.stage === 'waiting' || asked.stage === 'underpaid')
      ? { ...asked, elsewhere: link.elsewhere }
      : asked;
  if (progress.stage === 'waiting' || progress.stage === 'sent' || next.receivedAt !== undefined)
    return { session: next, progress };
  return { session: { ...next, receivedAt: now, network: want.network }, progress };
}

async function usdcOf(network: ChainName, address: Address): Promise<bigint> {
  const chain = CHAINS[network];
  const client = createPublicClient({ chain: chain.viemChain, transport: sourceTransport(network) });
  const units = await client.readContract({
    address: chain.usdc,
    abi: balanceAbi,
    functionName: 'balanceOf',
    args: [address],
  });
  return units * BURN_TO_STELLAR;
}

export async function walletBalance(network: NetworkId, account: string): Promise<bigint | undefined> {
  if (network !== 'stellar') return usdcOf(network, account as Address);
  const [code, issuer] = USDC_ASSET.split(':') as [string, string];
  const reply = await new rpc.Server(TESTNET_RPC).getAssetBalance(account, new Asset(code, issuer), Networks.TESTNET);
  return reply.balanceEntry && BigInt(reply.balanceEntry.amount);
}

// The nonce and the receipt come from one address, and one lagging address cannot call a payment missing.
async function evmSource(
  network: ChainName,
  hash: Hex,
  sentAt: number,
  sent: { from: string; nonce: number } | undefined,
): Promise<SourceReport> {
  let known = sent;
  let misses = 0;
  for (const transport of sourceTransports(network)) {
    const client = createPublicClient({ chain: CHAINS[network].viemChain, transport });
    try {
      known ??= await client.getTransaction({ hash }).then(
        (found) => ({ from: found.from, nonce: Number(found.nonce) }),
        () => undefined,
      );
      const count = known && (await client.getTransactionCount({ address: known.from as Hex, blockTag: 'latest' }));
      const receipt = await client.getTransactionReceipt({ hash }).catch((error: unknown) => {
        if (error instanceof TransactionReceiptNotFoundError) return null;
        throw error;
      });
      if (receipt) return { state: receipt.status === 'success' ? 'success' : 'failed' };
      if (!known || count === undefined || count <= known.nonce) return { state: 'pending', ...known };
      misses += 1;
      if (misses > 1 || (await client.getBlock()).timestamp * 1000n > BigInt(sentAt))
        return { state: 'missing', ...known };
    } catch {
      continue;
    }
  }
  return misses > 0 ? { state: 'pending', ...known } : { state: 'error' };
}

export function readsOf({ deployments }: WebConfig, customerId: bigint): Reads {
  const stellar = new rpc.Server(TESTNET_RPC);
  return {
    source: async ({ network, tx, from, nonce, expires, at }, nowSeconds) => {
      if (network === 'stellar') {
        try {
          const { status } = await stellar.getTransaction(tx);
          if (status === rpc.Api.GetTransactionStatus.SUCCESS) return { state: 'success' };
          if (status === rpc.Api.GetTransactionStatus.FAILED) return { state: 'failed' };
          return { state: expires !== undefined && nowSeconds > expires + LEDGER_LAG_SECONDS ? 'dropped' : 'pending' };
        } catch {
          return { state: 'error' };
        }
      }
      return evmSource(network, tx as Hex, at, nonce !== undefined && from !== undefined ? { from, nonce } : undefined);
    },
    latestLedger: async () =>
      ((await rpcCall(browserFetch, TESTNET_RPC, 'getLatestLedger')) as { sequence: number }).sequence,
    held: async (network) => {
      if (network === 'stellar') return 0n;
      const address = depositAddressOf(deployments, network, customerId);
      return address ? usdcOf(network, address) : 0n;
    },
    deposits: async (fromLedger) =>
      (
        await scan(rpcFetch, {
          rpcUrl: TESTNET_RPC,
          usdc: deployments.usdc,
          treasury: deployments.treasury.id,
          receiver: deployments.receiver.id,
          fromLedger,
        })
      ).deposits,
  };
}

export async function walletNonce(provider: Parameters<typeof custom>[0], hash: string): Promise<number | undefined> {
  const found = await createPublicClient({ transport: custom(provider) })
    .getTransaction({ hash: hash as Hex })
    .catch(() => undefined);
  return found?.nonce;
}
