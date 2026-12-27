import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { measure, renderClasses, renderNotes, renderPeriods } from './real-senders.ts';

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
      likely: { right: 1, wrong: 1 },
      possible: { right: 3, wrong: 0 },
    });
  });

  it('names the likely and the possible owner of the same deposits by the rule of the memos page', () => {
    const result = measure(read('real-senders.txt'));
    expect(result.periods[0]).toMatchObject({
      deposits: 57848,
      likely: { right: 3745, wrong: 30 },
      possible: { right: 2286, wrong: 788 },
    });
    expect(doc).toContain(renderClasses(result));
  });

  it('gives the tables and figures in docs/ranking-eval.md', () => {
    const result = measure(read('real-senders.txt'));
    expect(doc).toContain(renderPeriods(result));
    for (const line of renderNotes(result).split('\n')) expect(doc).toContain(line);
    expect(result.periods.slice(2).map((p) => p.desk)).toEqual([
      { right: 807, wrong: 2 },
      { right: 305, wrong: 1 },
    ]);
  });
});
