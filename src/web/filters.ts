import { escapeHtml } from '../demo/page.ts';
import { icon } from './icons.ts';

export type Picks = Record<string, string>;

export const idQuery = (needle: string): string | undefined =>
  /^\d+$/.test(needle) ? String(BigInt(needle)) : undefined;

export interface Facet<T> {
  id: string;
  label: string;
  options: readonly (readonly [value: string, text: string])[];
  matches: (row: T, value: string, now: number) => boolean;
}

const DAY = 86_400;
const USDC = 10_000_000n;

const DATES: readonly (readonly [string, string, number])[] = [
  ['day', 'Last 24 hours', DAY],
  ['week', 'Last 7 days', 7 * DAY],
  ['month', 'Last 30 days', 30 * DAY],
];

const AMOUNTS: readonly (readonly [string, string, (units: bigint) => boolean])[] = [
  ['small', 'Under 1 USDC', (units) => units < USDC],
  ['mid', '1 to 10 USDC', (units) => units >= USDC && units <= 10n * USDC],
  ['large', 'Over 10 USDC', (units) => units > 10n * USDC],
];

export const dateFacet = <T>(time: (row: T) => number): Facet<T> => ({
  id: 'date',
  label: 'Date',
  options: DATES.map(([value, text]) => [value, text]),
  matches: (row, value, now) => time(row) >= now - (DATES.find(([id]) => id === value)?.[2] ?? 0),
});

export const amountFacet = <T>(amount: (row: T) => bigint): Facet<T> => ({
  id: 'amount',
  label: 'Amount',
  options: AMOUNTS.map(([value, text]) => [value, text]),
  matches: (row, value) => AMOUNTS.find(([id]) => id === value)?.[2](amount(row)) ?? false,
});

export const searchChipHtml = (query: string): string => {
  const text = query.trim();
  return text === ''
    ? ''
    : `<div class="chips"><div class="fchip" data-on="true"><span class="fname">Search</span>${escapeHtml(text)}` +
        `<button type="button" class="fclear" data-clear-search aria-label="Clear search">${icon('x')}</button></div>` +
        `</div>`;
};

export const applyFacets = <T>(rows: readonly T[], facets: readonly Facet<T>[], picks: Picks, now: number): T[] =>
  rows.filter((row) => facets.every((facet) => !picks[facet.id] || facet.matches(row, picks[facet.id] ?? '', now)));

export const chipsHtml = <T>(facets: readonly Facet<T>[], picks: Picks): string =>
  `<div class="chips" role="group" aria-label="Filters">${facets
    .map((facet) => {
      const picked = picks[facet.id] ?? '';
      const options = facet.options.map(
        ([value, text]) =>
          `<option value="${escapeHtml(value)}"${value === picked ? ' selected' : ''}>${escapeHtml(text)}</option>`,
      );
      const on = picked !== '';
      const name = on ? `<span class="fname">${facet.label}</span>` : icon('plus');
      const clear = on
        ? `<button type="button" class="fclear" data-clear="${facet.id}" aria-label="Clear ${facet.label.toLowerCase()} filter">${icon('x')}</button>`
        : '';
      return (
        `<div class="fchip" data-on="${String(on)}"><label>${name}` +
        `<select data-facet="${facet.id}" aria-label="Filter by ${facet.label.toLowerCase()}"><option value="">` +
        `${facet.label}</option>${options.join('')}</select></label>${clear}</div>`
      );
    })
    .join('')}</div>`;
