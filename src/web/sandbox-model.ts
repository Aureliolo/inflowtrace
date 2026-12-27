import type { DeskItem } from '../desk/items.ts';
import { escapeHtml, when, type StrayItem } from '../desk/html.ts';
import { chainLabel, exactIfRounded, formatRounded } from '../recovery/format.ts';
import type { Customer, Deposit, Treasury } from '../recovery/types.ts';
import type { RpcFetch } from '../scan/rpc.ts';
import type { Lookups } from '../scan/scan.ts';
import { type Outcome, type StrayAction } from './actions.ts';
import { approvalsOf, approvedBefore, limitOf, ruleOf, withVoteTx } from './approvals.ts';
import { refundBadge, refundState } from './badges.ts';
import type { WebConfig } from './config.ts';
import { icon } from './icons.ts';
import { isStellarHash, isTxHash, shortId } from './shared.ts';
import { DELAYED_AFTER } from './transit.ts';
import { testLeft, usdcText } from './test-payment.ts';
import { displayAddress, sameAddress } from '../recovery/address.ts';
import { loadDesk, type DeskView, type Signed } from './desk-model.ts';
import { CHAINS, STELLAR_EXPLORER, chainOfDomain, toCctpAmount } from '../burn/chains.ts';
import { REFUND_WINDOW_LEDGERS } from '../worker/routes.ts';
import {
  amountText,
  burnTxOf,
  customerLabel,
  customerName,
  PQ_LABEL,
  reasonOf,
  resolution,
  RESOLUTION,
  statusOf,
  pastDeposits,
} from './stray-rows.ts';
import {
  decisionView,
  elapsedText,
  evidenceTicks,
  stepHtml,
  type DecisionView,
  type Progress,
} from './decision-card.ts';
import type { Example } from './home.ts';
import { pqApproverMatches, pqKeyId } from '../refund/pq.ts';
import sandboxPqKey from '../../data/sandbox-pq-approver.json' with { type: 'json' };

import sandboxApprover from '../../data/sandbox-approver.json' with { type: 'json' };
import sandboxSender from '../../data/sandbox-sender.json' with { type: 'json' };

export const MAX_OPEN_STRAYS = 5;
export const TEST_AMOUNT_UNITS = 1_000_000n;
export const TEST_INVOICE_UNITS = 1_350_000n;
export const TEST_LARGE_UNITS = 2_000_000n;
export const EXAMPLE_ID = 443n;

export const SANDBOX_FULL =
  'Test mode already holds five open unmatched deposits, so it cannot take a payment to an unknown customer. ' +
  'Settle one of them first, or clear the customer ID to pay a real one.';

export const EMPTY_SANDBOX = 'No open Test mode deposit';

const EMPTY_SANDBOX_HINT =
  'Nothing is waiting. A new test deposit for ID 443 is sent within about 15 minutes, later while others are approving, unless today’s share is used up. To make one now, press "Send test payment".';

export const emptyHtml = (): string =>
  `<div class="empty">${icon('check')}<b>${EMPTY_SANDBOX}</b><span>${EMPTY_SANDBOX_HINT} ${testLeft()}</span><button class="btn" type="button" data-try-send>Send test payment</button></div>`;

export const SANDBOX_DISABLED =
  'Test mode cannot settle anything right now. The other pages still work. Please try again later.';

const DISABLED_KEY = /Account not found|insufficient|bad_auth|underfunded/i;

const REJECTED_CODES = new Set([
  'txBadAuth',
  'txBadAuthExtra',
  'txInsufficientBalance',
  'txNoAccount',
  'opBadAuth',
  'opNoAccount',
]);

export function sandboxOutcome(outcome: Outcome): Outcome {
  if (outcome.ok) return outcome;
  const disabled =
    outcome.kind === 'disabled' ||
    (outcome.code !== undefined && REJECTED_CODES.has(outcome.code)) ||
    (outcome.signed === undefined && DISABLED_KEY.test(outcome.message));
  return disabled ? { ok: false, kind: 'disabled', message: SANDBOX_DISABLED } : outcome;
}

export function sandboxConfig({ deployments, customers, treasury }: WebConfig): WebConfig | undefined {
  const { sandbox } = deployments;
  if (!sandbox) return undefined;
  const issued = sandbox.customerIds ?? [];
  return { deployments: sandbox, treasury, customers: customers.filter((c) => issued.includes(String(c.id))) };
}

export const isOpenCard = (card: StrayItem): boolean => card.deposit.chain?.settled === undefined;

export const isOpenStray = (item: DeskItem): item is StrayItem => item.status === 'stray' && isOpenCard(item);

export async function openSandboxStrays(
  fetchFn: RpcFetch,
  config: WebConfig,
  signed?: Signed,
  rpcUrl?: string,
  recentLedgers?: number,
  lookups?: Lookups,
): Promise<{ view: DeskView; strays: StrayItem[]; config: WebConfig } | undefined> {
  const sandbox = sandboxConfig(config);
  if (!sandbox) return undefined;
  const view = await loadDesk(fetchFn, sandbox, { rpcUrl, signed, recentLedgers, lookups });
  return { view, strays: view.items.filter(isOpenStray), config: sandbox };
}

export type Pins = Map<string, 'settled' | 'failed' | 'sent'>;

export const RESOLVED_SHOWN = 3;
export const RESOLVED_MORE = 10;

const resolvedAt = (card: StrayItem): number => card.deposit.chain?.settled?.at ?? card.deposit.ledgerTime;

const newest = (x: StrayItem, y: StrayItem): number => y.deposit.ledgerTime - x.deposit.ledgerTime;

const newestResolved = (x: StrayItem, y: StrayItem): number => resolvedAt(y) - resolvedAt(x);

