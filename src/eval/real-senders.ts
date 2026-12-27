import { historyOf, ownerOf } from '../memos/owner.ts';
import { classify } from '../recovery/classify.ts';
import { account, deposit, treasury } from '../recovery/fixtures.ts';
import { suggest } from '../recovery/policy.ts';
import { rankCandidates, type PastDeposit } from '../recovery/rank.ts';
import { STEADY_FROM } from '../recovery/steady.ts';
import type { Customer } from '../recovery/types.ts';

const PERIODS = ['2 to 15 December', '16 to 19 December', '20 to 22 December', '23 December'] as const;
const BUSIEST = 8;
const MEMOS_KEPT = 2;

interface Count {
  right: number;
  wrong: number;
}

interface Period {
  deposits: number;
  today: Count;
  desk: Count;
  lastMemo: Count & { silent: number };
  likely: Count;
  possible: Count;
}

export interface SenderResult {
  periods: Period[];
  senders: number;
  busiest: number;
  betweenListed: Count;
  missedBy: Map<string, number>;
}

const emptyPeriod = (): Period => ({
  deposits: 0,
  today: { right: 0, wrong: 0 },
  desk: { right: 0, wrong: 0 },
  lastMemo: { right: 0, wrong: 0, silent: 0 },
  likely: { right: 0, wrong: 0 },
  possible: { right: 0, wrong: 0 },
});

interface Sender {
  readonly address: string;
  readonly first: bigint[];
  readonly memos: Map<bigint, number>;
  readonly history: PastDeposit[];
  last: bigint | undefined;
}

function credited(sender: Sender, owner: bigint, history: readonly PastDeposit[]): bigint | undefined {
  const customers = [...new Set([owner, ...sender.first])].map((id): Customer => ({
    id,
    label: String(id),
    knownSenders: [],
    usualAmounts: [],
    openInvoices: [],
  }));
  const stray = deposit({ sender: sender.address, sourceChain: 'stellar', destination: account });
  const exception = classify(stray, customers, treasury);
  if (exception.status !== 'exception') throw new Error('a deposit with no memo is unmatched');
  const choice = suggest(exception, rankCandidates(exception, customers, history));
  return choice.kind === 'credit' ? choice.customerId : undefined;
}

function mark(count: Count, got: bigint | undefined, owner: bigint): void {
  if (got !== undefined) count[got === owner ? 'right' : 'wrong'] += 1;
}

export function measure(sample: string): SenderResult {
  const periods = PERIODS.map(emptyPeriod);
  const listed = new Set([...sample.matchAll(/^@ (\S+)/gm)].map((found) => found[1]));
  const credits = new Map<string, number>();
  const betweenListed = { right: 0, wrong: 0 };
  const missedBy = new Map<string, number>();
  let name = '';
  for (const line of sample.split(/\r?\n/)) {
    if (line === '' || line.startsWith('#')) continue;
    if (line.startsWith('@')) {
      name = line.split(' ').slice(2).join(' ');
      continue;
    }
    const space = line.indexOf(' ');
    const address = line.slice(0, space);
    const sender: Sender = { address, first: [], memos: new Map(), history: [], last: undefined };
    const seenByPage = historyOf();
    let transactions = 0;
    for (const [at, entries] of line
      .slice(space + 1)
      .split('|')
      .entries()) {
      const period = periods[at - 1];
      for (const entry of entries.split(' ').filter(Boolean)) {
        const [, memo = '', more = '0', times = '1'] = /^(\d+)(?:\+(\d+))?(?:\*(\d+))?$/.exec(entry) ?? [];
        const owner = BigInt(memo);
        for (let n = 0; n < Number(times); n += 1) {
          const txHash = `${sender.address}-${String(transactions++)}`;
          if (period) {
            const deposits = 1 + Number(more);
            const desk = credited(sender, owner, sender.history);
            const today = credited(
              sender,
              owner,
              sender.history.map((h) => ({ ...h, txHash })),
            );
            const page = ownerOf(seenByPage);
            const named = page.owner === undefined ? undefined : BigInt(page.owner);
            for (let i = 0; i < deposits; i += 1) {
              period.deposits += 1;
              if (page.answer === 'likely' || page.answer === 'possible') mark(period[page.answer], named, owner);
              mark(period.desk, desk, owner);
              mark(period.today, today, owner);
              if (sender.last === undefined) period.lastMemo.silent += 1;
              else mark(period.lastMemo, sender.last, owner);
              if (desk === undefined) continue;
              const key = `${name} ${sender.address}`;
              credits.set(key, (credits.get(key) ?? 0) + 1);
              if (listed.has(sender.address)) mark(betweenListed, desk, owner);
              if (desk !== owner) missedBy.set(key, (missedBy.get(key) ?? 0) + 1);
            }
          }
          const seen = sender.memos.get(owner) ?? 0;
          if (seen === 0 && sender.first.length < MEMOS_KEPT) sender.first.push(owner);
          if (sender.first.includes(owner) && seen < STEADY_FROM)
            sender.history.push({ sender: sender.address, customerId: owner, txHash });
          sender.memos.set(owner, seen + 1);
          sender.last = owner;
          seenByPage.transactions.add(txHash);
          seenByPage.memos.add(memo);
        }
      }
    }
  }
  const counts = [...credits.values()].sort((a, b) => b - a);
  return {
    periods,
    senders: counts.length,
    busiest: counts.slice(0, BUSIEST).reduce((sum, n) => sum + n, 0),
    betweenListed,
    missedBy,
  };
}

const pair = ({ right, wrong }: Count): string => `${String(right)} right, ${String(wrong)} wrong`;

export function renderPeriods({ periods }: SenderResult): string {
  const head = [
    'Deposits of',
    'Checked',
    'Before the steady sender rule',
    'Steady sender rule',
    "The sender's last memo",
  ];
  const rows = periods.map((p, i) => [
    PERIODS[i] ?? '',
    String(p.deposits),
    pair(p.today),
    pair(p.desk),
    pair(p.lastMemo),
  ]);
  return [head, head.map(() => '---'), ...rows].map((row) => `| ${row.join(' | ')} |`).join('\n');
}

export function renderClasses({ periods }: SenderResult): string {
  const first = periods[0] ?? emptyPeriod();
  const rows = (['likely', 'possible'] as const).map((answer) => {
    const { right, wrong } = first[answer];
    return [
      `${answer[0]?.toUpperCase() ?? ''}${answer.slice(1)} owner`,
      String(right + wrong),
      String(right),
      String(wrong),
    ];
  });
  const head = [`Named as, ${PERIODS[0]}`, 'Deposits named', 'Right', 'Wrong'];
  return [head, head.map(() => '---'), ...rows].map((row) => `| ${row.join(' | ')} |`).join('\n');
}

export function renderNotes({ periods, senders, busiest, betweenListed, missedBy }: SenderResult): string {
  const credits = periods.reduce((sum, p) => sum + p.desk.right + p.desk.wrong, 0);
  const wrong = [...missedBy.values()].reduce((sum, n) => sum + n, 0);
  const most = Math.max(0, ...missedBy.values());
  return [
    `The credits came from ${String(senders)} senders. The ${String(BUSIEST)} busiest gave ${String(busiest)} of the ${String(credits)}.`,
    `Payments from one listed account to another gave ${String(betweenListed.right + betweenListed.wrong)} of the credits, ${pair(betweenListed)}.`,
    `The ${String(wrong)} wrong credits came from ${String(missedBy.size)} senders, at most ${String(most)} from one.`,
  ].join('\n');
}
