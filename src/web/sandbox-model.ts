import type { DeskItem } from '../demo/demo.ts';
import { escapeHtml, when, type StrayItem } from '../demo/page.ts';
import { short } from '../recovery/format.ts';
import type { RpcFetch } from '../scan/rpc.ts';
import { actionsOf, outcomeHtml, type Outcome, type StrayAction } from './actions.ts';
import type { WebConfig } from './config.ts';
import { loadDesk, type DeskView, type Signed } from './desk-model.ts';

const FALLBACK_CUSTOMER = 43n;

export const MAX_OPEN_STRAYS = 2;

export const SANDBOX_FULL = 'The sandbox already has two open strays, so it cannot take another. Settle one of them first.';

export const SANDBOX_SLOT = '<div id="test-payment-slot"></div>';

export const EMPTY_SANDBOX = 'No open sandbox stray right now. A new one arrives within about an hour.';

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

export function sandboxResult(action: StrayAction, outcome: Outcome, { customers }: WebConfig): string {
  const who = action.kind === 'credit' ? `${customers.find((c) => c.id === action.customerId)?.label ?? 'customer'} (id ${String(action.customerId)})` : '';
  return outcomeHtml(outcome, action.kind === 'refund' ? 'Refunded to the payer.' : `Credited to ${who}.`);
}

export function sandboxChoices(item: StrayItem, { customers }: WebConfig): { action: StrayAction; label: string }[] {
  const actions = actionsOf(item);
  if (actions.length === 0) return [];
  const credit = actions.find((a) => a.kind === 'credit') ?? { kind: 'credit', customerId: FALLBACK_CUSTOMER };
  const who = customers.find((c) => c.id === credit.customerId)?.label ?? 'customer';
  const refund = actions.filter((a) => a.kind === 'refund').map((action) => ({ action, label: 'Settle for real: refund' }));
  return [...refund, { action: credit, label: `Settle for real: credit ${who} (id ${String(credit.customerId)})` }];
}

export function sandboxPanel(item: StrayItem, config: WebConfig, register: (action: StrayAction) => string, results: ReadonlyMap<string, string> = new Map(), settled = false, busy = false): string {
  const buttons = (settled ? [] : sandboxChoices(item, config)).map(({ action, label }) => `<button type="button" class="btn primary" data-sandbox="${register(action)}"${busy ? ' disabled' : ''}>${escapeHtml(label)}</button>`);
  const result = results.get(item.deposit.txHash);
  if (!buttons.length && result === undefined) return '';
  const arrived = when(item.deposit);
  return `<p class="note">Arrived ${arrived ? `${arrived} UTC. ` : ''}Deposit <span class="hash" title="${escapeHtml(item.deposit.txHash)}">${escapeHtml(short(item.deposit.txHash))}</span></p>${buttons.length ? `<p class="actions">${buttons.join(' ')}</p>` : ''}<p class="res" data-tx="${escapeHtml(item.deposit.txHash)}" aria-live="polite">${result ?? ''}</p>`;
}
