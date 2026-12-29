import { formatUnits, parseUnits, type Address } from 'viem';
import { CHAINS, USDC_ASSET, USDC_DECIMALS, type ChainName } from '../burn/chains.ts';
import { U64_MAX } from '../cctp.ts';
import { BurnRevertedError } from '../burn/send.ts';
import { planBurn, type BurnCall } from '../burn/plan.ts';
import { depositAddress } from '../deposit/address.ts';
import { MIN_SWEEP } from '../deposit/sweep.ts';
import { depositFactoryOn, type Deployments } from '../deploy/record.ts';
import { chainLabel as domainLabel, exactIfRounded, formatRounded } from '../recovery/format.ts';
import { closes, covers, exactInvoice, unrecorded } from '../recovery/rank.ts';
import { BURN_TO_STELLAR } from '../scan/message.ts';
import type { ScannedDeposit } from '../scan/scan.ts';
import type { Invoice } from '../recovery/types.ts';
import { muxedContractAddress } from '../strkey.ts';
import { cachePut } from './cache.ts';
import { LOCAL_HOSTS, MERCHANT_NAME, RETURN_HOSTS, type WebConfig } from './config.ts';
import { grouped } from './shared.ts';
import { DELAYED_AFTER } from './transit.ts';

export interface PaymentInput {
  chain: string;
  amount: string;
  customerId: string;
}

export type PaymentPlan = { ok: true; call: BurnCall } | { ok: false; reasons: string[] };

export interface PayLink {
  customerId?: string;
  amount?: string;
  returnUrl?: string;
  invoice?: string;
}

const returnUrlOf = (raw: string | undefined, pageHost: string): string | undefined => {
  try {
    const url = new URL(raw ?? '');
    const local = LOCAL_HOSTS.has(url.hostname);
    const safe =
      (url.protocol === 'https:' || (local && url.protocol === 'http:')) && url.username === '' && url.password === '';
    return safe && RETURN_HOSTS.includes(url.hostname) && (!local || LOCAL_HOSTS.has(pageHost)) ? url.href : undefined;
  } catch {
    return undefined;
  }
};

export function parsePayLink(search: string, pageHost: string): PayLink {
  const params = new URLSearchParams(search);
  const customerId = params.get('id')?.trim();
  const amount = params.get('amount')?.trim();
  const returnUrl = returnUrlOf(params.get('return')?.trim(), pageHost);
  const invoice = params.get('invoice')?.trim();
  return {
    ...(customerId && { customerId }),
    ...(amount && { amount }),
    ...(returnUrl && { returnUrl }),
    ...(invoice && { invoice }),
  };
}

export function withInvoiceAmount(link: PayLink, config: WebConfig): PayLink {
  const { customerId = '' } = link;
  if (link.amount !== undefined || !WHOLE_ID.test(customerId)) return link;
  const invoice = invoicesOf(config, customerId).find((i) => i.reference === link.invoice);
  return invoice ? { ...link, amount: fromStellarUnits(invoice.amount) } : link;
}

const AMOUNT = /^[0-9]+(\.[0-9]{1,6})?$/;
const WHOLE_ID = /^[0-9]{1,20}$/;
const MAX_USDC = 10_000_000n;
const REFERENCE_SHOWN = 40;

export const invoicesOf = ({ customers }: WebConfig, customerId: string): readonly Invoice[] =>
  customers.find((c) => c.id === BigInt(customerId))?.openInvoices ?? [];

export function billed(config: WebConfig, customerId: string, units: bigint, reference?: string): Invoice[] {
  const owed = invoicesOf(config, customerId).filter((i) => i.amount === units);
  const named = owed.find((i) => i.reference === reference);
  return named ? [named] : owed.filter((i) => !i.recurring);
}