export function sandboxCards(
  previous: readonly StrayItem[],
  items: readonly DeskItem[],
  pinned: ReadonlyMap<string, unknown>,
  signed: ReadonlyMap<string, unknown> = new Map(),
): StrayItem[] {
  const read = new Map(items.filter((i): i is StrayItem => i.status === 'stray').map((i) => [i.deposit.txHash, i]));
  const kept = previous.flatMap((old) => {
    const fresh = read.get(old.deposit.txHash);
    return fresh ?? (pinned.has(old.deposit.txHash) ? [old] : []);
  });
  const known = new Set(kept.map((i) => i.deposit.txHash));
  const added = [...read.values()].filter((i) => !known.has(i.deposit.txHash)).sort(newest);
  const all = [...added.filter(isOpenCard), ...kept, ...added.filter((i) => !isOpenCard(i))];
  const visit = (card: StrayItem): boolean => pinned.has(card.deposit.txHash) || signed.has(card.deposit.txHash);
  return [
    ...all.filter((card) => isOpenCard(card) || visit(card)),
    ...all.filter((card) => !isOpenCard(card) && !visit(card)).sort(newestResolved),
  ];
}

export function pinAfterSettle(cards: readonly StrayItem[], pinned: Pins, tx: string, outcome: Outcome): StrayItem[] {
  if (outcome.ok) pinned.set(tx, 'settled');
  else if (outcome.unanswered) pinned.set(tx, 'sent');
  else if (outcome.signed !== undefined) pinned.set(tx, 'failed');
  return [...cards];
}

function unpinFailed(cards: readonly StrayItem[], pinned: Pins): void {
  for (const card of cards)
    if (isOpenStray(card) && pinned.get(card.deposit.txHash) === 'failed') pinned.delete(card.deposit.txHash);
}

export function readCards(
  previous: readonly StrayItem[],
  items: readonly DeskItem[],
  pinned: Pins,
  signed: ReadonlyMap<string, unknown> = new Map(),
): StrayItem[] {
  const cards = sandboxCards(previous, items, pinned, signed);
  unpinFailed(cards, pinned);
  return cards;
}

const CENT = 100_000n;

const cents = (units: bigint): bigint => (units + CENT / 2n) / CENT;

const centsText = (count: bigint): string => formatRounded(count * CENT);

function split(balance: bigint, items: readonly DeskItem[]): { open: bigint; held: bigint } {
  const total = cents(balance);
  const open = items.filter(isOpenStray).reduce((sum, i) => sum + i.deposit.amount, 0n);
  const openCents = cents(open) < total ? cents(open) : total;
  return { open: openCents, held: total - openCents };
}

export function balanceBreakdown(balance: bigint, items: readonly DeskItem[]): string {
  const { open, held } = split(balance, items);
  return `${centsText(open)} open unmatched, ${centsText(held)} held for customers`;
}

export const balanceHtml = (units: bigint, breakdown = ''): string =>
  `<div class="kpi-h">Test mode balance</div><div class="kpi-v">${formatRounded(units)}<small>USDC</small></div>` +
  `<div class="kpi-c">Test treasury, separate from the main treasury</div>` +
  (breakdown === '' ? '' : `<div class="kpi-c">${escapeHtml(breakdown)}</div>`);

interface Credit {
  customerId: bigint;
  amount: bigint;
  ledgerTime: number;
}

function creditsOf(items: readonly DeskItem[]): Credit[] {
  const credits = items.flatMap((item): Credit[] => {
    const { deposit } = item;
    if (item.status === 'paid')
      return [{ customerId: item.customerId, amount: deposit.amount, ledgerTime: deposit.ledgerTime }];
    const settled = deposit.chain?.settled;
    return item.status === 'stray' && settled?.kind === 'credit' && settled.customerId !== undefined
      ? [
          {
            customerId: BigInt(settled.customerId),
            amount: deposit.amount,
            ledgerTime: deposit.ledgerTime,
          },
        ]
      : [];
  });
  return credits.sort((x, y) => y.ledgerTime - x.ledgerTime);
}

export function creditedHtml(
  items: readonly DeskItem[],
  balance?: bigint,
  customers: readonly Customer[] = [],
): string {
  const credits = creditsOf(items);
  const listed = cents(credits.reduce((sum, c) => sum + c.amount, 0n));
  const rest = balance === undefined ? 0n : split(balance, items).held - listed;
  if (credits.length === 0 && rest <= 0n) return '';
  const rows = credits.map(
    ({ customerId, amount, ledgerTime }) =>
      `<dt>${escapeHtml(customerName(customerId, customers))}</dt><dd>${formatRounded(amount)} USDC, received ${when({ ledgerTime })} UTC</dd>`,
  );
  if (rest > 0n)
    rows.push(`<dt>Earlier credits</dt><dd>${centsText(rest)} USDC, from before the seven days this page reads</dd>`);
  return `<details class="dt sec frame-sec" id="credited"><summary>${icon('chev')}Credited to customers</summary><dl class="kv cr">${rows.join('')}</dl></details>`;
}

const createdBy = (strays: readonly StrayItem[]): StrayItem[] =>
  strays.filter((item) => item.deposit.sender.toLowerCase() === sandboxSender.address.toLowerCase());

export const isExample = (item: StrayItem, limit?: string): boolean =>
  item.deposit.hookCustomerId === EXAMPLE_ID &&
  toCctpAmount(item.deposit.amount) >= TEST_INVOICE_UNITS &&
  (limit === undefined ? toCctpAmount(item.deposit.amount) < TEST_LARGE_UNITS : item.deposit.amount <= BigInt(limit)) &&
  createdBy([item]).length > 0;

const RENEW_AFTER_S = 4 * 3600;

export function countCreated(strays: readonly StrayItem[], nowS: number): number {
  const made = createdBy(strays);
  const newest = Math.max(0, ...made.map((item) => item.deposit.ledgerTime));
  return made.filter((item) => item.deposit.ledgerTime === newest || nowS - item.deposit.ledgerTime <= RENEW_AFTER_S)
    .length;
}

