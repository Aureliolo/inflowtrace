import { Networks } from '@stellar/stellar-sdk';
import { formatUnits, parseUnits, type Address } from 'viem';
import { CHAINS, USDC_ASSET, type ChainName } from '../burn/chains.ts';
import { planBurn, type BurnCall } from '../burn/plan.ts';
import { depositAddress, type DepositFactory } from '../deposit/address.ts';
import type { Deployments } from '../deploy/record.ts';
import { chainLabel as domainLabel, formatRounded, formatUsdc } from '../recovery/format.ts';
import type { ScannedDeposit } from '../scan/scan.ts';
import { muxedContractAddress } from '../strkey.ts';
import type { WebConfig } from './config.ts';

export interface PaymentInput {
  chain: string;
  amount: string;
  customerId: string;
}

export type PaymentPlan = { ok: true; call: BurnCall } | { ok: false; reasons: string[] };

const U64_MAX = 2n ** 64n - 1n;

export interface PayLink {
  customerId?: string;
  amount?: string;
}

export function parsePayLink(search: string): PayLink {
  const params = new URLSearchParams(search);
  const customerId = params.get('id')?.trim();
  const amount = params.get('amount')?.trim();
  return { ...(customerId && { customerId }), ...(amount && { amount }) };
}

const AMOUNT = /^[0-9]+(\.[0-9]{1,6})?$/;
const WHOLE_ID = /^[0-9]{1,20}$/;

export const linkIsValid = ({ customerId, amount }: PayLink, config: WebConfig): boolean => {
  if (customerId === undefined || amount === undefined) return false;
  const idOk = WHOLE_ID.test(customerId) && (config.deployments.customerIds ?? []).some((id) => BigInt(id) === BigInt(customerId));
  if (!idOk || !AMOUNT.test(amount) || Number(amount) <= 0) return false;
  return (Object.keys(CHAINS) as ChainName[]).some((chain) => planPayment({ chain, amount, customerId }, config).ok);
};

export interface AmountView {
  text: string;
  valid: boolean;
  exact?: string;
}

export function amountView(raw: string): AmountView {
  const text = raw.trim();
  if (/^-[0-9]*\.?[0-9]+$/.test(text) || (AMOUNT.test(text) && Number(text) === 0)) return { text: 'Amount must be above zero', valid: false };
  if (!AMOUNT.test(text)) return { text: 'Enter an amount', valid: false };
  const [whole = '0', fraction = ''] = text.split('.');
  const cents = (BigInt(whole) * 1_000_000n + BigInt(fraction.padEnd(6, '0')) + 5000n) / 10_000n;
  const exact = `${BigInt(whole).toLocaleString('en-US')}${fraction ? `.${fraction}` : ''}`;
  const rounded = `${(cents / 100n).toLocaleString('en-US')}.${String(cents % 100n).padStart(2, '0')}`;
  return { text: cents === 0n ? exact : rounded, valid: true, exact };
}

export const customerLabel = (raw: string): string => {
  const id = raw.trim();
  return `Customer ${WHOLE_ID.test(id) ? BigInt(id).toString() : id || 'unknown'}`;
};

export function planPayment({ chain, amount, customerId }: PaymentInput, { deployments }: WebConfig): PaymentPlan {
  const refused = (...reasons: string[]): PaymentPlan => ({ ok: false, reasons });
  if (!(chain in CHAINS)) return refused('Pick Ethereum Sepolia or Base Sepolia.');
  if (!WHOLE_ID.test(customerId) || BigInt(customerId) > U64_MAX) return refused('The customer id must be a whole number that fits in 64 bits.');
  const plan = planBurn({
    chain: chain as ChainName,
    amount,
    receiver: deployments.receiver.id,
    customerId: BigInt(customerId),
    issuedCustomerIds: deployments.customerIds?.map(BigInt) ?? [],
  });
  if (plan.ok) return plan;
  return refused(...plan.result.refusals.map((r) => `${r.message} ${r.fix}`));
}

const chainLabel = (name: ChainName): string => domainLabel(CHAINS[name].domain);

export type NetworkId = ChainName | 'stellar';

export const NETWORKS: readonly NetworkId[] = [...(Object.keys(CHAINS) as ChainName[]), 'stellar'];

export const networkLabel = (network: NetworkId): string => (network === 'stellar' ? 'Stellar' : chainLabel(network));

const STELLAR_SCALE = 10n;
const USDC_DECIMALS = 6;

export const toStellarUnits = (amount: string): bigint => parseUnits(amount, USDC_DECIMALS) * STELLAR_SCALE;

