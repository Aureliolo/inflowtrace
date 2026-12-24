import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { measure, renderNotes, renderPeriods } from './real-senders.ts';

const read = (name: string): string => readFileSync(new URL(`../../docs/${name}`, import.meta.url), 'utf8');
const doc = read('ranking-eval.md');

describe('steady sender measurement on real deposits', () => {
  it('counts a sender from its fifth transaction, one history entry per transaction', () => {
    const result = measure('@ GA Desk\nGB 1*3|1+2 1 2|||\n');
    expect(result.periods[0]).toEqual({
      deposits: 5,
      today: { right: 0, wrong: 0 },
      desk: { right: 1, wrong: 1 },
      lastMemo: { right: 4, wrong: 1, silent: 0 },
    });
  });

  it('gives the tables and figures in docs/ranking-eval.md', () => {
    const result = measure(read('real-senders.txt'));
    expect(doc).toContain(renderPeriods(result));
    for (const line of renderNotes(result).split('\n')) expect(doc).toContain(line);
    expect(result.periods.slice(2).map((p) => p.desk)).toEqual([
      { right: 807, wrong: 2 },
      { right: 305, wrong: 1 },
    ]);
  }, 60_000);
});