export interface PendingPayment {
  txHash: string;
  customerId: string;
  outcome: 'paid' | 'stray';
  amount: string;
  sentAt: number;
}

const CLOCK_SLACK_S = 120;
const LONGER_S = 5 * 60;
const PENDING_KEY = 'inflowtrace.test-payments';
const PENDING_CHAIN = 'ethereum-sepolia';
export const GIVE_UP_S = 30 * 60;
const POLL_MS = 60_000;

export const isLate = (p: { sentAt: number }, now: number): boolean => now - p.sentAt >= GIVE_UP_S;

interface Match {
  payment: PendingPayment;
  deposit?: Deposit;
}

function storedPayment(entry: unknown, now: number, issued: readonly string[]): PendingPayment | undefined {
  const { hash, chain, id, amount, sentAt } = (entry ?? {}) as Partial<Record<string, unknown>>;
  if (typeof hash !== 'string' || !/^0x[0-9a-f]{64}$/i.test(hash) || chain !== PENDING_CHAIN) return undefined;
  if (typeof id !== 'string' || !/^\d{1,20}$/.test(id)) return undefined;
  if (typeof amount !== 'string' || !/^\d{1,12}(\.\d{1,6})?$/.test(amount)) return undefined;
  if (typeof sentAt !== 'number' || !Number.isFinite(sentAt) || isLate({ sentAt }, now)) return undefined;
  return { txHash: hash, customerId: id, outcome: issued.includes(id) ? 'paid' : 'stray', amount, sentAt };
}

export function loadPending(
  storage: Pick<Storage, 'getItem'>,
  now: number,
  issued: readonly string[] = [],
): PendingPayment[] {
  try {
    const stored: unknown = JSON.parse(storage.getItem(PENDING_KEY) ?? '[]');
    return Array.isArray(stored) ? stored.flatMap((entry) => storedPayment(entry, now, issued) ?? []) : [];
  } catch {
    return [];
  }
}

const MINE_KEY = 'inflowtrace.test-marks';

export function loadMine(storage: Pick<Storage, 'getItem'>): Set<string> {
  try {
    const stored: unknown = JSON.parse(storage.getItem(MINE_KEY) ?? '[]');
    return new Set(Array.isArray(stored) ? stored.filter((tx) => typeof tx === 'string') : []);
  } catch {
    return new Set();
  }
}

export function saveMine(storage: Pick<Storage, 'setItem'>, mine: ReadonlySet<string>): void {
  try {
    storage.setItem(MINE_KEY, JSON.stringify([...mine]));
  } catch {
    return;
  }
}

const FACTS_KEY = 'inflowtrace.test-facts';
const FACTS_KEPT = 10;

export interface TabFacts {
  readonly paidTxs: Map<string, string>;
  readonly voteTxs: Map<string, string>;
  readonly approved: Map<string, Approval>;
}

export function loadFacts(storage: Pick<Storage, 'getItem'>): TabFacts {
  const facts: TabFacts = { paidTxs: new Map(), voteTxs: new Map(), approved: new Map() };
  try {
    const stored: unknown = JSON.parse(storage.getItem(FACTS_KEY) ?? '[]');
    for (const row of (Array.isArray(stored) ? stored : []).slice(-FACTS_KEPT)) {
      const { deposit, paid, vote, tx, at, postQuantum, doneAt } = Object(row) as Record<string, unknown>;
      if (typeof deposit !== 'string') continue;
      if (typeof paid === 'string' && isTxHash(paid)) facts.paidTxs.set(deposit, paid);
      if (typeof vote === 'string' && isStellarHash(vote)) facts.voteTxs.set(deposit, vote);
      if (typeof tx !== 'string' || !isStellarHash(tx) || typeof at !== 'number') continue;
      facts.approved.set(deposit, {
        choice: { kind: 'refund' },
        at,
        postQuantum: postQuantum === true,
        tx,
        ...(typeof doneAt === 'number' && { doneAt }),
      });
    }
  } catch {
    return facts;
  }
  return facts;
}

export function saveFacts(storage: Pick<Storage, 'setItem'>, { paidTxs, voteTxs, approved }: TabFacts): void {
  const deposits = [...new Set([...paidTxs.keys(), ...voteTxs.keys(), ...approved.keys()])].slice(-FACTS_KEPT);
  const rows = deposits.map((deposit) => {
    const approval = approved.get(deposit);
    const { tx, at, postQuantum, doneAt } = approval?.choice.kind === 'refund' ? approval : {};
    return { deposit, paid: paidTxs.get(deposit), vote: voteTxs.get(deposit), tx, at, postQuantum, doneAt };
  });
  try {
    storage.setItem(FACTS_KEY, JSON.stringify(rows));
  } catch {
    return;
  }
}

export function savePending(storage: Pick<Storage, 'setItem'>, pending: readonly PendingPayment[], now: number): void {
  const kept = pending
    .filter((payment) => !isLate(payment, now))
    .map(({ txHash, customerId, amount, sentAt }) => ({
      hash: txHash,
      chain: PENDING_CHAIN,
      id: customerId,
      amount,
      sentAt,
    }));
  try {
    storage.setItem(PENDING_KEY, JSON.stringify(kept));
  } catch {
    return;
  }
}

export function matchPending(
  pending: readonly PendingPayment[],
  deposits: readonly Deposit[],
  items: readonly DeskItem[] = [],
): Match[] {
  const sources = new Map(items.map((item) => [item.deposit.txHash, burnTxOf(item)?.toLowerCase()]));
  const free = deposits.filter((d) => d.sourceChain === CHAINS[PENDING_CHAIN].domain);
  return pending.map((payment) => {
    let at = free.findIndex((d) => sources.get(d.txHash) === payment.txHash.toLowerCase());
    if (at < 0)
      at = free.findIndex(
        (d) =>
          sources.get(d.txHash) === undefined &&
          d.hookCustomerId === BigInt(payment.customerId) &&
          d.ledgerTime >= payment.sentAt - CLOCK_SLACK_S,
      );
    const [deposit] = at < 0 ? [] : free.splice(at, 1);
    return deposit === undefined ? { payment } : { payment, deposit };
  });
}

