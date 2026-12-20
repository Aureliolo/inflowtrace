import { readFileSync, readdirSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const read = (path: string): string => readFileSync(new URL(path, import.meta.url), 'utf8');
const readme = read('../README.md');

const prose = (text: string): string => text.replace(/`[^`]*`|\]\([^)]*\)|https?:\/\/\S+|stray-desk\.png/gu, '');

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

  it('states the relayer read window of each chain as the Worker sets it', () => {
    const windows = /'ethereum-sepolia': (\d+)n, 'base-sepolia': (\d+)n/u.exec(read('./worker/relayer.ts'));
    expect(windows).not.toBeNull();
    const [, ethereum = '', base = ''] = windows ?? [];
    expect(readme).toContain(`last ${ethereum} blocks of Ethereum Sepolia`);
    expect(readme).toContain(`last ${Number(base).toLocaleString('en-US')} blocks of Base Sepolia`);
  });

  it('claims only the two unique features its comparison table supports', () => {
    expect(readme).not.toMatch(/Four things only/u);
    expect(readme).toMatch(/Two things only this entry does/u);
  });

  it('keeps the secret scan allowlist on the sandbox approver data file', () => {
    const config = read('../.betterleaks.toml');
    expect(config).toContain('data/sandbox-approver');
    expect(config).not.toContain('docs/sandbox-approver');
  });

  it('names the Rust tooling the gate needs', () => {
    for (const need of ['rustfmt', 'clippy', 'wasm32v1-none', 'cargo-shear']) expect(readme).toContain(need);
  });

  it('puts the books-agree line on Home and promises no wait inside a short time', () => {
    expect(readme).toMatch(/Open Home\. The treasury balance says the books agree/u);
    expect(readme).not.toMatch(/in three minutes/u);
  });
});

describe('README quality and comparison', () => {
  it('shows the gate badge and a Quality section', () => {
    expect(readme).toContain('actions/workflows/gate.yml/badge.svg');
    expect(readme).toContain('## Quality');
  });

  it('compares against named public repositories and says where the others lead', () => {
    for (const name of ['Landfall', 'Wharf', 'Waybill', 'Counterfoil', 'Doorbell', 'OrbitKit', 'Rillo']) expect(readme).toContain(`[${name}](https://github.com/`);
    expect(readme).toContain('lead on refund routes');
  });

  it('says what a production key setup would split', () => {
    expect(readme).toMatch(/multisig account that is not in the approver set/u);
  });
});

describe('docs', () => {
  const names = ['../README.md', '../AGENTS.md', ...readdirSync(new URL('../docs/', import.meta.url)).filter((n) => n.endsWith('.md')).map((n) => `../docs/${n}`)];

  it.each(names)('%s calls an arrival with no valid customer unmatched, never a stray, outside code', (name) => {
    expect(prose(read(name))).not.toMatch(/\bstrays?\b/iu);
  });

  it('keeps runtime data out of docs', () => {
    expect(readdirSync(new URL('../docs/', import.meta.url)).filter((n) => n.endsWith('.json'))).toEqual(['deployments.json']);
  });

  it('asks Renovate for Conventional Commits and vulnerability alerts', () => {
    const config = JSON.parse(read('../renovate.json')) as { extends: string[]; vulnerabilityAlerts: { enabled: boolean } };
    expect(config.extends).toContain(':semanticPrefixFixDepsChoreOthers');
    expect(config.vulnerabilityAlerts.enabled).toBe(true);
  });
});