export function linkProblem(
  { customerId, amount, invoice }: PayLink,
  config: WebConfig,
  subject = 'The amount in the link',
): string | undefined {
  if (customerId === undefined) return 'The link has no customer ID.';
  if (!/^[0-9]+$/.test(customerId)) return 'The customer ID in the link is not a whole number.';
  if (!WHOLE_ID.test(customerId) || BigInt(customerId) > U64_MAX) return 'The customer ID in the link is too long.';
  if (!(config.deployments.customerIds ?? []).some((id) => BigInt(id) === BigInt(customerId)))
    return 'No customer has the ID in the link.';
  const named = invoice === undefined ? [] : invoicesOf(config, customerId).filter((i) => i.reference === invoice);
  const asked = invoice ?? '';
  const reference = asked.length > REFERENCE_SHOWN ? `${asked.slice(0, REFERENCE_SHOWN)}…` : asked;
  if (invoice !== undefined && named.length === 0) return `This customer has no invoice ${reference}.`;
  if (amount === undefined) return 'The link has no amount.';
  if (/^[0-9]{1,3}(,[0-9]{3})+(\.[0-9]+)?$/.test(amount)) return 'Write the amount without thousands separators.';
  if (/^[0-9]+,[0-9]{1,2}$/.test(amount)) return 'Use a dot for decimals, for example 2.50.';
  if (/^[0-9]+\.[0-9]{7,}$/.test(amount)) return 'The amount has more than 6 decimal places.';
  if (!AMOUNT.test(amount) || Number(amount) <= 0) return `${subject} is not a positive number of USDC.`;
  if (toStellarUnits(amount) > toStellarUnits(String(MAX_USDC)))
    return `${subject} is above the ${MAX_USDC.toLocaleString('en-US')} USDC limit.`;
  if (toStellarUnits(amount) < config.treasury.minAmount)
    return `${subject} is below the ${formatRounded(config.treasury.minAmount)} USDC minimum.`;
  const [first] = named;
  if (first && !named.some((i) => i.amount === toStellarUnits(amount)))
    return `This link asks ${exactText(toStellarUnits(amount))} USDC, but invoice ${reference} is ${exactText(first.amount)} USDC. Ask ${MERCHANT_NAME} for a new link.`;
  const plans = (Object.keys(CHAINS) as ChainName[]).map((chain) => planPayment({ chain, amount, customerId }, config));
  return plans.some((plan) => plan.ok) ? undefined : 'No network can take this payment.';
}

export interface AmountView {
  text: string;
  valid: boolean;
}

const twoDecimals = (text: string): string => {
  const [whole = '0', fraction = ''] = text.split('.');
  return `${grouped(String(BigInt(whole)))}.${fraction.replace(/0+$/, '').padEnd(2, '0')}`;
};

export function amountView(raw: string): AmountView {
  const text = raw.trim();
  if (/^-[0-9]*\.?[0-9]+$/.test(text) || (AMOUNT.test(text) && Number(text) === 0))
    return { text: 'Amount must be above zero', valid: false };
  if (!AMOUNT.test(text)) return { text: 'Enter an amount', valid: false };
  return { text: twoDecimals(text), valid: true };
}

export const exactText = (units: bigint): string => twoDecimals(fromStellarUnits(units));

export const customerLabel = (raw: string): string => {
  const id = raw.trim();
  return `Customer ${WHOLE_ID.test(id) ? BigInt(id).toString() : id || 'unknown'}`;
};

const NETWORK_CHOICES = new Intl.ListFormat('en-GB', { type: 'disjunction' }).format(
  Object.values(CHAINS).map((chain) => chain.label),
);