export const stillPending = (pending: readonly PendingPayment[], deposits: readonly Deposit[]): PendingPayment[] =>
  matchPending(pending, deposits)
    .filter((m) => m.deposit === undefined)
    .map((m) => m.payment);

export function arrivedHtml(
  matches: readonly Match[],
  items: readonly DeskItem[],
  treasury: Treasury,
  customers: readonly Customer[] = [],
  pinned: ReadonlyMap<string, unknown> = new Map(),
  open?: string,
): { html: string; said: string; fresh: string[] } {
  const arrived = matches
    .flatMap(({ payment, deposit }) =>
      deposit === undefined
        ? []
        : [{ payment, item: items.find((i) => i.deposit.txHash === deposit.txHash), tx: deposit.txHash }],
    )
    .filter(({ item, tx }) => item?.status !== 'stray' || (isOpenCard(item) && pinned.get(tx) !== 'settled'));
  const lineOf = ({ payment, item }: (typeof arrived)[number]): string =>
    item?.status === 'stray'
      ? `Unmatched: ${escapeHtml(amountText(item, treasury))}. ${escapeHtml(reasonOf(item, treasury))}.`
      : `Credited to ${escapeHtml(customerName(BigInt(payment.customerId), customers))}.`;
  const listed = arrived.filter(({ tx }) => tx !== open);
  const held = listed.some(({ item }) => item?.status === 'stray');
  const lines = listed.map(lineOf);
  const hidden = arrived.filter(({ tx }) => tx === open).map(lineOf);
  const said = hidden.length === 0 ? '' : `Arrived. ${hidden.join(' ')}`;
  const html =
    lines.length === 0
      ? ''
      : `<div class="res ${held ? 'warn' : 'ok'}" role="status" aria-live="polite">${icon(held ? 'alert' : 'check')}` +
        `<span>Arrived. ${lines.join(' ')}</span></div>`;
  return { html, said, fresh: arrived.map((a) => a.tx) };
}

export function pollWhile(
  active: () => boolean,
  tick: () => Promise<void>,
  wait: (ms: number) => Promise<void>,
  stopped: () => void,
): () => void {
  let running = false;
  return () => {
    if (running) return;
    running = true;
    void (async () => {
      try {
        await wait(POLL_MS);
        while (active()) {
          await tick();
          await wait(POLL_MS);
        }
      } finally {
        running = false;
        stopped();
      }
    })();
  };
}

export const transferClock = ({ sentAt }: { sentAt: number }, now: number): string =>
  elapsedText(now - sentAt, LONGER_S, ' of about 2 min');

export const pendingHtml = (payment: PendingPayment, now: number, customers: readonly Customer[] = []): string => {
  const { txHash, customerId, outcome, amount } = payment;
  const late = isLate(payment, now);
  const longer = now - payment.sentAt > LONGER_S;
  const burn =
    `<a href="${escapeHtml(CHAINS['ethereum-sepolia'].explorer + txHash)}" target="_blank" rel="noreferrer noopener">` +
    `${escapeHtml(shortId(txHash))}</a>`;
  const lands =
    outcome === 'paid'
      ? `It will be credited to ${escapeHtml(customerName(BigInt(customerId), customers))}.`
      : 'It lands in Test mode unmatched.';
  return (
    `<div class="det pending" data-pending="${escapeHtml(txHash)}" tabindex="-1"><div class="det-h"><div><div class="amt">` +
    `${usdcText(amount)}<small>USDC</small></div><div class="muted">` +
    `${escapeHtml(customerLabel(customerId, customers))}</div></div><span class="badge info">` +
    `${icon('clock')}${longer ? 'Taking longer than usual' : 'In transit'}</span></div>` +
    '<ol class="dc-steps" aria-label="Progress">' +
    stepHtml('done', 'Sent', [`From Ethereum Sepolia: ${burn}`]) +
    stepHtml('active', 'Confirming', [`<span data-clock>${transferClock(payment, now)}</span>`]) +
    stepHtml('', 'Arrived', [lands]) +
    '</ol>' +
    (late
      ? `<div class="res info">${icon('info')}<span>Check the transfer ${burn} on Ethereum Sepolia.</span></div>`
      : '') +
    '</div>'
  );
};

export type LegAnswer =
  { kind: 'received'; tx?: string } | { kind: 'foreign' } | { kind: 'unavailable' } | { kind: 'limited' };

type FinalAnswer = Exclude<LegAnswer, { kind: 'unavailable' | 'limited' }>;

export interface RefundLeg {
  burn: string;
  sentAt: number;
  answer?: FinalAnswer;
  unavailable?: boolean;
  checked?: boolean;
  unarrived?: boolean;
  failures?: number;
  cooldown?: number;
}

const RECEIVE_HASH = /^0x[0-9a-f]{64}$/i;

const isDelayed = (leg: RefundLeg, now: number): boolean => now - leg.sentAt > DELAYED_AFTER;

const MAX_READ_FAILURES = 10;
const MAX_COOLDOWN_TICKS = 8;

export const legWaiting = (leg: RefundLeg, now: number): boolean =>
  leg.answer === undefined && (leg.failures ?? 0) < MAX_READ_FAILURES && (!isLate(leg, now) || leg.checked !== true);

export interface LegMemory {
  load: (burn: string) => FinalAnswer | undefined;
  save: (burn: string, answer: FinalAnswer) => void;
}

const MEMORY_KEY = 'inflowtrace.refund-leg.';

