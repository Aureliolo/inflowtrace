import type { DeskItem } from '../demo/demo.ts';
import { escapeHtml, when, type StrayItem } from '../demo/page.ts';
import { chainLabel, formatRounded } from '../recovery/format.ts';
import type { Customer, Deposit, Treasury } from '../recovery/types.ts';
import type { RpcFetch } from '../scan/rpc.ts';
import { actionsOf, outcomeHtml, suggestsFirst, type Outcome, type StrayAction } from './actions.ts';
import type { WebConfig } from './config.ts';
import { icon } from './icons.ts';
import { shortId } from './shared.ts';
import { loadDesk, type DeskView, type Signed } from './desk-model.ts';
import { CHAINS, STELLAR_EXPLORER, chainOfDomain } from '../burn/chains.ts';
import { IRREVERSIBLE, PICK_HINT, amountBlock, amountText, customerLabel, customerName, customerOf, decided, keyOf, kvBlock, ownersBlock, reasonOf, reasonSentence, resolution, statusOf } from './stray-rows.ts';

import sandboxSender from '../../docs/sandbox-sender.json' with { type: 'json' };

const FALLBACK_CUSTOMER = 43n;

export const MAX_OPEN_STRAYS = 2;

export const SANDBOX_FULL = 'The sandbox already holds two open unmatched deposits, so it cannot take a payment to an unknown customer. Settle one of them first, or pay a listed customer.';

export const EMPTY_SANDBOX = 'No open sandbox deposit';

export const SANDBOX_DISABLED = 'The public sandbox key was disabled or ran out of test XLM. It is restored within a day.';

