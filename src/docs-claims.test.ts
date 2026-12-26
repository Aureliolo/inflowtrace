import { readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { CHAINS } from './burn/chains.ts';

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
    for (const stale of [
      'reaches two EVM chains',
      'Ethereum and Base onto',
      'on both networks',
      'Ethereum Sepolia or Base Sepolia goes',
      'burn on Ethereum or Base',
      'does the same on both',
    ]) {
      expect(readme).not.toContain(stale);
    }
  });
});

describe('docs agree with each other and the code', () => {
  it('names the five EVM chains in reference.md and the deploy help', () => {
    const chains = Object.keys(CHAINS);
    expect(chains).toHaveLength(5);
    const help = /--network <([^>]+)> +Where to deploy/u.exec(read('src/cli.ts'))?.[1];
    expect(help?.split('|')).toEqual(chains);
    const row = /deploy-factory \[--network <([^>]+)>/u.exec(read('docs/reference.md'))?.[1];
    expect(row?.split('\\|')).toEqual(chains);
    expect(read('docs/reference.md')).not.toContain('both chains');
    expect(read('src/cli.ts')).not.toContain('whose only approver');
  });

  it('counts the treasury rules and the Worker routes as listed', () => {
    const invariants = read('docs/invariants.md');
    const last = Math.max(...[...invariants.matchAll(/^- T(\d+) /gmu)].map((m) => Number(m[1])));
    expect(invariants).toContain(`T1 to T${String(last)} are the treasury's`);
    const threats = read('docs/threat-model.md');
    const served = [
      ...new Set(
        readdirSync(new URL('../src/worker/', import.meta.url))
          .filter((f) => f.endsWith('.ts') && !f.endsWith('.test.ts'))
          .flatMap((f) =>
            [...read(`src/worker/${f}`).matchAll(/const \w+_PATH = '(\/[\w-]+)'/gu)].map((m) => m[1] ?? ''),
          ),
      ),
    ];
    const words = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight'];
    expect(threats).toContain(`${words[served.length] ?? ''} public routes`);
    const listed = threats.slice(threats.indexOf('\nPublic routes.'), threats.indexOf('\nState.'));
    for (const route of served) expect(listed).toContain(route);
  });

  it('says what a new pair does to the deposit addresses', () => {
    const threats = read('docs/threat-model.md');
    expect(threats).toContain("every customer's EVM deposit address changes");
    expect(threats).toContain('it goes to the old receiver');
  });

  it('points the README threat-model links at headings that exist', () => {
    const threats = read('docs/threat-model.md');
    const slugs = [...threats.matchAll(/^#+ (.+)$/gmu)].map((m) =>
      (m[1] ?? '')
        .toLowerCase()
        .replaceAll(/[^\w\s-]/gu, '')
        .replaceAll(' ', '-'),
    );
    const linked = [...read('README.md').matchAll(/docs\/threat-model\.md#([\w-]+)/gu)].map((m) => m[1] ?? '');
    expect(linked.length).toBeGreaterThan(0);
    for (const slug of linked) expect(slugs).toContain(slug);
    expect(threats).not.toContain('and nowhere else');
  });

  it('points the secret scan allowlist at files that exist', () => {
    const paths = [...read('.betterleaks.toml').matchAll(/\(\?:\^\|\/\)([\w./\\-]+?)\$?`/gu)].map(
      (m) => m[1]?.replaceAll('\\', '') ?? '',
    );
    expect(paths).toContain('data/deployments.json');
    for (const path of paths.filter((p) => p.endsWith('.json') || p.endsWith('.ts')))
      expect(() => read(path), path).not.toThrow();
  });

  it('has a How to run heading and compares the four closest CCTP entries', () => {
    expect(read('README.md')).toContain('\n## How to run and test\n');
    const comparison = read('docs/comparison.md');
    for (const name of ['ClearRail', 'Grubstake', 'Tallyrail', 'Scrub'])
      expect(comparison).toContain(`[${name}](https://github.com/`);
  });
});
