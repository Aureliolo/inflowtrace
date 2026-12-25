import { icon, type IconName } from './icons.ts';

const RELEASED_HINT = 'Matched by hand to the customer, then sent out of the treasury.';

export const badge = (tone: string, glyph: IconName, label: string, hint = ''): string =>
  `<span class="badge ${tone}"${hint === '' ? '' : ` title="${hint}"`}>${icon(glyph)}${label}</span>`;

export const SETTLED_BADGES = {
  'Paid out': badge('out', 'up', 'Paid out'),
  Matched: badge('ok', 'check', 'Matched'),
  Credited: badge('ok', 'user', 'Matched by hand'),
  Refunded: badge('ret', 'return', 'Refunded'),
  Released: badge('out', 'up', 'Released', RELEASED_HINT),
} as const;
