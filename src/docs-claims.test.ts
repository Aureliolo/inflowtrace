import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const read = (path: string): string => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');

describe('docs match the recorded deployments', () => {
  const record = read('data/deployments.json');
  const readme = read('README.md');

  it('claims deposit addresses only where a factory is recorded', () => {
    for (const name of ['arbitrum', 'op', 'avalanche']) {
      expect(record).not.toContain(`${name}DepositFactory`);
    }
    expect(readme).toContain('wallet burns only');
    expect(read('docs/reference.md')).toContain('take a wallet burn only');
  });

  it('has no stale two-chain wording', () => {
    for (const stale of ['reaches two EVM chains', 'Ethereum and Base onto', 'on both networks', 'Ethereum Sepolia or Base Sepolia goes']) {
      expect(readme).not.toContain(stale);
    }
  });
});
