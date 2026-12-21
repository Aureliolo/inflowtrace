import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const read = (path: string): string => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');

describe('docs match the recorded deployments', () => {
  const record = read('data/deployments.json');
  const readme = read('README.md');

  it('records a deposit factory on every source chain the docs offer addresses on', () => {
    for (const name of ['arbitrum', 'op', 'avalanche']) {
      expect(record).toContain(`${name}DepositFactory`);
    }
    expect(readme).toContain('each of the five EVM testnets');
    expect(readme).not.toContain('wallet burn');
  });

  it('has no stale two-chain wording', () => {
    for (const stale of ['reaches two EVM chains', 'Ethereum and Base onto', 'on both networks', 'Ethereum Sepolia or Base Sepolia goes']) {
      expect(readme).not.toContain(stale);
    }
  });
});
