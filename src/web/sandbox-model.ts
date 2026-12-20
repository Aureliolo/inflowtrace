import type { DeskItem } from '../demo/demo.ts';
import { escapeHtml, when, type StrayItem } from '../demo/page.ts';
import { chainLabel, formatRounded } from '../recovery/format.ts';
import type { Deposit, Treasury } from '../recovery/types.ts';
import type { RpcFetch } from '../scan/rpc.ts';
import { actionsOf, outcomeHtml, type Outcome, type StrayAction } from './actions.ts';
import type { WebConfig } from './config.ts';
import { icon } from './icons.ts';
import { shortId } from './shared.ts';
import { loadDesk, type DeskView, type Signed } from './desk-model.ts';
import { CHAINS, STELLAR_EXPLORER, chainOfDomain } from '../burn/chains.ts';
import { IRREVERSIBLE, amountBlock, amountText, customerName, customerOf, decided, keyOf, kvBlock, ownersBlock, reasonOf, reasonSentence, resolution, statusOf } from './stray-rows.ts';

const FALLBACK_CUSTOMER = 43n;

export const MAX_OPEN_STRAYS = 2;

export const SANDBOX_FULL = 'The sandbox already holds two open unmatched deposits, so it cannot take a payment to an unknown customer. Settle one of them first, or pay a listed customer.';

export const EMPTY_SANDBOX = 'No open sandbox deposit';

export const SANDBOX_DISABLED = 'The public sandbox key was disabled or ran out of test XLM. It is restored within a day.';

