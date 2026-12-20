import { classify } from '../recovery/classify.ts';
import { treasury } from '../recovery/fixtures.ts';
import { SCORE, rankCandidates } from '../recovery/rank.ts';
import type { Candidate } from '../recovery/rank.ts';
import { REASONS } from '../recovery/types.ts';
import type { Reason } from '../recovery/types.ts';
import { generate } from './ranking-cases.ts';
import type { EvalCase, World } from './ranking-cases.ts';

const TOP = 3;
const RULES = Object.keys(SCORE) as (keyof typeof SCORE)[];

export interface Tally {
  cases: number;
  owned: number;
  top1: number;
  top3: number;
  silent: number;
  alone: Record<keyof typeof SCORE, { top1: number; top3: number }>;
}

const empty = (): Tally => ({ cases: 0, owned: 0, top1: 0, top3: 0, silent: 0, alone: Object.fromEntries(RULES.map((r) => [r, { top1: 0, top3: 0 }])) as Tally['alone'] });

const hit = (ranked: readonly Candidate[], owner: bigint, k: number): number => (ranked.slice(0, k).some((c) => c.customerId === owner) ? 1 : 0);
const byId = (a: Candidate, b: Candidate): number => (a.customerId < b.customerId ? -1 : a.customerId > b.customerId ? 1 : 0);

function score(tally: Tally, test: EvalCase, world: World): void {
  const result = classify(test.deposit, world.customers, treasury);
  if (result.status !== 'exception') throw new Error('every generated case is an unmatched deposit');
  const ranked = rankCandidates(result, world.customers, world.history);
  tally.cases += 1;
  if (test.owner === null) {
    tally.silent += ranked.length === 0 ? 1 : 0;
    return;
  }
  tally.owned += 1;
  tally.top1 += hit(ranked, test.owner, 1);
  tally.top3 += hit(ranked, test.owner, TOP);
  for (const rule of RULES) {
    const alone = ranked.filter((c) => c.kinds.includes(rule)).sort(byId);
    const cell = tally.alone[rule];
    cell.top1 += hit(alone, test.owner, 1);
    cell.top3 += hit(alone, test.owner, TOP);
  }
}

export function evaluate(world: World = generate()): Map<Reason | 'ALL', Tally> {
  const tallies = new Map<Reason | 'ALL', Tally>([...(Object.keys(REASONS) as Reason[]), 'ALL' as const].map((r) => [r, empty()]));
  for (const test of world.cases) {
    for (const key of [test.reason, 'ALL' as const]) {
      const tally = tallies.get(key);
      if (tally) score(tally, test, world);
    }
  }
  return tallies;
}

const pct = (n: number, of: number): string => (of === 0 ? '-' : String(Math.round((100 * n) / of)));

export function renderTable(tallies: ReadonlyMap<Reason | 'ALL', Tally>): string {
  const head = ['Reason', 'Cases (owner/none)', 'Ranking top-1 %', 'Ranking top-3 %', 'Silent when no owner %', 'Refund only top-1 %', ...RULES.map((r) => `${r} alone top-1/top-3 %`)];
  const rows = [...tallies].map(([reason, t]) => [
    reason === 'ALL' ? 'All reasons' : reason,
    `${String(t.cases)} (${String(t.owned)}/${String(t.cases - t.owned)})`,
    pct(t.top1, t.owned),
    pct(t.top3, t.owned),
    pct(t.silent, t.cases - t.owned),
    '0',
    ...RULES.map((r) => `${pct(t.alone[r].top1, t.owned)}/${pct(t.alone[r].top3, t.owned)}`),
  ]);
  return [head, head.map(() => '---'), ...rows].map((row) => `| ${row.join(' | ')} |`).join('\n');
}
