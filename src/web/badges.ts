import { icon } from './icons.ts';

const badge = (tone: string, glyph: 'check' | 'return', label: string): string => `<span class="badge ${tone}">${icon(glyph)}${label}</span>`;

export const SETTLED_BADGES = {
  'Paid out': badge('info', 'check', 'Paid out'),
  Credited: badge('ok', 'check', 'Credited'),
  Refunded: badge('info', 'return', 'Refunded'),
} as const;