export function legMemory(storage: Pick<Storage, 'getItem' | 'setItem'>): LegMemory {
  return {
    load: (burn) => {
      try {
        const body = JSON.parse(storage.getItem(MEMORY_KEY + burn) ?? 'null') as {
          kind?: unknown;
          tx?: unknown;
        } | null;
        if (body?.kind === 'foreign') return { kind: 'foreign' };
        if (body?.kind !== 'received') return undefined;
        return typeof body.tx === 'string' && RECEIVE_HASH.test(body.tx)
          ? { kind: 'received', tx: body.tx }
          : { kind: 'received' };
      } catch {
        return undefined;
      }
    },
    save: (burn, answer) => {
      try {
        storage.setItem(MEMORY_KEY + burn, JSON.stringify(answer));
      } catch {
        return;
      }
    },
  };
}

export async function readRefundLeg(
  fetchFn: (url: string) => Promise<Response>,
  endpoint: string,
  burn: string,
): Promise<LegAnswer | undefined> {
  try {
    const response = await fetchFn(`${endpoint}?tx=${burn}`);
    if (response.status === 429) return { kind: 'limited' };
    if (response.status === 404) return undefined;
    if (!response.ok) return { kind: 'unavailable' };
    const body = (await response.json()) as { chain?: unknown; receiveTx?: unknown; foreign?: unknown } | null;
    if (body?.foreign === true) return { kind: 'foreign' };
    if (typeof body?.receiveTx === 'string' && RECEIVE_HASH.test(body.receiveTx))
      return { kind: 'received', tx: body.receiveTx };
    return typeof body?.chain === 'string' && Object.hasOwn(CHAINS, body.chain) ? { kind: 'received' } : undefined;
  } catch {
    return { kind: 'unavailable' };
  }
}

export const shouldPoll = (pending: readonly PendingPayment[], legs: Iterable<RefundLeg>, now: number): boolean =>
  pending.some((p) => !isLate(p, now)) || [...legs].some((leg) => legWaiting(leg, now));

export interface WatcherDeps {
  pending: () => readonly PendingPayment[];
  refresh: () => Promise<void>;
  fetchFn: (url: string) => Promise<Response>;
  endpoint: string;
  now: () => number;
  wait: (ms: number) => Promise<void>;
  render: () => void;
  memory?: LegMemory;
}

const LEDGER_SECONDS = 5;

export function refundWatcher(deps: WatcherDeps): {
  legs: Map<string, RefundLeg>;
  watch: () => void;
  track: (card: string, burn: string, sentAt: number) => void;
  again: () => void;
} {
  const legs = new Map<string, RefundLeg>();
  const inFlight = new Set<RefundLeg>();
  const checkLegs = async (only?: RefundLeg): Promise<void> => {
    if (only === undefined) for (const leg of legs.values()) leg.cooldown = Math.max((leg.cooldown ?? 0) - 1, 0);
    const due = (only === undefined ? [...legs.values()] : [only]).filter(
      (leg) => !inFlight.has(leg) && legWaiting(leg, deps.now()) && (leg.cooldown ?? 0) === 0,
    );
    await Promise.all(
      due.map(async (leg) => {
        inFlight.add(leg);
        try {
          const answer = await readRefundLeg(deps.fetchFn, deps.endpoint, leg.burn);
          if (answer?.kind === 'limited' || answer?.kind === 'unavailable') {
            leg.unavailable = true;
            leg.failures = (leg.failures ?? 0) + 1;
            leg.cooldown = Math.min(2 ** (leg.failures - 1), MAX_COOLDOWN_TICKS) - 1;
            return;
          }
          leg.checked = true;
          leg.unavailable = false;
          leg.failures = 0;
          if (answer === undefined) leg.unarrived = deps.now() - leg.sentAt < REFUND_WINDOW_LEDGERS * LEDGER_SECONDS;
          else {
            leg.answer = answer;
            deps.memory?.save(leg.burn, answer);
          }
        } finally {
          inFlight.delete(leg);
        }
      }),
    );
    deps.render();
  };
  const watch = pollWhile(
    () => shouldPoll(deps.pending(), legs.values(), deps.now()),
    async () => {
      if (deps.pending().some((p) => !isLate(p, deps.now()))) await deps.refresh();
      await checkLegs();
    },
    deps.wait,
    deps.render,
  );
  return {
    legs,
    watch,
    track: (card, burn, sentAt) => {
      const leg: RefundLeg = { burn, sentAt };
      legs.set(card, leg);
      const known = deps.memory?.load(burn);
      if (known !== undefined) {
        Object.assign(leg, { answer: known, checked: true });
        deps.render();
        return;
      }
      void checkLegs(leg);
      watch();
    },
    again: () => {
      for (const leg of legs.values())
        if (leg.answer === undefined && !legWaiting(leg, deps.now()))
          Object.assign(leg, { checked: false, failures: 0, cooldown: 0 });
      void checkLegs();
      watch();
    },
  };
}

type Track = (card: string, burn: string, sentAt: number) => void;

export function trackSettledRefunds(
  cards: readonly StrayItem[],
  legs: ReadonlyMap<string, RefundLeg>,
  signedAt: ReadonlyMap<string, number>,
  track: Track,
  now: number,
  pinned: ReadonlyMap<string, unknown>,
): void {
  for (const { deposit } of cards) {
    const settled = deposit.chain?.settled;
    if (settled?.kind !== 'refund' || legs.has(deposit.txHash)) continue;
    track(
      deposit.txHash,
      settled.txHash,
      signedAt.get(deposit.txHash) ?? settled.at ?? (pinned.has(deposit.txHash) ? now : 0),
    );
  }
}