const DISABLED_KEY = /Account not found|not the one that must authori[sz]e|not an approver|Error\(Auth|insufficient|bad_auth|underfunded/i;

const REJECTED_KEY = /^Stellar rejected the transaction \w+ \((?:txBadAuth|txBadAuthExtra|txInsufficientBalance|txNoAccount|opBadAuth|opNoAccount)\)$/;

export function sandboxOutcome(outcome: Outcome): Outcome {
  if (outcome.ok) return outcome;
  const disabled = REJECTED_KEY.test(outcome.message) || (outcome.signed === undefined && DISABLED_KEY.test(outcome.message));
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

export async function openSandboxStrays(fetchFn: RpcFetch, config: WebConfig, signed?: Signed): Promise<{ view: DeskView; strays: StrayItem[]; config: WebConfig } | undefined> {
  const sandbox = sandboxConfig(config);
  if (!sandbox) return undefined;
  const view = await loadDesk(fetchFn, sandbox, undefined, signed);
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

export function sandboxResult(action: StrayAction, outcome: Outcome): string {
  return outcomeHtml(outcome, action.kind === 'refund' ? 'Refund sent.' : `Credit booked to ${customerName(action.customerId)}.`);
}

export function sandboxChoices(item: StrayItem): { action: StrayAction; label: string; primary: boolean }[] {
  const actions = actionsOf(item);
  if (actions.length === 0) return [];
  const suggested = decided(item);
  const listed = actions.find((a) => a.kind === 'credit');
  const credit: StrayAction = { kind: 'credit', customerId: suggested.kind === 'credit' ? suggested.customerId : (listed?.customerId ?? FALLBACK_CUSTOMER) };
  const refunds = actions.filter((a) => a.kind === 'refund');
  const all: StrayAction[] = [...refunds, credit];
  const top = suggested.kind === 'credit' ? credit : (refunds[0] ?? credit);
  return all.map((action) => ({ action, label: action.kind === 'refund' ? 'Refund sender' : `Credit ${customerName(action.customerId)}`, primary: action === top }));
}

const LEAVES = new Set(['refund', 'payout']);

export const sandboxBalance = (deposits: readonly Deposit[], { assets }: Treasury): bigint =>
  deposits.filter((d) => assets.includes(d.asset) && !LEAVES.has(d.chain?.settled?.kind ?? '')).reduce((sum, d) => sum + d.amount, 0n);

const CENT = 100_000n;

const cents = (units: bigint): bigint => (units + CENT / 2n) / CENT;

const centsText = (count: bigint): string => formatRounded(count * CENT);

const CREDITED_KINDS = new Set(['credit', 'release']);

export function balanceBreakdown(deposits: readonly Deposit[], items: readonly DeskItem[], treasury: Treasury): string {
  const held = deposits.filter((d) => treasury.assets.includes(d.asset) && !LEAVES.has(d.chain?.settled?.kind ?? ''));
  const open = new Set(items.filter((i) => i.status === 'stray' && isOpenCard(i)).map((i) => i.deposit.txHash));
  const credited = new Set(items.filter((i) => i.status === 'paid' || CREDITED_KINDS.has(i.deposit.chain?.settled?.kind ?? '')).map((i) => i.deposit.txHash));
  const sum = (keep: (d: Deposit) => boolean): bigint => held.filter(keep).reduce((total, d) => total + d.amount, 0n);
  const openUnits = sum((d) => open.has(d.txHash));
  const otherUnits = sum((d) => !open.has(d.txHash) && !credited.has(d.txHash));
  const total = cents(sum(() => true));
  const openCents = cents(openUnits);
  const otherCents = otherUnits > 0n ? (cents(otherUnits) < total - openCents ? cents(otherUnits) : total - openCents) : 0n;
  const parts = [`${centsText(openCents)} open unmatched`, `${centsText(total - openCents - otherCents)} credited to customers`, ...(otherCents > 0n ? [`${centsText(otherCents)} other held funds`] : [])];
  return parts.join(', ');
}

export const balanceHtml = (units: bigint, breakdown = ''): string =>
  `<div class="kpi-h">Sandbox balance</div><div class="kpi-v">${formatRounded(units)}<small>USDC</small></div><div class="kpi-c">Test treasury, separate from the main treasury</div>${breakdown === '' ? '' : `<div class="kpi-c">${escapeHtml(breakdown)}</div>`}`;

const CREDITED_SHOWN = 3;

export function creditedHtml(items: readonly DeskItem[]): string {
  const paid = items.flatMap((i) => (i.status === 'paid' ? [i] : [])).sort((x, y) => y.deposit.ledgerTime - x.deposit.ledgerTime).slice(0, CREDITED_SHOWN);
  if (paid.length === 0) return '';
  const rows = paid.map(({ customerId, deposit }) => `<dt>Credited to ${customerName(customerId)}</dt><dd>${formatRounded(deposit.amount)} USDC, received ${when(deposit)} UTC</dd>`);
  return `<div class="det"><dl class="kv sec">${rows.join('')}</dl></div>`;
}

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

export function arrivedHtml(matches: readonly Match[], items: readonly DeskItem[], treasury: Treasury): { html: string; fresh: string[] } {
  const arrived = matches.flatMap(({ payment, deposit }) => (deposit === undefined ? [] : [{ payment, item: items.find((i) => i.deposit.txHash === deposit.txHash), tx: deposit.txHash }]));
  const held = arrived.some(({ item }) => item?.status === 'stray');
  const lines = arrived.map(({ payment, item }) => (item?.status === 'stray' ? `Held for review: ${escapeHtml(amountText(item, treasury))}. ${escapeHtml(reasonOf(item, treasury))}.` : `Credited to Customer ${escapeHtml(payment.customerId)}.`));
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

export const pendingHtml = ({ txHash, customerId, outcome }: PendingPayment, late = false): string => {
  const burn = `<a href="${escapeHtml(CHAINS['ethereum-sepolia'].explorer + txHash)}" target="_blank" rel="noreferrer noopener">${escapeHtml(shortId(txHash))}</a>`;
  const lands = outcome === 'paid' ? `It lands paid for Customer ${escapeHtml(customerId)}.` : 'It lands in Sandbox unmatched.';
  const text = late ? `Taking longer than usual. Check the transfer ${burn} on Ethereum Sepolia. ${lands}` : `Sent from Ethereum Sepolia: ${burn}. It arrives in about 5 minutes, at the next relayer run. ${lands}`;
  return `<div class="det pending" data-pending="${escapeHtml(txHash)}"><div class="det-h"><div><div class="amt">1.00<small>USDC</small></div><div class="muted">Customer ${escapeHtml(customerId)} (from the payment)</div></div><span class="badge info">${icon('clock')}${late ? 'Taking longer than usual' : 'In transit'}</span></div><div class="res info">${icon('info')}<span>${text}</span></div></div>`;
};

export type LegAnswer = { kind: 'received'; tx?: string } | { kind: 'foreign' } | { kind: 'unavailable' };

export interface RefundLeg {
  burn: string;
  sentAt: number;
  answer?: Exclude<LegAnswer, { kind: 'unavailable' }>;
  unavailable?: boolean;
}

const RECEIVE_HASH = /^0x[0-9a-f]{64}$/i;

export const legWaiting = (leg: RefundLeg, now: number): boolean => leg.answer === undefined && !isLate(leg, now);

export async function readRefundLeg(fetchFn: (url: string) => Promise<Response>, endpoint: string, burn: string): Promise<LegAnswer | undefined> {
  try {
    const response = await fetchFn(`${endpoint}?tx=${burn}`);
    if (response.status === 404 || response.status === 429) return undefined;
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
}

export function refundWatcher(deps: WatcherDeps): { legs: Map<string, RefundLeg>; watch: () => void; track: (card: string, burn: string, sentAt: number) => void } {
  const legs = new Map<string, RefundLeg>();
  const watch = pollWhile(
    () => shouldPoll(deps.pending(), legs.values(), deps.now()),
    async () => {
      if (deps.pending().some((p) => !isLate(p, deps.now()))) await deps.refresh();
      await Promise.all([...legs.values()].filter((leg) => legWaiting(leg, deps.now())).map(async (leg) => {
        const answer = await readRefundLeg(deps.fetchFn, deps.endpoint, leg.burn);
        leg.unavailable = answer?.kind === 'unavailable';
        if (answer !== undefined && answer.kind !== 'unavailable') leg.answer = answer;
      }));
      deps.render();
    },
    deps.wait,
    deps.render,
  );
  return { legs, watch, track: (card, burn, sentAt) => { legs.set(card, { burn, sentAt }); watch(); } };
}

type Track = (card: string, burn: string, sentAt: number) => void;

const RECENT_LEGS = 2;

export function trackSettledRefunds(cards: readonly StrayItem[], legs: ReadonlyMap<string, RefundLeg>, signedAt: ReadonlyMap<string, number>, track: Track, now: number, pinned: ReadonlyMap<string, unknown>): void {
  const refunds = cards.filter(({ deposit }) => deposit.chain?.settled?.kind === 'refund');
  const recent = new Set(refunds.filter(({ deposit }) => (deposit.chain?.settled?.at ?? -Infinity) > now - GIVE_UP_S).slice(0, RECENT_LEGS).map((c) => c.deposit.txHash));
  for (const { deposit } of refunds) {
    const settled = deposit.chain?.settled;
    if (settled === undefined || legs.has(deposit.txHash)) continue;
    if (pinned.has(deposit.txHash) || signedAt.has(deposit.txHash) || recent.has(deposit.txHash)) track(deposit.txHash, settled.txHash, signedAt.get(deposit.txHash) ?? settled.at ?? now);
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
  if (answer === undefined && leg.unavailable === true) return [burned, [`Received on ${name}`, 'Receipt status unavailable']];
  if (answer?.kind === 'foreign') return [burned, ['Refund receive', 'The relayer did not complete it, because the transfer does not match one payment to the refunded sender for this amount.']];
  if (answer?.kind === 'received') return [burned, [`Received on ${name}`, answer.tx !== undefined && chain !== undefined ? link(CHAINS[chain].explorer + answer.tx, shortId(answer.tx)) : 'Received']];
  return [burned, [`Received on ${name}`, isLate(leg, now) ? 'Taking longer than usual' : `Arriving on ${name}, usually within 5 minutes`]];
}

export interface PanelUi {
  chosen?: ReadonlyMap<string, string>;
  trials?: ReadonlyMap<string, string>;
  fresh?: boolean;
}

function pickedChoice(item: StrayItem, chosen: ReadonlyMap<string, string> = new Map()): ReturnType<typeof sandboxChoices>[number] | undefined {
  const choices = sandboxChoices(item);
  return choices.find((c) => keyOf(c.action) === chosen.get(item.deposit.txHash)) ?? choices.find((c) => c.primary);
}

function resolvedLine(item: StrayItem, treasury: Treasury): string | undefined {
  const done = item.deposit.chain?.settled;
  if (done === undefined) return undefined;
  const link = `<a href="${STELLAR_EXPLORER}${escapeHtml(done.txHash)}" target="_blank" rel="noreferrer noopener">View transaction</a>`;
  const what = done.kind === 'refund' ? `Refund sent. ${escapeHtml(amountText(item, treasury))} sent to ${escapeHtml(shortId(item.deposit.sender))}.` : `Credit booked${done.customerId === undefined ? '' : ` to ${customerName(BigInt(done.customerId))}`}. ${escapeHtml(amountText(item, treasury))}.`;
  return `${what} ${link}`;
}

function openCard(item: StrayItem, treasury: Treasury, register: (action: StrayAction) => string, result: string | undefined, busy: boolean, ui: PanelUi): string {
  const choices = sandboxChoices(item);
  const picked = pickedChoice(item, ui.chosen);
  const off = busy ? ' disabled' : '';
  const options = choices.map(({ action, label }) => `<button type="button" aria-pressed="${String(picked !== undefined && keyOf(picked.action) === keyOf(action))}" data-pick="${escapeHtml(item.deposit.txHash)}" data-key="${escapeHtml(keyOf(action))}"${off}>${escapeHtml(label)}</button>`).join('');
  const noun = picked?.action.kind ?? 'decision';
  const check = picked === undefined ? ' disabled' : ` data-try="${register(picked.action)}"${off}`;
  const approve = picked === undefined ? ' disabled' : ` data-sandbox="${register(picked.action)}"${off}`;
  const { label, tone, glyph } = statusOf(item);
  const tx = escapeHtml(item.deposit.txHash);
  return `<div class="det${ui.fresh ? ' fresh' : ''}"><div class="det-h"><div>${amountBlock(item, treasury)}<div class="muted" style="margin-top:4px">${escapeHtml(reasonOf(item, treasury))}</div><div style="margin-top:8px"><span class="badge ${tone}">${icon(glyph)}${label}</span></div></div><div class="actcol"><div class="acts"><button type="button" class="btn chk"${check}>Check ${noun}</button><button type="button" class="btn primary"${approve}>Approve ${noun}</button></div><div class="hint">${IRREVERSIBLE}</div></div></div>${kvBlock(item)}
<div class="opt" role="group" aria-label="Decision">${options}</div>
<div class="trial" data-tx="${tx}" aria-live="polite">${ui.trials?.get(item.deposit.txHash) ?? ''}</div><div class="res" data-tx="${tx}" aria-live="polite">${result ?? ''}</div>
<details class="dt"><summary>${icon('chev')}Details</summary>${reasonSentence(item)}${ownersBlock(item, [], new Set())}</details></div>`;
}

export function sandboxPanel(item: StrayItem, treasury: Treasury, register: (action: StrayAction) => string, results: ReadonlyMap<string, string> = new Map(), settled = false, busy = false, leg?: RefundLeg, now = 0, ui: PanelUi = {}): string {
  const result = results.get(item.deposit.txHash);
  const done = settled || item.deposit.chain?.settled !== undefined;
  if (!done) return sandboxChoices(item).length === 0 && result === undefined ? '' : openCard(item, treasury, register, result, busy, ui);
  const line = resolvedLine(item, treasury) ?? result;
  const res = `<div class="res${resolvedLine(item, treasury) === undefined ? '' : ' ok'}" data-tx="${escapeHtml(item.deposit.txHash)}" aria-live="polite">${line ?? ''}</div>`;
  const rows: [string, string][] = [['Amount', `<b>${escapeHtml(amountText(item, treasury))}</b>`], ...(item.deposit.chain?.settled === undefined ? [] : [['Resolution', resolution(item)] as [string, string]]), ['Customer', escapeHtml(customerOf(item.deposit))], ...(item.deposit.chain?.settled === undefined ? [] : [['Resolved', item.deposit.chain.settled.at === undefined ? 'Not recorded on chain' : `${when({ ledgerTime: item.deposit.chain.settled.at })} UTC`] as [string, string]]), ['Received', `${when(item.deposit)} UTC`], ...(leg ? legRows(item, leg, now) : [])];
  return `<div class="det${ui.fresh ? ' fresh' : ''}">${res}<dl class="kv sec">${rows.map(([k, v]) => `<dt>${k}</dt><dd>${v}</dd>`).join('')}</dl></div>`;
}
