import { icon, type IconName } from './icons.ts';
import type { RefundLeg } from './sandbox-model.ts';

const RELEASED_HINT = 'Matched to the customer, then sent out of the treasury.';

export const badge = (tone: string, glyph: IconName, label: string, hint = ''): string =>
  `<span class="badge ${tone}"${hint === '' ? '' : ` title="${hint}"`}>${icon(glyph)}${label}</span>`;

export const SETTLED_BADGES = {
  'Paid out': badge('out', 'up', 'Paid out'),
  Matched: badge('ok', 'check', 'Matched'),
  'Matched by hand': badge('ok', 'user', 'Matched by hand'),
  Refunded: badge('ret', 'return', 'Refunded'),
  Released: badge('out', 'up', 'Released', RELEASED_HINT),
} as const;

export const REFUND_SENT = badge('ret', 'return', 'Refund sent');

export type RefundState = 'Refunded' | 'Refund sent';

const UNREAD_REFUND_S = 60 * 60;

export function refundState(
  leg: Pick<RefundLeg, 'answer' | 'unarrived'> | undefined,
  sentAt: number | undefined,
  now: number,
): RefundState {
  if (leg?.answer !== undefined) return leg.answer.kind === 'received' ? 'Refunded' : 'Refund sent';
  const old = sentAt !== undefined && now - sentAt > UNREAD_REFUND_S;
  return old && leg?.unarrived !== true ? 'Refunded' : 'Refund sent';
}

export const refundBadge = (state: RefundState): string =>
  state === 'Refunded' ? SETTLED_BADGES.Refunded : REFUND_SENT;
