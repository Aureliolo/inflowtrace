import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { REASONS } from '../recovery/types.ts';
import { CASES_PER_REASON, SEED, generate } from './ranking-cases.ts';
import { evaluate, renderBaseline, renderDecisionTable, renderTable } from './ranking-eval.ts';

const doc = readFileSync(new URL('../../docs/ranking-eval.md', import.meta.url), 'utf8');

describe('ranking evaluation cases', () => {
  const { cases } = generate();

  it('has at least 200 cases covering every reason with and without an owner', () => {
    expect(cases.length).toBeGreaterThanOrEqual(200);
    for (const reason of Object.keys(REASONS)) {
      const of = cases.filter((c) => c.reason === reason);
      expect(of).toHaveLength(CASES_PER_REASON);
      expect(of.some((c) => c.owner === null)).toBe(true);
      expect(of.some((c) => c.owner !== null)).toBe(true);
    }
  });

  it('is the same for the same seed and different for another', () => {
    expect(renderTable(evaluate(generate(SEED)))).toBe(renderTable(evaluate()));
    expect(renderTable(evaluate(generate(SEED + 1)))).not.toBe(renderTable(evaluate()));
  }, 30_000);
});

describe('ranking evaluation numbers', () => {
  const all = evaluate().get('ALL');

  it('reproduce the seeded run exactly', () => {
    expect(all).toMatchObject({
      cases: 216,
      owned: 162,
      top1: 91,
      top3: 104,
      silent: 25,
      correct: 54,
      wrongCredit: 2,
      review: 140,
      missed: 20,
    });
  });

  it('are the tables in docs/ranking-eval.md, the decision table first', () => {
    const tallies = evaluate();
    expect(doc).toContain(renderDecisionTable(tallies));
    expect(doc).toContain(renderTable(tallies));
    expect(doc.indexOf(renderDecisionTable(tallies))).toBeLessThan(doc.indexOf(renderTable(tallies)));
  });

  it('shows the refund-every-deposit baseline beside the desk', () => {
    const line = renderBaseline(evaluate());
    expect(line).toContain('right in 54 of 216 cases and would refund 162');
    expect(doc).toContain(line);
  });

  it('leads the doc with the safety result', () => {
    expect(doc.split('\n')[2]).toContain('2 credited a wrong owner and 20 were refunds although an owner existed');
    expect(all?.wrongCredit).toBe(2);
    expect(all?.missed).toBe(20);
  });

  it('credit the wrong customer in under 2% of cases and decide every case one way', () => {
    expect(all && all.correct + all.wrongCredit + all.review + all.missed).toBe(all?.cases);
    expect(all?.wrongCredit).toBeLessThan(0.02 * (all?.cases ?? 0));
  });

  it('beat a refund-only baseline, which never names an owner, and each rule alone', () => {
    expect(all?.top1).toBeGreaterThan(0);
    for (const alone of Object.values(all?.alone ?? {})) expect(all?.top3).toBeGreaterThan(alone.top3);
  });
});