export function readAndTrack(
  previous: readonly StrayItem[],
  items: readonly DeskItem[],
  pinned: Pins,
  signedAt: ReadonlyMap<string, number>,
  legs: ReadonlyMap<string, RefundLeg>,
  track: Track,
  now: number,
  shown = RESOLVED_SHOWN,
): StrayItem[] {
  const cards = readCards(previous, items, pinned, signedAt);
  let older = shown;
  const listed = cards.filter(
    ({ deposit }) =>
      deposit.chain?.settled === undefined || pinned.has(deposit.txHash) || signedAt.has(deposit.txHash) || older-- > 0,
  );
  trackSettledRefunds(listed, legs, signedAt, track, now, pinned);
  return cards;
}

export function noteRefund(
  tx: string,
  outcome: Outcome,
  signedAt: Map<string, number>,
  track: Track,
  now: number,
): void {
  if (outcome.ok) track(tx, outcome.hash, now);
  else signedAt.set(tx, now);
}

function legRow(item: StrayItem, leg: RefundLeg, now: number, seenAt?: number): [string, string] {
  const link = (url: string, text: string): string =>
    `<a href="${escapeHtml(url)}" target="_blank" rel="noreferrer noopener">${escapeHtml(text)}</a>`;
  const name = escapeHtml(chainLabel(item.deposit.sourceChain));
  const chain = chainOfDomain(item.deposit.sourceChain);
  const { answer } = leg;
  const recipient =
    chain === undefined
      ? ''
      : ` Check the refunded USDC on ` +
        link(
          `${new URL(CHAINS[chain].explorer).origin}/token/${CHAINS[chain].usdc}?a=${displayAddress(item.deposit.sender)}`,
          CHAINS[chain].explorerName,
        ) +
        `.`;
  if (answer === undefined && leg.unavailable === true)
    return [`Arrival on ${name}`, `Arrival could not be read just now. The refund was sent.${recipient}`];
  if (answer?.kind === 'foreign')
    return [
      'Refund arrival',
      'The refund left Stellar, but we did not deliver it, because its details do not match this deposit. Open the Stellar transaction to check it.',
    ];
  if (answer?.kind === 'received') {
    const seen =
      seenAt === undefined ? '' : ` Seen here at ${new Date(seenAt * 1000).toISOString().slice(11, 16)} UTC.`;
    return [
      `Arrived on ${name}`,
      answer.tx !== undefined && chain !== undefined
        ? link(CHAINS[chain].explorer + answer.tx, shortId(answer.tx)) + seen
        : `Arrived.${recipient}${seen}`,
    ];
  }
  if (leg.unarrived === false) return [`Arrival on ${name}`, `No arrival record.${recipient}`];
  if (isDelayed(leg, now))
    return [
      `Arrival on ${name}`,
      leg.checked === true
        ? `Later than the usual 5 minutes. We retry every minute, so check back shortly. ` +
          `The Stellar transaction shows the refund was sent.${recipient}`
        : 'Checking arrival',
    ];
  return [`Arrival on ${name}`, `Arriving on ${name}, usually 1 to 5 minutes`];
}

export function legNote(item: StrayItem, leg: RefundLeg | undefined, now: number): string {
  if (!leg || leg.answer?.kind === 'received' || (leg.answer === undefined && leg.unavailable !== true)) return '';
  return `<div class="res warn" role="status">${icon('alert')}<span>${legRow(item, leg, now)[1]}</span></div>`;
}

export interface Approval {
  readonly choice: StrayAction;
  readonly at: number;
  readonly postQuantum: boolean;
  tx?: string;
  doneAt?: number;
}

const testName = (id: string | undefined, pq: string | undefined): string => {
  if (id === sandboxApprover.publicKey) return 'Test mode';
  return id !== undefined && id === pq ? `Test mode with a ${PQ_LABEL.toLowerCase()}` : 'Another approver';
};

function testApprovals({ decisions = [] }: Deposit, pq: string | undefined): DecisionView['approvals'] {
  const decided = decisions.map((d) => d.approver.id);
  const test = sandboxApprover.publicKey;
  const keys: string[] = pq === undefined ? [test] : [test, pq];
  const signer = keys.find((k) => !decided.includes(k)) ?? decided.find((id) => keys.includes(id)) ?? test;
  return approvalsOf(decisions, signer, (a) => testName(a.id, pq), signer === pq ? 'postQuantum' : 'stellar');
}

function progressOf(
  item: StrayItem,
  approval: Approval,
  leg: RefundLeg | undefined,
  pq: string | undefined,
  needsSecond: boolean,
  now: number,
): Progress {
  const { choice, at, tx, doneAt, postQuantum } = approval;
  const signer = postQuantum ? pq : sandboxApprover.publicKey;
  const first = approvedBefore(item.deposit, choice, signer ?? '')?.id ?? item.deposit.chain?.settled?.firstApprover;
  const before = first === undefined ? '' : `${testName(first, pq)} and `;
  const chain = chainOfDomain(item.deposit.sourceChain);
  const answer = leg?.answer?.kind === 'received' ? leg.answer : undefined;
  return {
    state: doneAt === undefined ? 'sending' : 'arrived',
    choice,
    at,
    by: before + testName(signer, pq),
    ...(needsSecond && first === undefined && doneAt === undefined && { first: true as const }),
    ...(tx !== undefined && { tx }),
    ...(doneAt !== undefined && { doneAt }),
    ...(choice.kind === 'refund' && tx !== undefined && doneAt === undefined && { unconfirmed: stalled(leg, now) }),
    ...(choice.kind === 'refund' &&
      tx !== undefined && { refund: doneAt === undefined ? refundState(leg, at, now) : ('Refunded' as const) }),
    ...(answer?.tx !== undefined &&
      chain !== undefined && { arrival: { hash: answer.tx, url: CHAINS[chain].explorer + answer.tx } }),
  };
}

