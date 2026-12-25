import { icon, type IconName } from './icons.ts';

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

export type RefundState = 'Refunded' | 'Refund on its way' | 'Refund sent';

export const refundBadge = (state: RefundState): string =>
  state === 'Refunded'
    ? SETTLED_BADGES.Refunded
    : state === 'Refund sent'
      ? badge('ret', 'return', state)
      : badge('info', 'clock', state);
