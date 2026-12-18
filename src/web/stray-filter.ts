export interface StrayFilter {
  query: string;
  kinds: ReadonlySet<string>;
}

export const strayMatches = (text: string, kind: string, { query, kinds }: StrayFilter): boolean =>
  (kinds.size === 0 || kinds.has(kind)) && text.toLowerCase().includes(query.trim().toLowerCase());

export const KIND_CHIPS = [
  ['refund', 'Refund'],
  ['credit', 'Credit'],
  ['review', 'Needs review'],
  ['hold', 'Held'],
  ['payout', 'Paid out'],
] as const;
