import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const readme = readFileSync(new URL('../README.md', import.meta.url), 'utf8');

describe('README', () => {
  it('links the pay page with a customer id and an amount', () => {
    const links = readme.match(/https:\/\/inflowtrace\.pages\.dev\/pay\.html\S*/gu) ?? [];
    expect(links.length).toBeGreaterThan(0);
    for (const link of links) {
      expect(link).toMatch(/\?id=\d+&amount=\d+/u);
    }
  });

  it('does not pin the live desk paid-arrival count', () => {
    expect(readme).not.toMatch(/shows \d+ paid arrivals/u);
  });
});