const fromStellarUnits = (units: bigint): string => formatUnits(units / STELLAR_SCALE, USDC_DECIMALS);

export const STELLAR_ISSUER = USDC_ASSET.split(':')[1] ?? '';

export type ScanTarget =
  | { kind: 'evm'; chain: ChainName; address: Address; amount: string; uri: string; usdc: Address; chainId: number }
  | { kind: 'stellar'; address: string; amount: string; uri: string }
  | { kind: 'unavailable'; reason: string };

const factoryOf = (deployments: Deployments, chain: ChainName): DepositFactory | undefined => (chain === 'base-sepolia' ? deployments.baseDepositFactory : deployments.depositFactory);

export function depositAddressOf(deployments: Deployments, chain: ChainName, customerId: bigint): Address | undefined {
  const factory = factoryOf(deployments, chain);
  return factory && depositAddress(factory, customerId);
}

export function scanTarget(network: NetworkId, customerId: string, units: bigint, { deployments }: WebConfig): ScanTarget {
  const amount = fromStellarUnits(units);
  const id = BigInt(customerId);
  if (network === 'stellar') {
    const address = muxedContractAddress(deployments.treasury.id, id);
    const query = new URLSearchParams({ destination: address, amount, asset_code: 'USDC', asset_issuer: STELLAR_ISSUER, network_passphrase: Networks.TESTNET });
    return { kind: 'stellar', address, amount, uri: `web+stellar:pay?${query.toString().replaceAll('+', '%20')}` };
  }
  const address = depositAddressOf(deployments, network, id);
  if (!address) return { kind: 'unavailable', reason: `${chainLabel(network)} has no deposit address yet. Use Connect wallet.` };
  const { usdc, viemChain } = CHAINS[network];
  return { kind: 'evm', chain: network, address, amount, usdc, chainId: viemChain.id, uri: `ethereum:${usdc}@${String(viemChain.id)}/transfer?address=${address}&uint256=${String(units / STELLAR_SCALE)}` };
}

const DELAYED_AFTER_MS = 15 * 60_000;

export interface Arrival {
  amount: bigint;
  txHash: string;
  at: number;
}

export interface Observed {
  held: bigint;
  burn?: bigint;
  arrivals: readonly Arrival[];
  receivedAt?: number;
  now: number;
}

export type Progress =
  | { stage: 'waiting' }
  | { stage: 'received' | 'delayed'; received: bigint }
  | { stage: 'underpaid'; received: bigint; remaining: bigint }
  | { stage: 'credited' | 'overpaid'; received: bigint; credited: bigint; at: number; txHash: string };

const total = (amounts: readonly bigint[]): bigint => amounts.reduce((sum, amount) => sum + amount, 0n);

export function follow(requested: bigint, minimum: bigint, seen: Observed): Progress {
  const credited = seen.arrivals.filter((a) => a.amount >= minimum);
  const received = [seen.held, seen.burn ?? 0n, total(seen.arrivals.map((a) => a.amount))].reduce((a, b) => (b > a ? b : a));
  const last = credited.at(-1);
  if (last) return { stage: received > requested ? 'overpaid' : 'credited', received, credited: total(credited.map((a) => a.amount)), at: last.at, txHash: last.txHash };
  if (received === 0n) return { stage: 'waiting' };
  if (received < minimum) return { stage: 'underpaid', received, remaining: requested - received };
  return { stage: seen.receivedAt !== undefined && seen.now - seen.receivedAt > DELAYED_AFTER_MS ? 'delayed' : 'received', received };
}

export interface Session {
  ledger: number;
  openedAt: number;
  receivedAt?: number;
  network?: NetworkId;
  held: bigint;
}

export const sessionKey = (treasury: string, customerId: string, amount: string): string => `inflowtrace-pay:${treasury}:${customerId}:${amount}`;

export function loadSession(store: Pick<Storage, 'getItem'>, key: string): Session | undefined {
  try {
    const raw = JSON.parse(store.getItem(key) ?? 'null') as { ledger?: unknown; openedAt?: unknown; receivedAt?: unknown; network?: unknown; held?: unknown } | null;
    if (!raw || typeof raw.ledger !== 'number' || typeof raw.openedAt !== 'number' || typeof raw.held !== 'string' || !/^[0-9]+$/.test(raw.held)) return undefined;
    return { ledger: raw.ledger, openedAt: raw.openedAt, held: BigInt(raw.held), ...(typeof raw.receivedAt === 'number' && { receivedAt: raw.receivedAt }), ...(typeof raw.network === 'string' && (NETWORKS as readonly string[]).includes(raw.network) && { network: raw.network as NetworkId }) };
  } catch {
    return undefined;
  }
}