const DISABLED_KEY = /Account not found|not the one that must authori[sz]e|not an approver|Error\(Auth|insufficient|bad_auth|underfunded/i;

const REJECTED_CODES = new Set(['txBadAuth', 'txBadAuthExtra', 'txInsufficientBalance', 'txNoAccount', 'opBadAuth', 'opNoAccount']);

export function sandboxOutcome(outcome: Outcome): Outcome {
  if (outcome.ok) return outcome;
  const disabled = (outcome.code !== undefined && REJECTED_CODES.has(outcome.code)) || (outcome.signed === undefined && DISABLED_KEY.test(outcome.message));
  return disabled ? { ok: false, message: SANDBOX_DISABLED } : outcome;
}

export function sandboxConfig({ deployments, customers, treasury }: WebConfig): WebConfig | undefined {
  const { sandbox } = deployments;
  if (!sandbox) return undefined;
  const issued = sandbox.customerIds ?? [];
  return { deployments: sandbox, treasury, customers: customers.filter((c) => issued.includes(String(c.id))) };
}

export const isOpenCard = (card: StrayItem): boolean => card.deposit.chain?.settled === undefined;

export const isOpenStray = (item: DeskItem): item is StrayItem => item.status === 'stray' && isOpenCard(item);

export async function openSandboxStrays(fetchFn: RpcFetch, config: WebConfig, signed?: Signed, rpcUrl?: string): Promise<{ view: DeskView; strays: StrayItem[]; config: WebConfig } | undefined> {
  const sandbox = sandboxConfig(config);
  if (!sandbox) return undefined;
  const view = await loadDesk(fetchFn, sandbox, rpcUrl, signed);
  return { view, strays: view.items.filter(isOpenStray), config: sandbox };
}

export type Pins = Map<string, 'settled' | 'failed'>;

const RESOLVED_SHOWN = 3;

const resolvedAt = (card: StrayItem): number => card.deposit.chain?.settled?.at ?? card.deposit.ledgerTime;

const newest = (x: StrayItem, y: StrayItem): number => y.deposit.ledgerTime - x.deposit.ledgerTime;

const newestResolved = (x: StrayItem, y: StrayItem): number => resolvedAt(y) - resolvedAt(x);

export function sandboxCards(previous: readonly StrayItem[], items: readonly DeskItem[], pinned: ReadonlyMap<string, unknown>, signed: ReadonlyMap<string, unknown> = new Map()): StrayItem[] {
  const read = new Map(items.filter((i): i is StrayItem => i.status === 'stray').map((i) => [i.deposit.txHash, i]));
  const kept = previous.flatMap((old) => {
    const fresh = read.get(old.deposit.txHash);
    return fresh ?? (pinned.has(old.deposit.txHash) ? [old] : []);
  });
  const known = new Set(kept.map((i) => i.deposit.txHash));
  const added = [...read.values()].filter((i) => !known.has(i.deposit.txHash)).sort(newest);
  const all = [...added.filter(isOpenCard), ...kept, ...added.filter((i) => !isOpenCard(i))];
  const visit = (card: StrayItem): boolean => pinned.has(card.deposit.txHash) || signed.has(card.deposit.txHash);
  return [...all.filter((card) => isOpenCard(card) || visit(card)), ...all.filter((card) => !isOpenCard(card) && !visit(card)).sort(newestResolved).slice(0, RESOLVED_SHOWN)];
}

export function pinAfterSettle(cards: readonly StrayItem[], pinned: Pins, tx: string, outcome: Outcome): StrayItem[] {
  if (outcome.ok || outcome.signed !== undefined) pinned.set(tx, outcome.ok ? 'settled' : 'failed');
  return [...cards];
}

function unpinFailed(cards: readonly StrayItem[], pinned: Pins): void {
  for (const card of cards) if (isOpenStray(card) && pinned.get(card.deposit.txHash) === 'failed') pinned.delete(card.deposit.txHash);
}

export function readCards(previous: readonly StrayItem[], items: readonly DeskItem[], pinned: Pins, signed: ReadonlyMap<string, unknown> = new Map()): StrayItem[] {
  const cards = sandboxCards(previous, items, pinned, signed);
  unpinFailed(cards, pinned);
  return cards;
}

export function sandboxResult(action: StrayAction, outcome: Outcome, customers: readonly Customer[] = []): string {
  return outcomeHtml(outcome, action.kind === 'refund' ? 'Refund sent.' : `Credit booked to ${customerName(action.customerId, customers)}.`);
}

export function sandboxChoices(item: StrayItem, customers: readonly Customer[] = []): { action: StrayAction; label: string; primary: boolean }[] {
  const actions = actionsOf(item);
  if (actions.length === 0) return [];
  const suggested = decided(item);
  const listed = actions.find((a) => a.kind === 'credit');
  const credit: StrayAction = { kind: 'credit', customerId: suggested.kind === 'credit' ? suggested.customerId : (listed?.customerId ?? FALLBACK_CUSTOMER) };
  const refunds = actions.filter((a) => a.kind === 'refund');
  const all: StrayAction[] = [...refunds, credit];
  const top = !suggestsFirst(item) ? undefined : suggested.kind === 'credit' ? credit : (refunds[0] ?? credit);
  return all.map((action) => ({ action, label: action.kind === 'refund' ? 'Refund sender' : `Credit ${customerName(action.customerId, customers)}`, primary: action === top }));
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
  `<div class="kpi-h">Sandbox balance</div><div class="kpi-v">${formatRounded(units)}<small>USDC</small></div><div class="kpi-c">Test treasury, separate from the main treasury</div>${breakdown === '' ? '' : `<div class="kpi-c">${escapeHtml(breakdown)}</div>`}`;

export const sandboxBodyHtml = (waiting: string, empty: string, cards: string, credited: string): string => waiting + empty + cards + credited;

interface Credit {
  customerId: bigint;
  amount: bigint;
  ledgerTime: number;
}

function creditsOf(items: readonly DeskItem[]): Credit[] {
  const credits = items.flatMap((item): Credit[] => {
    const { deposit } = item;
    if (item.status === 'paid') return [{ customerId: item.customerId, amount: deposit.amount, ledgerTime: deposit.ledgerTime }];
    const settled = deposit.chain?.settled;
    return item.status === 'stray' && settled?.kind === 'credit' && settled.customerId !== undefined ? [{ customerId: BigInt(settled.customerId), amount: deposit.amount, ledgerTime: settled.at ?? deposit.ledgerTime }] : [];
  });
  return credits.sort((x, y) => y.ledgerTime - x.ledgerTime);
}

export function creditedHtml(items: readonly DeskItem[], balance?: bigint, customers: readonly Customer[] = []): string {
  const credits = creditsOf(items);
  const listed = cents(credits.reduce((sum, c) => sum + c.amount, 0n));
  const rest = balance === undefined ? 0n : split(balance, items).held - listed;
  if (credits.length === 0 && rest <= 0n) return '';
  const rows = credits.map(({ customerId, amount, ledgerTime }) => `<dt>${escapeHtml(customerName(customerId, customers))}</dt><dd>${formatRounded(amount)} USDC, received ${when({ ledgerTime })} UTC</dd>`);
  if (rest > 0n) rows.push(`<dt>Earlier credits</dt><dd>${centsText(rest)} USDC, from before the seven days this page reads</dd>`);
  return `<div class="det"><b>Credited to customers</b><dl class="kv">${rows.join('')}</dl></div>`;
}

export const countCreated = (strays: readonly StrayItem[]): number => strays.filter((item) => item.deposit.sender.toLowerCase() === sandboxSender.address.toLowerCase()).length;

export interface PendingPayment {
  txHash: string;
  customerId: string;
  outcome: 'paid' | 'stray';
  sentAt: number;
}

const CLOCK_SLACK_S = 120;
const GIVE_UP_S = 30 * 60;
const POLL_MS = 60_000;

export const isLate = (p: { sentAt: number }, now: number): boolean => now - p.sentAt >= GIVE_UP_S;

interface Match {
  payment: PendingPayment;
  deposit?: Deposit;
}

export function matchPending(pending: readonly PendingPayment[], deposits: readonly Deposit[]): Match[] {
  const free = deposits.filter((d) => d.sourceChain === CHAINS['ethereum-sepolia'].domain);
  return pending.map((payment) => {
    const at = free.findIndex((d) => d.hookCustomerId === BigInt(payment.customerId) && d.ledgerTime >= payment.sentAt - CLOCK_SLACK_S);
    const [deposit] = at < 0 ? [] : free.splice(at, 1);
    return deposit === undefined ? { payment } : { payment, deposit };
  });
}

export const stillPending = (pending: readonly PendingPayment[], deposits: readonly Deposit[]): PendingPayment[] =>
  matchPending(pending, deposits).filter((m) => m.deposit === undefined).map((m) => m.payment);

export function arrivedHtml(matches: readonly Match[], items: readonly DeskItem[], treasury: Treasury, customers: readonly Customer[] = []): { html: string; fresh: string[] } {
  const arrived = matches.flatMap(({ payment, deposit }) => (deposit === undefined ? [] : [{ payment, item: items.find((i) => i.deposit.txHash === deposit.txHash), tx: deposit.txHash }]));
  const held = arrived.some(({ item }) => item?.status === 'stray');
  const lines = arrived.map(({ payment, item }) => (item?.status === 'stray' ? `Held for review: ${escapeHtml(amountText(item, treasury))}. ${escapeHtml(reasonOf(item, treasury))}.` : `Credited to ${escapeHtml(customerName(BigInt(payment.customerId), customers))}.`));
  const html = lines.length === 0 ? '' : `<div class="res ${held ? 'warn' : 'ok'}" role="status" aria-live="polite">${icon(held ? 'alert' : 'check')}<span>Arrived. ${lines.join(' ')}</span></div>`;
  return { html, fresh: arrived.map((a) => a.tx) };
}

export function pollWhile(active: () => boolean, tick: () => Promise<void>, wait: (ms: number) => Promise<void>, stopped: () => void): () => void {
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

export const sentNoteHtml = (note: string, pending: readonly PendingPayment[], now: number): string =>
  note !== '' && pending.some((p) => !isLate(p, now)) ? `<div class="res" role="status" aria-live="polite"><span>${note}</span></div>` : '';

export const pendingHtml = ({ txHash, customerId, outcome }: PendingPayment, late = false, customers: readonly Customer[] = []): string => {
  const burn = `<a href="${escapeHtml(CHAINS['ethereum-sepolia'].explorer + txHash)}" target="_blank" rel="noreferrer noopener">${escapeHtml(shortId(txHash))}</a>`;
  const lands = outcome === 'paid' ? `It lands paid for ${escapeHtml(customerName(BigInt(customerId), customers))}.` : 'It lands in Sandbox unmatched.';
  const text = late ? `Taking longer than usual. Check the transfer ${burn} on Ethereum Sepolia. ${lands}` : `Sent from Ethereum Sepolia: ${burn}. It arrives in about 5 minutes, at the next relayer run. ${lands}`;
  return `<div class="det pending" data-pending="${escapeHtml(txHash)}"><div class="det-h"><div><div class="amt">1.00<small>USDC</small></div><div class="muted">${escapeHtml(customerLabel(customerId, customers))}</div></div><span class="badge info">${icon('clock')}${late ? 'Taking longer than usual' : 'In transit'}</span></div><div class="res info">${icon('info')}<span>${text}</span></div></div>`;
};

export type LegAnswer = { kind: 'received'; tx?: string } | { kind: 'foreign' } | { kind: 'unavailable' } | { kind: 'limited' };

export type FinalAnswer = Exclude<LegAnswer, { kind: 'unavailable' | 'limited' }>;

export interface RefundLeg {
  burn: string;
  sentAt: number;
  answer?: FinalAnswer;
  unavailable?: boolean;
  checked?: boolean;
  failures?: number;
  cooldown?: number;
}

const RECEIVE_HASH = /^0x[0-9a-f]{64}$/i;

const DELAYED_S = 10 * 60;

const isDelayed = (leg: RefundLeg, now: number): boolean => now - leg.sentAt >= DELAYED_S;

const MAX_READ_FAILURES = 10;
const MAX_COOLDOWN_TICKS = 8;

export const legWaiting = (leg: RefundLeg, now: number): boolean => leg.answer === undefined && (leg.failures ?? 0) < MAX_READ_FAILURES && (!isLate(leg, now) || leg.checked !== true);

export interface LegMemory {
  load: (burn: string) => FinalAnswer | undefined;
  save: (burn: string, answer: FinalAnswer) => void;
}

const MEMORY_KEY = 'inflowtrace.refund-leg.';

export function legMemory(storage: Pick<Storage, 'getItem' | 'setItem'>): LegMemory {
  return {
    load: (burn) => {
      try {
        const body = JSON.parse(storage.getItem(MEMORY_KEY + burn) ?? 'null') as { kind?: unknown; tx?: unknown } | null;
        if (body?.kind === 'foreign') return { kind: 'foreign' };
        if (body?.kind !== 'received') return undefined;
        return typeof body.tx === 'string' && RECEIVE_HASH.test(body.tx) ? { kind: 'received', tx: body.tx } : { kind: 'received' };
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

export async function readRefundLeg(fetchFn: (url: string) => Promise<Response>, endpoint: string, burn: string): Promise<LegAnswer | undefined> {
  try {
    const response = await fetchFn(`${endpoint}?tx=${burn}`);
    if (response.status === 429) return { kind: 'limited' };
    if (response.status === 404) return undefined;
    if (!response.ok) return { kind: 'unavailable' };
    const body = (await response.json()) as { chain?: unknown; receiveTx?: unknown; foreign?: unknown } | null;
    if (body?.foreign === true) return { kind: 'foreign' };
    if (typeof body?.receiveTx === 'string' && RECEIVE_HASH.test(body.receiveTx)) return { kind: 'received', tx: body.receiveTx };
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

export function refundWatcher(deps: WatcherDeps): { legs: Map<string, RefundLeg>; watch: () => void; track: (card: string, burn: string, sentAt: number) => void } {
  const legs = new Map<string, RefundLeg>();
  const inFlight = new Set<RefundLeg>();
  const checkLegs = async (only?: RefundLeg): Promise<void> => {
    if (only === undefined) for (const leg of legs.values()) leg.cooldown = Math.max((leg.cooldown ?? 0) - 1, 0);
    const due = (only === undefined ? [...legs.values()] : [only]).filter((leg) => !inFlight.has(leg) && legWaiting(leg, deps.now()) && (leg.cooldown ?? 0) === 0);
    await Promise.all(due.map(async (leg) => {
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
        if (answer !== undefined) {
          leg.answer = answer;
          deps.memory?.save(leg.burn, answer);
        }
      } finally {
        inFlight.delete(leg);
      }
    }));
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
  return { legs, watch, track: (card, burn, sentAt) => {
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
  } };
}

type Track = (card: string, burn: string, sentAt: number) => void;

export function trackSettledRefunds(cards: readonly StrayItem[], legs: ReadonlyMap<string, RefundLeg>, signedAt: ReadonlyMap<string, number>, track: Track, now: number, pinned: ReadonlyMap<string, unknown>): void {
  for (const { deposit } of cards) {
    const settled = deposit.chain?.settled;
    if (settled?.kind !== 'refund' || legs.has(deposit.txHash)) continue;
    track(deposit.txHash, settled.txHash, signedAt.get(deposit.txHash) ?? settled.at ?? (pinned.has(deposit.txHash) ? now : 0));
  }
}

export function readAndTrack(previous: readonly StrayItem[], items: readonly DeskItem[], pinned: Pins, signedAt: ReadonlyMap<string, number>, legs: ReadonlyMap<string, RefundLeg>, track: Track, now: number): StrayItem[] {
  const cards = readCards(previous, items, pinned, signedAt);
  trackSettledRefunds(cards, legs, signedAt, track, now, pinned);
  return cards;
}

export function noteRefund(tx: string, outcome: Outcome, signedAt: Map<string, number>, track: Track, now: number): void {
  if (outcome.ok) track(tx, outcome.hash, now);
  else signedAt.set(tx, now);
}

function legRows(item: StrayItem, leg: RefundLeg, now: number): [string, string][] {
  const link = (url: string, text: string): string => `<a href="${escapeHtml(url)}" target="_blank" rel="noreferrer noopener">${escapeHtml(text)}</a>`;
  const name = escapeHtml(chainLabel(item.deposit.sourceChain));
  const chain = chainOfDomain(item.deposit.sourceChain);
  const burned: [string, string] = ['Refund sent from Stellar', link(STELLAR_EXPLORER + leg.burn, shortId(leg.burn))];
  const { answer } = leg;
  if (answer === undefined && leg.unavailable === true) return [burned, [`Arrival on ${name}`, 'Receipt status unavailable']];
  if (answer?.kind === 'foreign') return [burned, ['Refund receive', 'The relayer did not complete it, because the transfer does not match one payment to the refunded sender for this amount.']];
  if (answer?.kind === 'received') return [burned, [`Arrived on ${name}`, answer.tx !== undefined && chain !== undefined ? link(CHAINS[chain].explorer + answer.tx, shortId(answer.tx)) : 'Arrived']];
  if (isDelayed(leg, now)) return [burned, [`Arrival on ${name}`, leg.checked === true ? 'Delayed past the expected 5 minutes. The relayer retries every 5 minutes, so check back shortly. The Stellar transaction above shows the refund was sent.' : 'Checking arrival']];
  return [burned, [`Arrival on ${name}`, `Arriving on ${name}, usually within 5 minutes`]];
}

function arrivalBadge(leg: RefundLeg | undefined, now: number): { tone: string; glyph: 'check' | 'clock' | 'alert'; label: string } {
  const answer = leg?.answer;
  if (leg === undefined) return { tone: 'neu', glyph: 'check', label: 'Sent' };
  if (answer?.kind === 'received') return { tone: 'ok', glyph: 'check', label: 'Arrived' };
  if (answer?.kind === 'foreign') return { tone: 'warn', glyph: 'alert', label: 'Not delivered' };
  if (leg.unavailable === true) return { tone: 'neu', glyph: 'clock', label: 'Status unavailable' };
  if (isDelayed(leg, now)) return leg.checked === true ? { tone: 'warn', glyph: 'alert', label: 'Delayed' } : { tone: 'neu', glyph: 'clock', label: 'Checking arrival' };
  return { tone: 'info', glyph: 'clock', label: 'In transit' };
}

export interface PanelUi {
  customers?: readonly Customer[];
  chosen?: ReadonlyMap<string, string>;
  trials?: ReadonlyMap<string, string>;
  fresh?: boolean;
}

function pickedChoice(item: StrayItem, chosen: ReadonlyMap<string, string> = new Map(), customers: readonly Customer[] = []): ReturnType<typeof sandboxChoices>[number] | undefined {
  const choices = sandboxChoices(item, customers);
  return choices.find((c) => keyOf(c.action) === chosen.get(item.deposit.txHash)) ?? choices.find((c) => c.primary);
}

function historyLine(item: StrayItem, done: NonNullable<Deposit['chain']>['settled'], customers: readonly Customer[]): string {
  const link = `<a href="${STELLAR_EXPLORER}${escapeHtml(done?.txHash ?? '')}" target="_blank" rel="noreferrer noopener">View transaction</a>`;
  const what = done?.kind === 'refund' ? `Refunded to ${escapeHtml(shortId(item.deposit.sender))}` : done?.kind === 'credit' && done.customerId !== undefined ? `Credited to ${escapeHtml(customerName(BigInt(done.customerId), customers))}` : escapeHtml(resolution(item));
  return `${what}. ${link}`;
}

function openCard(item: StrayItem, treasury: Treasury, register: (action: StrayAction) => string, result: string | undefined, busy: boolean, ui: PanelUi): string {
  const choices = sandboxChoices(item, ui.customers);
  const picked = pickedChoice(item, ui.chosen, ui.customers);
  const off = busy ? ' disabled' : '';
  const options = choices.map(({ action, label }) => `<button type="button" aria-pressed="${String(picked !== undefined && keyOf(picked.action) === keyOf(action))}" data-pick="${escapeHtml(item.deposit.txHash)}" data-key="${escapeHtml(keyOf(action))}"${off}>${escapeHtml(label)}</button>`).join('');
  const noun = picked?.action.kind ?? 'decision';
  const check = picked === undefined ? ' disabled' : ` data-try="${register(picked.action)}"${off}`;
  const approve = picked === undefined ? ' disabled' : ` data-sandbox="${register(picked.action)}"${off}`;
  const { label, tone, glyph } = statusOf(item);
  const tx = escapeHtml(item.deposit.txHash);
  return `<div class="det${ui.fresh ? ' fresh' : ''}"><div class="det-h"><div>${amountBlock(item, treasury)}<div class="muted" style="margin-top:4px">${escapeHtml(reasonOf(item, treasury))}</div><div style="margin-top:8px"><span class="badge ${tone}">${icon(glyph)}${label}</span></div></div><div class="actcol"><div class="acts"><button type="button" class="btn chk"${check}>Check ${noun}</button><button type="button" class="btn primary"${approve}>Approve ${noun}</button></div><div class="hint">${picked === undefined ? PICK_HINT : IRREVERSIBLE}</div></div></div>${kvBlock(item)}
<div class="opt" role="group" aria-label="Decision">${options}</div>
<div class="trial" data-tx="${tx}" aria-live="polite">${ui.trials?.get(item.deposit.txHash) ?? ''}</div><div class="res" data-tx="${tx}" aria-live="polite">${result ?? ''}</div>
<details class="dt"><summary>${icon('chev')}Details</summary>${reasonSentence(item)}${ownersBlock(item, [], new Set(), ui.customers ?? [])}</details></div>`;
}

export function sandboxCardsHtml(cards: readonly StrayItem[], pinned: ReadonlyMap<string, unknown>, panel: (item: StrayItem) => string): string {
  const done = (item: StrayItem): boolean => !isOpenCard(item) || pinned.has(item.deposit.txHash);
  const history = cards.filter(done).map(panel).join('');
  return cards.filter((item) => !done(item)).map(panel).join('') + (history === '' ? '' : `<section aria-labelledby="sandbox-history"><h2 id="sandbox-history">History</h2><div class="card hist">${history}</div></section>`);
}

export function sandboxPanel(item: StrayItem, treasury: Treasury, register: (action: StrayAction) => string, results: ReadonlyMap<string, string> = new Map(), settled = false, busy = false, leg?: RefundLeg, now = 0, ui: PanelUi = {}): string {
  const result = results.get(item.deposit.txHash);
  const done = settled || item.deposit.chain?.settled !== undefined;
  if (!done) return sandboxChoices(item, ui.customers).length === 0 && result === undefined ? '' : openCard(item, treasury, register, result, busy, ui);
  const resolved = item.deposit.chain?.settled;
  const tx = escapeHtml(item.deposit.txHash);
  const arrival = leg ? legRows(item, leg, now)[1] : undefined;
  const badge = resolved === undefined ? undefined : resolved.kind === 'refund' ? arrivalBadge(leg, now) : { tone: 'ok', glyph: 'check' as const, label: resolution(item) };
  const head = `<div class="hist-h"><span class="amt">${escapeHtml(amountText(item, treasury))}</span>${badge === undefined ? '' : `<span class="badge ${badge.tone}">${icon(badge.glyph)}${badge.label}</span>`}</div>`;
  const res = resolved === undefined ? `${head}<div class="res" data-tx="${tx}" aria-live="polite">${result ?? ''}</div>` : `${head}<div class="sub"><span>${historyLine(item, resolved, ui.customers ?? [])}</span><span>${resolved.at === undefined ? 'Time not recorded' : `${when({ ledgerTime: resolved.at })} UTC`}</span></div>`;
  const arrives = arrival === undefined ? '' : `<div class="sub"><span>${arrival[0]}</span><span>${arrival[1]}</span></div>`;
  const rows: [string, string][] = [['Amount', `<b>${escapeHtml(amountText(item, treasury))}</b>`], ...(item.deposit.chain?.settled === undefined ? [] : [['Resolution', resolution(item)] as [string, string]]), ['Memo customer', escapeHtml(customerOf(item.deposit, ui.customers ?? []))], ...(item.deposit.chain?.settled === undefined ? [] : [['Resolved', item.deposit.chain.settled.at === undefined ? 'Not recorded on chain' : `${when({ ledgerTime: item.deposit.chain.settled.at })} UTC`] as [string, string]]), ['Received', `${when(item.deposit)} UTC`], ...(leg ? legRows(item, leg, now) : [])];
  return `<div class="det hist-row${ui.fresh ? ' fresh' : ''}" data-tx="${tx}">${res}${arrives}<details class="dt"><summary>${icon('chev')}Details</summary><dl class="kv">${rows.map(([k, v]) => `<dt>${k}</dt><dd>${v}</dd>`).join('')}</dl></details></div>`;
}