function elsewhereProgress(
  settled: NonNullable<NonNullable<Deposit['chain']>['settled']>,
  said: string,
  leg: RefundLeg | undefined,
  now: number,
): Progress {
  const { kind, customerId } = settled;
  return {
    state: 'resolved',
    said,
    choice:
      kind === 'credit' && customerId !== undefined
        ? { kind: 'credit', customerId: BigInt(customerId) }
        : { kind: 'refund' },
    ...(kind === 'refund' && {
      unconfirmed: leg?.answer?.kind !== 'received',
      refund: refundState(leg, settled.at, now),
    }),
    ...(kind === 'release' && { badge: 'Released' as const }),
    ...(kind === 'payout' && { badge: 'Paid out' as const }),
  };
}

export function testView(
  item: StrayItem,
  {
    config,
    treasury,
    issued,
    items = [],
    saved,
    noFunds,
    unanswered,
    approval,
    leg,
    elsewhere,
    now = 0,
    paidTx,
    voteTx,
  }: {
    config: WebConfig;
    treasury: Treasury;
    issued: readonly string[];
    items?: readonly DeskItem[];
    saved?: boolean;
    noFunds?: boolean;
    unanswered?: boolean;
    approval?: Approval | undefined;
    leg?: RefundLeg | undefined;
    elsewhere?: string | undefined;
    now?: number;
    paidTx?: string | undefined;
    voteTx?: string | undefined;
  },
): DecisionView {
  const { settled } = item.deposit.chain ?? {};
  const pqSwitch = pqApproverMatches(config.deployments.pqApprover, sandboxPqKey.publicKey);
  const pq = pqSwitch ? config.deployments.pqApprover : undefined;
  const approvals = approval ? undefined : testApprovals(item.deposit, pq);
  const pqNeedsSecond = ruleOf(item.deposit, config.deployments, true).needsSecond;
  const view = decisionView(item, {
    customers: config.customers,
    treasury,
    issued,
    history: pastDeposits(item, items),
    paidTx,
  });
  const leftover =
    item.deposit.chain?.cctp !== undefined &&
    sameAddress(item.deposit.sender, sandboxSender.address) &&
    exactIfRounded(item.deposit.amount, view.amount.replaceAll(',', '')) !== undefined;
  return withVoteTx(
    {
      ...view,
      bothYours: true as const,
      ...(leftover && { leftover: true as const }),
      ...ruleOf(item.deposit, config.deployments),
      ...(pqNeedsSecond !== undefined && { pqNeedsSecond }),
      ...(approvals && { approvals }),
      ...(pqSwitch && { pqSwitch }),
      ...(saved === true && { saved }),
      ...(noFunds === true && { noFunds }),
      ...(unanswered === true && { approval: 'unanswered' as const }),
      ...(approval && {
        progress: progressOf(
          item,
          approval,
          leg,
          pq,
          ruleOf(item.deposit, config.deployments, approval.postQuantum).needsSecond === true,
          now,
        ),
      }),
      ...(elsewhere !== undefined && settled && { progress: elsewhereProgress(settled, elsewhere, leg, now) }),
    },
    voteTx,
  );
}

export function testCards(
  cards: readonly StrayItem[],
  pinned: ReadonlyMap<string, unknown>,
  openTx: string | undefined,
  limit?: string,
): { current: StrayItem | undefined; waiting: StrayItem[]; done: StrayItem[] } {
  const open = (item: StrayItem): boolean => isOpenCard(item) && pinned.get(item.deposit.txHash) !== 'settled';
  const live = cards.filter(open).sort((x, y) => Number(isExample(y, limit)) - Number(isExample(x, limit)));
  const current = cards.find((item) => item.deposit.txHash === openTx) ?? live[0];
  return {
    current,
    waiting: live.filter((item) => item !== current),
    done: cards.filter((item) => item !== current && !open(item)).sort(newestResolved),
  };
}

export function exampleOf(
  cards: readonly StrayItem[],
  {
    pinned,
    approved,
    config,
    treasury,
    issued,
    items,
    legs,
    now,
  }: {
    pinned: ReadonlyMap<string, unknown>;
    approved: ReadonlyMap<string, Approval>;
    config: WebConfig;
    treasury: Treasury;
    issued: readonly string[];
    items: readonly DeskItem[];
    legs?: ReadonlyMap<string, RefundLeg>;
    now: number;
  },
): Example {
  const { current, done } = testCards(cards, pinned, undefined, limitOf(config.deployments));
  if (current && isOpenCard(current)) {
    const view = testView(current, { config, treasury, issued, items });
    const owner = view.owners.find(({ id }) => view.suggested === `credit:${id}`);
    return {
      state: 'waiting',
      tx: view.id,
      amount: view.amount,
      why: view.why,
      named: view.named,
      ...(owner && { owner: { name: owner.name, id: owner.id, ticks: evidenceTicks(owner, view.named, false) } }),
    };
  }
  for (const item of done) {
    const settled = settledOf(item, approved.get(item.deposit.txHash))?.settled;
    if (!settled) continue;
    const to =
      settled.kind === 'credit' && settled.customerId !== undefined
        ? ` to ${customerName(BigInt(settled.customerId), config.customers)}`
        : '';
    return {
      state: 'settled',
      amount: amountText(item, treasury),
      outcome:
        settled.kind === 'refund'
          ? refundState(legs?.get(item.deposit.txHash), settled.at, now)
          : `${RESOLUTION[settled.kind]}${to}`,
      url: STELLAR_EXPLORER + settled.txHash,
    };
  }
  return { state: 'none' };
}

export const YOURS = 'Your test payment';

export const waitingLine = (count: number): string =>
  count === 0
    ? ''
    : `<div class="res info">${icon('clock')}<span>${String(count)} other ` +
      `${count === 1 ? 'deposit is' : 'deposits are'} waiting</span></div>`;

const stalled = (leg: RefundLeg | undefined, now: number): boolean =>
  !leg || leg.answer !== undefined || leg.unavailable === true || isDelayed(leg, now);