export const saveSession = (store: Pick<Storage, 'setItem'>, key: string, session: Session): void => {
  store.setItem(key, JSON.stringify({ ...session, held: session.held.toString() }));
};

export const arrivalsOf = (deposits: readonly ScannedDeposit[], customerId: bigint): Arrival[] =>
  deposits.filter((d) => d.hookCustomerId === customerId).map((d) => ({ amount: d.amount, txHash: d.txHash, at: d.ledgerTime * 1000 }));

export interface Headline {
  tone: 'ok' | 'warn';
  icon: 'check' | 'alert' | 'clock';
  title: string;
  sub: string;
}

export const clockTime = (at: number): string => new Date(at).toLocaleTimeString('en-GB', { hour12: false });

export function headline(progress: Progress, requested: bigint, network: NetworkId, receivedAt?: number): Headline | undefined {
  switch (progress.stage) {
    case 'waiting': return undefined;
    case 'received': return { tone: 'ok', icon: 'check', title: 'Payment received', sub: `${formatRounded(progress.received)} USDC arrived on ${networkLabel(network)}. It is being moved to your account.` };
    case 'underpaid': return { tone: 'warn', icon: 'alert', title: `${formatRounded(progress.received)} of ${formatRounded(requested)} USDC received`, sub: `Send ${formatRounded(progress.remaining)} USDC more to the same address.` };
    case 'delayed': return { tone: 'warn', icon: 'clock', title: 'Delayed', sub: receivedAt === undefined ? 'Received, not yet credited.' : `Received at ${clockTime(receivedAt)}, not yet credited.` };
    case 'credited':
    case 'overpaid': return { tone: 'ok', icon: 'check', title: progress.stage === 'overpaid' ? 'Credited, more than requested' : 'Credited', sub: `Your account was credited ${formatUsdc(progress.credited)} USDC.` };
  }
}

export interface StepView {
  state: 'done' | 'active' | 'warn' | 'todo';
  label: string;
  detail?: string;
  at?: number;
}

export function timeline(progress: Progress, network: NetworkId, openedAt: number, receivedAt?: number): StepView[] {
  const stage = progress.stage;
  const arrived = stage === 'credited' || stage === 'overpaid';
  const received = stage !== 'waiting';
  const detail = progress.stage === 'underpaid' ? `${formatRounded(progress.received)} USDC, not yet credited` : progress.stage === 'overpaid' ? `${formatRounded(progress.received)} USDC on ${networkLabel(network)}` : networkLabel(network);
  const processing: StepView[] =
    network === 'stellar' || stage === 'underpaid'
      ? []
      : [{ state: arrived ? 'done' : stage === 'delayed' ? 'warn' : received ? 'active' : 'todo', label: 'Processing', detail: arrived ? 'Transfer completed' : stage === 'delayed' ? 'Transfer in progress' : 'Sending to Stellar, usually under 5 minutes' }];
  return [
    { state: 'done', label: 'Link opened', at: openedAt },
    { state: stage === 'underpaid' ? 'warn' : received ? 'done' : 'todo', label: 'Payment received', ...(received && { detail }), ...(receivedAt !== undefined && received && { at: receivedAt }) },
    ...processing,
    { state: arrived ? 'done' : 'todo', label: 'Credited', ...(progress.stage === 'credited' || progress.stage === 'overpaid' ? { at: progress.at } : {}) },
  ];
}

const asRecord = (value: unknown): { code?: unknown; name?: unknown; cause?: unknown } => (typeof value === 'object' && value !== null ? value : {});

export function walletAdvice(error: unknown, retry: 'Pay' | 'Connect wallet'): string {
  const seen = new Set<unknown>();
  for (let e: unknown = error; typeof e === 'object' && e !== null && !seen.has(e); e = asRecord(e).cause) {
    seen.add(e);
    if (asRecord(e).code === 4001 || asRecord(e).name === 'UserRejectedRequestError') return `The wallet refused the request. Press ${retry} to try again.`;
  }
  const { shortMessage } = error as { shortMessage?: unknown };
  const text = typeof shortMessage === 'string' ? shortMessage : error instanceof Error ? error.message : String(error);
  const first = (text.split('\n')[0] ?? '').trim().replace(/\.+$/, '');
  return `${first || 'The wallet reported an error'}. Press ${retry} to try again.`;
}