export function planPayment({ chain, amount, customerId }: PaymentInput, { deployments }: WebConfig): PaymentPlan {
  const refused = (...reasons: string[]): PaymentPlan => ({ ok: false, reasons });
  if (!(chain in CHAINS)) return refused(`Pick ${NETWORK_CHOICES}.`);
  if (!WHOLE_ID.test(customerId) || BigInt(customerId) > U64_MAX)
    return refused('The customer ID must be a whole number that fits in 64 bits.');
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

export const LEDGER_LAG_SECONDS = 30;

export const NETWORKS: readonly NetworkId[] = [...(Object.keys(CHAINS) as ChainName[]), 'stellar'];

export const networkLabel = (network: NetworkId): string => (network === 'stellar' ? 'Stellar' : chainLabel(network));

export const toStellarUnits = (amount: string): bigint => parseUnits(amount, USDC_DECIMALS) * BURN_TO_STELLAR;

export const fromStellarUnits = (units: bigint): string => formatUnits(units / BURN_TO_STELLAR, USDC_DECIMALS);

export const STELLAR_ISSUER = USDC_ASSET.split(':')[1] ?? '';

export type ScanTarget =
  | { kind: 'evm'; chain: ChainName; address: Address; amount: string; uri: string; usdc: Address; chainId: number }
  | { kind: 'stellar'; address: string; amount: string }
  | { kind: 'unavailable'; reason: string };

export function depositAddressOf(deployments: Deployments, chain: ChainName, customerId: bigint): Address | undefined {
  const factory = depositFactoryOn(deployments, chain);
  return factory && depositAddress(factory, customerId);
}

export function scanTarget(
  network: NetworkId,
  customerId: string,
  units: bigint,
  { deployments }: WebConfig,
): ScanTarget {
  const amount = fromStellarUnits(units);
  const id = BigInt(customerId);
  if (network === 'stellar') {
    const address = muxedContractAddress(deployments.treasury.id, id);
    return { kind: 'stellar', address, amount };
  }
  const address = depositAddressOf(deployments, network, id);
  if (units < MIN_SWEEP * BURN_TO_STELLAR)
    return {
      kind: 'unavailable',
      reason: `An amount under ${formatUnits(MIN_SWEEP, USDC_DECIMALS)} USDC can only be paid with Connect wallet.`,
    };
  if (!address)
    return { kind: 'unavailable', reason: `${chainLabel(network)} has no deposit address yet. Use Connect wallet.` };
  const { usdc, viemChain } = CHAINS[network];
  return {
    kind: 'evm',
    chain: network,
    address,
    amount,
    usdc,
    chainId: viemChain.id,
    uri: `ethereum:${usdc}@${String(viemChain.id)}/transfer?address=${address}&uint256=${String(units / BURN_TO_STELLAR)}`,
  };
}

export interface Arrival {
  amount: bigint;
  fee?: bigint;
  sourceChain?: ScannedDeposit['sourceChain'];
  txHash: string;
  at: number;
}

export interface Observed {
  held: bigint;
  burn?: bigint;
  arrivals: readonly Arrival[];
  earlier?: bigint;
  receivedAt?: number;
  now: number;
}

export type Progress =
  | { stage: 'waiting'; earlier?: bigint; elsewhere?: Invoice }
  | { stage: 'sent'; sent: bigint }
  | { stage: 'received' | 'delayed'; received: bigint }
  | { stage: 'underpaid'; received: bigint; remaining: bigint; sent?: true; elsewhere?: Invoice }
  | {
      stage: 'credited' | 'overpaid';
      received: bigint;
      credited: bigint;
      at: number;
      txHash: string;
      fee?: bigint;
      loose?: number;
      burnKnown?: true;
    };

const total = (amounts: readonly bigint[]): bigint => amounts.reduce((sum, amount) => sum + amount, 0n);

const sendable = (units: bigint): bigint => ((units + BURN_TO_STELLAR - 1n) / BURN_TO_STELLAR) * BURN_TO_STELLAR;

export function follow(requested: bigint, minimum: bigint, seen: Observed): Progress {
  const credited = seen.arrivals.filter((a) => a.amount >= minimum);
  const received = [seen.held, seen.burn ?? 0n, total(seen.arrivals.map((a) => a.amount))].reduce((a, b) =>
    b > a ? b : a,
  );
  const last = credited.at(-1);
  if (last) {
    const paid = total(credited.map((a) => a.amount));
    const fee = total(credited.map((a) => a.fee ?? 0n));
    const margin = credited.some(unrecorded);
    if (!covers({ amount: paid, fee }, requested, margin))
      return {
        stage: 'underpaid',
        received: paid,
        remaining: sendable(requested - paid - fee),
        ...(covers({ amount: paid + (seen.burn ?? 0n), fee }, requested, margin) && { sent: true as const }),
      };
    return {
      stage: received - requested >= BURN_TO_STELLAR ? 'overpaid' : 'credited',
      received,
      credited: paid,
      at: last.at,
      txHash: last.txHash,
      ...(paid < requested && fee > 0n && { fee }),
      ...(!credited.some((a) => closes(a, requested)) && { loose: credited.length }),
      ...(seen.burn !== undefined && seen.burn >= paid && { burnKnown: true as const }),
    };
  }
  if (seen.burn !== undefined && seen.burn > 0n && seen.held === 0n && seen.arrivals.length === 0)
    return { stage: 'sent', sent: seen.burn };
  if (received === 0n) return seen.earlier ? { stage: 'waiting', earlier: seen.earlier } : { stage: 'waiting' };
  if (received < requested) {
    const together = seen.held + (seen.burn ?? 0n);
    return {
      stage: 'underpaid',
      received,
      remaining: sendable(requested - received),
      ...(seen.held > 0n && together >= requested && { sent: true as const }),
    };
  }
  return {
    stage: seen.receivedAt !== undefined && seen.now - seen.receivedAt > DELAYED_AFTER * 1000 ? 'delayed' : 'received',
    received,
  };
}

export interface Session {
  ledger?: number | undefined;
  openedAt: number;
  receivedAt?: number;
  network?: NetworkId;
  held: bigint;
  base: bigint;
  baseNetwork?: NetworkId;
  bases?: Partial<Record<NetworkId, bigint>>;
  sent?: Sent | undefined;
  prompted?: Prompted | undefined;
  after?: number;
}

export interface Prompted {
  network: NetworkId;
  units: bigint;
  at: number;
}

export interface Sent {
  tx: string;
  network: NetworkId;
  units: bigint;
  at: number;
  from?: string;
  nonce?: number;
  expires?: number;
  confirmed?: true;
  suspectAt?: number;
  unfoundAt?: number;
}

type SourceState = 'success' | 'failed' | 'dropped' | 'missing' | 'pending' | 'error';

export interface SourceReport {
  state: SourceState;
  from?: string;
  nonce?: number;
}

const DROP_CONFIRM_MS = 60_000;
const WATCH_MS = 10 * 60_000;

export function judgeSent(sent: Sent, report: SourceReport, now: number): { sent: Sent; lost: boolean } {
  if (sent.confirmed) return { sent, lost: false };
  const { suspectAt, unfoundAt, ...rest } = sent;
  const learned: Sent = {
    ...rest,
    ...(report.from !== undefined && { from: report.from }),
    ...(report.nonce !== undefined && { nonce: report.nonce }),
  };
  if (report.state === 'success') return { sent: { ...learned, confirmed: true }, lost: false };
  if (report.state === 'failed' || report.state === 'dropped') return { sent: learned, lost: true };
  const first = report.state === 'missing' ? (suspectAt ?? now) : report.state === 'error' ? suspectAt : undefined;
  const unfound =
    unfoundAt ??
    (report.state === 'missing' && first !== undefined && now - first >= DROP_CONFIRM_MS ? now : undefined);
  const next: Sent = {
    ...learned,
    ...(first !== undefined && { suspectAt: first }),
    ...(unfound !== undefined && { unfoundAt: unfound }),
  };
  return { sent: next, lost: unfound !== undefined && now - unfound >= WATCH_MS };
}

const isNetwork = (value: unknown): value is NetworkId =>
  typeof value === 'string' && (NETWORKS as readonly string[]).includes(value);

export const SESSION_TTL_MS = 60 * 60_000;

const SESSION_PREFIX = 'inflowtrace-pay:';

export const sessionKey = (treasury: string, customerId: string, amount: string, invoice?: string): string =>
  `${SESSION_PREFIX}${treasury}:${customerId}:${amount}${invoice ? `:${invoice}` : ''}`;

export function loadSession(store: Pick<Storage, 'getItem'>, key: string, now: number): Session | undefined {
  try {
    const raw = JSON.parse(store.getItem(key) ?? 'null') as {
      ledger?: unknown;
      openedAt?: unknown;
      receivedAt?: unknown;
      network?: unknown;
      held?: unknown;
      base?: unknown;
      baseNetwork?: unknown;
      bases?: unknown;
      after?: unknown;
      prompted?: { network?: unknown; units?: unknown; at?: unknown };
      sent?: {
        tx?: unknown;
        network?: unknown;
        units?: unknown;
        at?: unknown;
        from?: unknown;
        nonce?: unknown;
        expires?: unknown;
        confirmed?: unknown;
        suspectAt?: unknown;
        unfoundAt?: unknown;
      };
    } | null;
    const digits = /^[0-9]+$/;
    if (!raw || typeof raw.openedAt !== 'number' || raw.openedAt > now) return undefined;
    const sent =
      raw.sent &&
      typeof raw.sent.tx === 'string' &&
      isNetwork(raw.sent.network) &&
      typeof raw.sent.units === 'string' &&
      digits.test(raw.sent.units)
        ? {
            tx: raw.sent.tx,
            network: raw.sent.network,
            units: BigInt(raw.sent.units),
            at: typeof raw.sent.at === 'number' ? raw.sent.at : now,
            ...(typeof raw.sent.from === 'string' && { from: raw.sent.from }),
            ...(typeof raw.sent.nonce === 'number' && { nonce: raw.sent.nonce }),
            ...(typeof raw.sent.expires === 'number' && { expires: raw.sent.expires }),
            ...(raw.sent.confirmed === true && { confirmed: true as const }),
            ...(typeof raw.sent.suspectAt === 'number' && { suspectAt: raw.sent.suspectAt }),
            ...(typeof raw.sent.unfoundAt === 'number' && { unfoundAt: raw.sent.unfoundAt }),
          }
        : undefined;
    if (sent && sent.at > now) return undefined;
    const prompted =
      raw.prompted &&
      isNetwork(raw.prompted.network) &&
      typeof raw.prompted.units === 'string' &&
      digits.test(raw.prompted.units) &&
      typeof raw.prompted.at === 'number' &&
      raw.prompted.at <= now
        ? { network: raw.prompted.network, units: BigInt(raw.prompted.units), at: raw.prompted.at }
        : undefined;
    const since = sent?.at ?? prompted?.at ?? raw.openedAt;
    if (now - since > SESSION_TTL_MS || (typeof raw.ledger !== 'number' && !sent && !prompted)) return undefined;
    if (
      typeof raw.held !== 'string' ||
      !digits.test(raw.held) ||
      typeof raw.base !== 'string' ||
      !digits.test(raw.base)
    )
      return undefined;
    return {
      ...(typeof raw.ledger === 'number' && { ledger: raw.ledger }),
      openedAt: raw.openedAt,
      held: BigInt(raw.held),
      base: BigInt(raw.base),
      ...(typeof raw.receivedAt === 'number' && { receivedAt: raw.receivedAt }),
      ...(isNetwork(raw.network) && { network: raw.network }),
      ...(isNetwork(raw.baseNetwork) && { baseNetwork: raw.baseNetwork }),
      ...(typeof raw.bases === 'object' &&
        raw.bases !== null && {
          bases: Object.fromEntries(
            Object.entries(raw.bases as Record<string, unknown>).flatMap(([network, units]): [NetworkId, bigint][] =>
              isNetwork(network) && typeof units === 'string' && digits.test(units) ? [[network, BigInt(units)]] : [],
            ),
          ),
        }),
      ...(sent && { sent }),
      ...(prompted && { prompted }),
      ...(typeof raw.after === 'number' && { after: raw.after }),
    };
  } catch {
    return undefined;
  }
}

export const saveSession = (store: Pick<Storage, 'setItem'>, key: string, session: Session): void => {
  cachePut(
    store,
    key,
    JSON.stringify({
      ...session,
      held: session.held.toString(),
      base: session.base.toString(),
      ...(session.bases && {
        bases: Object.fromEntries(Object.entries(session.bases).map(([network, units]) => [network, units.toString()])),
      }),
      ...(session.sent && { sent: { ...session.sent, units: session.sent.units.toString() } }),
      ...(session.prompted && { prompted: { ...session.prompted, units: session.prompted.units.toString() } }),
    }),
  );
};

export const arrivalsOf = (deposits: readonly ScannedDeposit[], customerId: bigint): Arrival[] =>
  deposits
    .filter((d) => d.hookCustomerId === customerId)
    .map((d) => ({
      amount: d.amount,
      ...(d.fee !== undefined && { fee: d.fee }),
      sourceChain: d.sourceChain,
      txHash: d.txHash,
      at: d.ledgerTime * 1000,
    }));

export function attribute(arrivals: readonly Arrival[], pending: bigint): { mine: Arrival[]; earlier: bigint } {
  const mine: Arrival[] = [];
  let left = pending;
  let earlier = 0n;
  for (const a of arrivals) {
    if (a.amount <= left) {
      left -= a.amount;
      earlier += a.amount;
    } else mine.push(a);
  }
  return { mine, earlier };
}

export const restToPay = (remaining: bigint, minimum: bigint, network: NetworkId): bigint => {
  const least = network === 'stellar' || minimum > MIN_SWEEP * BURN_TO_STELLAR ? minimum : MIN_SWEEP * BURN_TO_STELLAR;
  return sendable(remaining > least ? remaining : least);
};

export function ofThisLink(
  arrivals: readonly Arrival[],
  requested: bigint,
  minimum: bigint,
  network: NetworkId,
  open: readonly Invoice[],
  { pending = 0n, burn }: { pending?: bigint; burn?: bigint } = {},
): { mine: Arrival[]; elsewhere: Invoice | undefined; held: (units: bigint) => bigint } {
  const other = (paid: Pick<Arrival, 'amount' | 'fee'>, also: readonly bigint[]): Invoice | undefined => {
    const asked = [requested, ...also].some((u) => paid.amount === u || paid.amount + (paid.fee ?? 0n) === u);
    return asked ? undefined : exactInvoice(open, paid);
  };
  const rest = (have: bigint): bigint[] =>
    have > 0n && have < requested ? [restToPay(requested - have, minimum, network)] : [];
  const own = burn === undefined ? [] : [burn];
  const sure = arrivals.filter((a) => !other(a, own));
  const also = [
    ...own,
    ...rest(total(sure.map((a) => a.amount + (a.fee ?? 0n)))),
    ...rest(other({ amount: pending }, own) ? 0n : pending),
  ];
  return {
    mine: arrivals.filter((a) => !other(a, also)),
    elsewhere: arrivals.map((a) => other(a, also)).findLast(Boolean),
    held: (units) => (units > 0n && !other({ amount: units }, also) ? units : 0n),
  };
}

export interface Headline {
  tone: 'ok' | 'warn' | 'info';
  icon: 'check' | 'alert' | 'clock';
  title: string;
  sub: string;
}

export const clockTime = (at: number): string => new Date(at).toLocaleTimeString('en-GB', { hour12: false });

export const shortTime = (at: number): string =>
  new Date(at).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', hour12: false });

export const expectedMs = (network: NetworkId, viaWallet: boolean): number =>
  (network === 'stellar' ? 1 : viaWallet ? 20 : 5) * 60_000;

export const feeOf = (requested: bigint, bps: number): bigint => {
  const ppm = BigInt(Math.round(bps * 100));
  return (requested * ppm + 999_999n) / 1_000_000n;
};

export const partText = (units: bigint): string =>
  exactIfRounded(units, formatRounded(units)) === undefined ? formatRounded(units) : exactText(units);

export function headline(
  progress: Progress,
  requested: bigint,
  network: NetworkId,
  invoiced = false,
): Headline | undefined {
  switch (progress.stage) {
    case 'waiting':
      return undefined;
    case 'sent':
      return {
        tone: 'info',
        icon: 'clock',
        title: 'Payment sent',
        sub:
          network === 'stellar'
            ? `${formatRounded(progress.sent)} USDC is on its way.`
            : `${formatRounded(progress.sent)} USDC was sent from ${networkLabel(network)} and is arriving on Stellar.`,
      };
    case 'received':
      return {
        tone: 'ok',
        icon: 'check',
        title: 'Payment received',
        sub: `${formatRounded(progress.received)} USDC arrived on ${networkLabel(network)}. It is being moved to your account.`,
      };
    case 'underpaid':
      return progress.sent
        ? {
            tone: 'info',
            icon: 'clock',
            title: 'Payment sent',
            sub: `${partText(progress.received)} of ${partText(requested)} USDC has arrived so far. The rest is on its way.`,
          }
        : {
            tone: 'warn',
            icon: 'alert',
            title: `${partText(progress.received)} of ${partText(requested)} USDC arrived`,
            sub: `Pay ${partText(progress.remaining)} USDC more.`,
          };
    case 'delayed':
      return { tone: 'warn', icon: 'clock', title: 'Delayed', sub: 'Received, not yet credited.' };
    case 'credited':
    case 'overpaid':
      if (invoiced && progress.loose !== undefined) {
        const several = progress.loose > 1;
        return {
          tone: 'ok',
          icon: 'check',
          title: 'Payment received',
          sub:
            `${exactText(progress.credited)} USDC received${several ? ` in ${String(progress.loose)} payments` : ''}. ` +
            `${MERCHANT_NAME} will match ${several ? 'them' : 'it'} to this invoice.`,
        };
      }
      return {
        tone: 'ok',
        icon: 'check',
        title: 'Payment complete',
        sub: `${MERCHANT_NAME} credited ${exactText(progress.credited)} USDC to your account.`,
      };
  }
}

export const sourceMatches = (progress: Progress, sentAt: number | undefined): boolean =>
  (progress.stage !== 'credited' && progress.stage !== 'overpaid') || (sentAt !== undefined && progress.at >= sentAt);

export interface StepView {
  state: 'done' | 'active' | 'warn' | 'todo';
  label: string;
  detail?: string;
  at?: number;
}

export const WALLET_WAIT = 'about 15 to 20 minutes';

export const SCAN_WAIT = 'usually under 5 minutes';

export function timeline(progress: Progress, network: NetworkId, openedAt: number, unfound?: boolean): StepView[] {
  const stage = progress.stage;
  const arrived = stage === 'credited' || stage === 'overpaid';
  const sent = stage === 'sent';
  const received = stage !== 'waiting' && !sent;
  const detail =
    progress.stage === 'underpaid'
      ? `${partText(progress.received)} USDC, not yet credited`
      : progress.stage === 'overpaid'
        ? `${formatRounded(progress.received)} USDC on ${networkLabel(network)}`
        : networkLabel(network);
  const processing: StepView[] =
    network === 'stellar' || stage === 'underpaid'
      ? []
      : [
          {
            state: arrived ? 'done' : stage === 'delayed' ? 'warn' : received ? 'active' : 'todo',
            label: 'Processing',
            detail: arrived
              ? 'Transfer completed'
              : stage === 'delayed'
                ? 'Transfer in progress'
                : 'Sending to Stellar',
          },
        ];
  return [
    {
      state: 'done',
      label: 'Link opened',
      ...(!((progress.stage === 'credited' || progress.stage === 'overpaid') && openedAt > progress.at) && {
        at: openedAt,
      }),
    },
    {
      state: stage === 'underpaid' || (sent && unfound) ? 'warn' : received ? 'done' : sent ? 'active' : 'todo',
      label: sent ? 'Payment sent' : 'Payment received',
      ...(received && { detail }),
      ...(sent && { detail: `Sent from ${networkLabel(network)}, not arrived yet` }),
      ...((progress.stage === 'credited' || progress.stage === 'overpaid') &&
        network === 'stellar' && { at: progress.at }),
    },
    ...processing,
    {
      state: arrived ? 'done' : 'todo',
      label: 'Credited',
      ...(progress.stage === 'credited' || progress.stage === 'overpaid' ? { at: progress.at } : {}),
    },
  ];
}

const asRecord = (value: unknown): { code?: unknown; name?: unknown; cause?: unknown } =>
  typeof value === 'object' && value !== null ? value : {};

export const burnFailureShown = (error: unknown, sent: boolean): boolean => !sent || error instanceof BurnRevertedError;

const NO_TRUSTLINE = 'Your wallet cannot hold USDC yet. Add USDC in your wallet, then press Pay.';

const TOO_LITTLE_USDC = 'Your wallet has too little USDC. Add some, then press Pay.';

const RETRY = 'The payment did not go through. Press Pay to try again.';

export function refusalAdvice(code: string | undefined): string {
  switch (code) {
    case 'txInsufficientBalance':
    case 'txNoAccount':
    case 'opNoAccount':
      return "Your wallet needs a little XLM, Stellar's own coin, for the network fee. Add some, then press Pay.";
    default:
      return RETRY;
  }
}

export function walletRefused(error: unknown): boolean {
  const seen = new Set<unknown>();
  for (let e: unknown = error; typeof e === 'object' && e !== null && !seen.has(e); e = asRecord(e).cause) {
    seen.add(e);
    if (asRecord(e).code === 4001 || asRecord(e).name === 'UserRejectedRequestError') return true;
  }
  return false;
}

export function walletAdvice(error: unknown, retry: 'Pay' | 'Connect wallet' | 'Connect Varial'): string {
  if (walletRefused(error)) return `The wallet refused the request. Press ${retry} to try again.`;
  const { shortMessage } = error as { shortMessage?: unknown };
  const text = typeof shortMessage === 'string' ? shortMessage : error instanceof Error ? error.message : String(error);
  if (text.includes('Error(Contract, #13)')) return NO_TRUSTLINE;
  if (text.includes('Error(Contract, #10)')) return TOO_LITTLE_USDC;
  const first = (text.split('\n')[0] ?? '').trim().replace(/\.+$/, '');
  return `${first || 'The wallet reported an error'}. Press ${retry} to try again.`;
}
