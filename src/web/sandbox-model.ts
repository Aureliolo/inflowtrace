import type { DeskItem } from '../demo/demo.ts';
import { escapeHtml, type StrayItem } from '../demo/page.ts';
import { chainLabel, formatRounded } from '../recovery/format.ts';
import type { Deposit, Treasury } from '../recovery/types.ts';
import type { RpcFetch } from '../scan/rpc.ts';
import { actionsOf, outcomeHtml, type Outcome, type StrayAction } from './actions.ts';
import type { WebConfig } from './config.ts';
import { icon } from './icons.ts';
import { shortId } from './shared.ts';
import { loadDesk, type DeskView, type Signed } from './desk-model.ts';
import { CHAINS, STELLAR_EXPLORER, chainOfDomain } from '../burn/chains.ts';
import { IRREVERSIBLE, amountBlock, amountText, customerName, customerOf, decided, kvBlock, ownersBlock, reasonOf, reasonSentence, resolution, statusOf } from './stray-rows.ts';

const FALLBACK_CUSTOMER = 43n;

export const MAX_OPEN_STRAYS = 2;

export const SANDBOX_FULL = 'The sandbox already has two open unmatched deposits, so it cannot take another. Settle one of them first.';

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

export const isOpenStray = (item: DeskItem): item is StrayItem => item.status === 'stray' && item.deposit.chain?.settled === undefined;

export async function openSandboxStrays(fetchFn: RpcFetch, config: WebConfig, signed?: Signed): Promise<{ view: DeskView; strays: StrayItem[]; config: WebConfig } | undefined> {
  const sandbox = sandboxConfig(config);
  if (!sandbox) return undefined;
  const view = await loadDesk(fetchFn, sandbox, undefined, signed);
  return { view, strays: view.items.filter(isOpenStray), config: sandbox };
}

export type Pins = Map<string, 'settled' | 'failed'>;

export function sandboxCards(previous: readonly StrayItem[], items: readonly DeskItem[], pinned: ReadonlyMap<string, unknown>): StrayItem[] {
  const read = new Map(items.filter((i): i is StrayItem => i.status === 'stray').map((i) => [i.deposit.txHash, i]));
  const kept = previous.flatMap((old) => {
    const fresh = read.get(old.deposit.txHash);
    return pinned.has(old.deposit.txHash) || (fresh && isOpenStray(fresh)) ? [fresh ?? old] : [];
  });
  const known = new Set(kept.map((i) => i.deposit.txHash));
  return [...kept, ...[...read.values()].filter((i) => isOpenStray(i) && !known.has(i.deposit.txHash))];
}

export function pinAfterSettle(cards: readonly StrayItem[], pinned: Pins, tx: string, outcome: Outcome): StrayItem[] {
  if (!outcome.ok && outcome.signed === undefined) return [...cards];
  const kept = cards.filter((c) => !pinned.has(c.deposit.txHash));
  pinned.clear();
  pinned.set(tx, outcome.ok ? 'settled' : 'failed');
  return kept;
}

function unpinFailed(cards: readonly StrayItem[], pinned: Pins): void {
  for (const card of cards) if (isOpenStray(card) && pinned.get(card.deposit.txHash) === 'failed') pinned.delete(card.deposit.txHash);
}

