import { describe, expect, it } from 'vitest';
import { joinList } from './format.ts';

describe('joinList', () => {
  it.each([
    [[], ''],
    [['A'], 'A'],
    [['A', 'B'], 'A and B'],
    [['A', 'B', 'C'], 'A, B and C'],
  ] as const)('joins %j as a plain list', (items, text) => {
    expect(joinList(items)).toBe(text);
  });
});