export function waitingRowHtml(item: StrayItem, treasury: Treasury, busy = false, arrived = false): string {
  const { label, tone, glyph } = statusOf(item);
  return (
    `<button class="row" type="button" data-open="${escapeHtml(item.deposit.txHash)}"${busy ? ' disabled' : ''}>` +
    `<span class="amt">${escapeHtml(amountText(item, treasury))}</span><span class="badge ${tone}">` +
    `${icon(glyph)}${label}</span><span class="sub"><span>${escapeHtml(reasonOf(item, treasury))}</span>` +
    `<span>${when(item.deposit)}</span>${arrived ? `<span><b>${YOURS}</b></span>` : ''}</span></button>`
  );
}

export const settledItems = (items: readonly DeskItem[], approved: ReadonlyMap<string, Approval>): DeskItem[] =>
  items.map((item) => {
    if (item.status !== 'stray') return item;
    const chain = settledOf(item, approved.get(item.deposit.txHash));
    return chain ? { ...item, deposit: { ...item.deposit, chain } } : item;
  });

export const heldAfterRefunds = (
  held: bigint | undefined,
  items: readonly DeskItem[],
  approved: ReadonlyMap<string, Approval>,
): bigint | undefined =>
  held === undefined
    ? undefined
    : items.filter(isOpenStray).reduce((sum, { deposit }) => {
        const approval = approved.get(deposit.txHash);
        return approval?.tx !== undefined && approval.choice.kind === 'refund' ? sum - deposit.amount : sum;
      }, held);

function settledOf(item: StrayItem, approval: Approval | undefined): Deposit['chain'] {
  const { chain } = item.deposit;
  if (!chain || chain.settled || approval?.tx === undefined) return chain;
  const { choice, tx, at, postQuantum } = approval;
  const first = approvedBefore(item.deposit, choice, postQuantum ? '' : sandboxApprover.publicKey)?.id;
  return {
    ...chain,
    settled: {
      kind: choice.kind,
      txHash: tx,
      at,
      ...(postQuantum && { postQuantum }),
      ...(first !== undefined && { firstApprover: first }),
      ...(choice.kind === 'credit' && { customerId: String(choice.customerId) }),
    },
  };
}

const keyName = (id: string): string => {
  if (id === sandboxApprover.publicKey) return 'Stellar test key';
  return id === pqKeyId(sandboxPqKey.publicKey) ? PQ_LABEL : 'Another approver';
};

export function historyHtml(
  done: readonly StrayItem[],
  {
    treasury,
    customers = [],
    approved = new Map(),
    legs = new Map(),
    expanded = new Set(),
    now = 0,
    shown = done.length,
  }: {
    treasury: Treasury;
    customers?: readonly Customer[];
    approved?: ReadonlyMap<string, Approval>;
    legs?: ReadonlyMap<string, RefundLeg>;
    expanded?: ReadonlySet<string>;
    now?: number;
    shown?: number;
  },
): string {
  const rows = done.slice(0, shown).map((item) => {
    const { txHash } = item.deposit;
    const chain = settledOf(item, approved.get(txHash));
    const settled = chain?.settled;
    if (!chain || !settled) return '';
    const tx = escapeHtml(txHash);
    const open = expanded.has(txHash);
    const url = STELLAR_EXPLORER + escapeHtml(settled.txHash);
    const link = (text: string, href = url): string =>
      `<a href="${href}" target="_blank" rel="noreferrer noopener">${text}</a>`;
    const leg = legs.get(txHash);
    const chainName = chainOfDomain(item.deposit.sourceChain);
    const arrival =
      leg?.answer?.kind === 'received' && leg.answer.tx !== undefined && chainName !== undefined
        ? escapeHtml(CHAINS[chainName].explorer + leg.answer.tx)
        : undefined;
    const to =
      settled.kind === 'credit' && settled.customerId !== undefined
        ? `${escapeHtml(customerName(BigInt(settled.customerId), customers))}, `
        : '';
    const facts: [string, string][] = [
      ...(leg ? [legRow(item, leg, now, approved.get(txHash)?.doneAt)] : []),
      [
        settled.kind === 'refund' ? refundState(leg, settled.at, now) : RESOLUTION[settled.kind],
        to + link(escapeHtml(shortId(settled.txHash))),
      ],
      [
        settled.kind === 'release' && settled.postQuantum === true ? 'Credit approved with' : 'Signed with',
        (settled.firstApprover === undefined ? '' : `${keyName(settled.firstApprover)} and `) +
          (settled.postQuantum === true ? PQ_LABEL : 'Stellar test key'),
      ],
    ];
    return (
      `<div class="dc-hr"><button type="button" class="xb" aria-expanded="${String(open)}" data-hist="${tx}">` +
      `${icon('chev')}${escapeHtml(amountText(item, treasury))}</button>` +
      (settled.kind === 'refund'
        ? refundBadge(refundState(leg, settled.at, now))
        : resolution({ ...item, deposit: { ...item.deposit, chain } })) +
      `<span class="muted">${settled.at === undefined ? 'Time not recorded' : `${when({ ledgerTime: settled.at })} UTC`}</span>` +
      link('View', arrival) +
      `<span class="muted dc-who">${escapeHtml(
        `${customerLabel(settled.customerId ?? item.deposit.hookCustomerId, customers)}, from ${shortId(displayAddress(item.deposit.sender))}`,
      )}</span>` +
      (open ? `<dl class="kv">${facts.map(([k, v]) => `<dt>${k}</dt><dd>${v}</dd>`).join('')}</dl>` : '') +
      '</div>'
    );
  });
  const more = done.length > shown ? '<button class="btn" type="button" data-more>Show more</button>' : '';
  return done.length === 0 ? '' : `<div class="dc-hist"><h3>History</h3>${rows.join('')}${more}</div>`;
}