export function readCards(previous: readonly StrayItem[], items: readonly DeskItem[], pinned: Pins): StrayItem[] {
  const cards = sandboxCards(previous, items, pinned);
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

export const balanceHtml = (units: bigint): string =>
  `<div class="kpi-h">Sandbox balance</div><div class="kpi-v">${formatRounded(units)}<small>USDC</small></div><div class="kpi-c">Test treasury, separate from the main treasury</div>`;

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

export const stillPending = (pending: readonly PendingPayment[], deposits: readonly Deposit[]): PendingPayment[] => {
  const free = deposits.filter((d) => d.sourceChain === CHAINS['ethereum-sepolia'].domain);
  return pending.filter((p) => {
    const at = free.findIndex((d) => d.hookCustomerId === BigInt(p.customerId) && d.ledgerTime >= p.sentAt - CLOCK_SLACK_S);
    if (at < 0) return true;
    free.splice(at, 1);
    return false;
  });
};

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

export type LegAnswer = { kind: 'received'; tx?: string } | { kind: 'foreign' };

export interface RefundLeg {
  burn: string;
  sentAt: number;
  answer?: LegAnswer;
}

const RECEIVE_HASH = /^0x[0-9a-f]{64}$/i;

export const legWaiting = (leg: RefundLeg, now: number): boolean => leg.answer === undefined && !isLate(leg, now);

export async function readRefundLeg(fetchFn: (url: string) => Promise<Response>, endpoint: string, burn: string): Promise<LegAnswer | undefined> {
  try {
    const response = await fetchFn(`${endpoint}?tx=${burn}`);
    if (!response.ok) return undefined;
    const body = (await response.json()) as { chain?: unknown; receiveTx?: unknown; foreign?: unknown } | null;
    if (body?.foreign === true) return { kind: 'foreign' };
    if (typeof body?.receiveTx === 'string' && RECEIVE_HASH.test(body.receiveTx)) return { kind: 'received', tx: body.receiveTx };
    return typeof body?.chain === 'string' && Object.hasOwn(CHAINS, body.chain) ? { kind: 'received' } : undefined;
  } catch {
    return undefined;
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
        if (answer !== undefined) leg.answer = answer;
      }));
      deps.render();
    },
    deps.wait,
    deps.render,
  );
  return { legs, watch, track: (card, burn, sentAt) => { legs.set(card, { burn, sentAt }); watch(); } };
}

type Track = (card: string, burn: string, sentAt: number) => void;

export function trackSettledRefunds(cards: readonly StrayItem[], legs: ReadonlyMap<string, RefundLeg>, signedAt: ReadonlyMap<string, number>, track: Track, now: number): void {
  for (const { deposit } of cards) if (deposit.chain?.settled?.kind === 'refund' && !legs.has(deposit.txHash)) track(deposit.txHash, deposit.chain.settled.txHash, signedAt.get(deposit.txHash) ?? now);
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
  if (answer?.kind === 'foreign') return [burned, ['Refund receive', 'The relayer did not complete it, because the transfer does not match one payment to the refunded sender for this amount.']];
  if (answer?.kind === 'received') return [burned, [`Received on ${name}`, answer.tx !== undefined && chain !== undefined ? link(CHAINS[chain].explorer + answer.tx, shortId(answer.tx)) : 'Received']];
  return [burned, [`Received on ${name}`, isLate(leg, now) ? 'Taking longer than usual' : `Arriving on ${name}, usually within 5 minutes`]];
}

export function sandboxPanel(item: StrayItem, treasury: Treasury, register: (action: StrayAction) => string, results: ReadonlyMap<string, string> = new Map(), settled = false, busy = false, leg?: RefundLeg, now = 0): string {
  const buttons = (settled ? [] : sandboxChoices(item)).map(({ action, label, primary }) => `<button type="button" class="btn${primary ? ' primary' : ''}" data-sandbox="${register(action)}"${busy ? ' disabled' : ''}>${escapeHtml(label)}</button>`);
  const result = results.get(item.deposit.txHash);
  if (!buttons.length && result === undefined) return '';
  const res = `<div class="res" data-tx="${escapeHtml(item.deposit.txHash)}" aria-live="polite">${result ?? ''}</div>`;
  if (buttons.length) {
    const { label, tone, glyph } = statusOf(item);
    return `<div class="det"><div class="det-h"><div>${amountBlock(item, treasury)}<div class="muted" style="margin-top:4px">${escapeHtml(reasonOf(item, treasury))}</div><div style="margin-top:8px"><span class="badge ${tone}">${icon(glyph)}${label}</span></div></div><div class="actcol"><div class="acts">${buttons.join('')}</div><div class="hint">${IRREVERSIBLE}</div></div></div>${reasonSentence(item)}${res}${ownersBlock(item, [], new Set())}${kvBlock(item)}</div>`;
  }
  const rows: [string, string][] = [['Amount', `<b>${escapeHtml(amountText(item, treasury))}</b>`], ...(item.deposit.chain?.settled === undefined ? [] : [['Resolution', resolution(item)] as [string, string]]), ['Customer', escapeHtml(customerOf(item.deposit))], ...(leg ? legRows(item, leg, now) : [])];
  return `<div class="det">${res}<dl class="kv sec">${rows.map(([k, v]) => `<dt>${k}</dt><dd>${v}</dd>`).join('')}</dl></div>`;
}