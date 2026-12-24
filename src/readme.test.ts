import { readFileSync, readdirSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const read = (path: string): string => readFileSync(new URL(path, import.meta.url), 'utf8');
const readme = read('../README.md');

const prose = (text: string): string => text.replace(/`[^`]*`|\]\([^)]*\)|https?:\/\/\S+/gu, '');

describe('docs/reference.md', () => {
  it('names only options some command reads', () => {
    const dirs = [
      'recovery',
      'refund',
      'relayer',
      'watch',
      'scan',
      'deposit',
      'ttl',
      'deploy',
      'demo',
      'burn',
      'guard',
      'memos',
    ];
    const code = [
      read('./cli.ts'),
      ...dirs.flatMap((dir) =>
        readdirSync(new URL(`./${dir}/`, import.meta.url))
          .filter((name) => name.endsWith('.ts') && !name.endsWith('.test.ts'))
          .map((name) => read(`./${dir}/${name}`)),
      ),
    ].join('\n');
    const flags = new Set(read('../docs/reference.md').match(/(?<=\s|`)--[a-z][a-z-]*/gu) ?? []);
    expect(flags.size).toBeGreaterThan(5);
    for (const flag of flags) {
      expect(code, flag).toContain(flag.slice(2));
    }
    expect(flags.has('--stray')).toBe(false);
  });
});

describe('webhook events', () => {
  it('are all listed in the README and the reference', () => {
    const types = new Set(
      [...read('./webhook/events.ts').matchAll(/'((?:unmatched_)?deposit\.[a-z_]+)'|unmatched\('([a-z]+)'/gu)].map(
        ([, type, unmatched]) => type ?? `unmatched_deposit.${unmatched ?? ''}`,
      ),
    );
    expect(types.size).toBe(6);
    const listed = readme.split('\n').find((line) => line.includes('The events are')) ?? '';
    for (const type of types) {
      expect(listed).toContain(`\`${type}\``);
      expect(read('../docs/reference.md')).toContain(`| \`${type}\` |`);
    }
  });
});

describe('README', () => {
  it('links the demo video as a file in the repo', () => {
    expect(readme).toContain('](docs/inflowtrace-demo.mp4)');
    expect(readme).not.toMatch(/\]\(https:\/\/inflowtrace\.pages\.dev\/inflowtrace-demo\.mp4\)\n\n!\[/u);
  });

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
    const windows = /'ethereum-sepolia': (\d+)n,\s*'base-sepolia': (\d+)n/u.exec(read('./worker/relayer.ts'));
    expect(windows).not.toBeNull();
    const [, ethereum = '', base = ''] = windows ?? [];
    expect(readme).toContain(`last ${ethereum} blocks of Ethereum Sepolia`);
    expect(readme).toContain(`last ${Number(base).toLocaleString('en-US')} blocks of Base Sepolia`);
  });

  it('says what OrbitKit checks before the burn and what it does not', () => {
    const row = readme.split('\n').find((line) => line.startsWith('| [OrbitKit]')) ?? '';
    expect(row).toContain(
      'Before the burn it checks the trustline or the vault and router, and the fee, not the caller or customer ID',
    );
    expect(readme.length).toBeLessThan(30_000);
  });

  it('claims no uniqueness the comparison table does not support', () => {
    expect(readme).not.toMatch(/Four things only/u);
    expect(readme).not.toMatch(/things only this entry does/u);
    expect(readme).toMatch(/Two things this entry adds to what the entries in/u);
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

describe('attack check claims', () => {
  it('names Rust tests that exist for what the live check cannot show', () => {
    const paragraph = readme.split('\n').find((line) => line.includes('npm run attack')) ?? '';
    const tests = read('../contracts/treasury/src/test/pq.rs');
    for (const name of [
      'a_listed_post_quantum_key_refunds_with_a_signature',
      'a_signature_for_another_deposit_amount_or_customer_is_refused',
      'a_signature_for_another_contract_is_refused',
    ]) {
      expect(paragraph).toContain(name);
      expect(tests).toContain(`fn ${name}(`);
    }
  });
});

describe('attack check advice', () => {
  it('says how to make a Test mode deposit when none is open', () => {
    const paragraph = readme.split('\n').find((line) => line.includes('npm run attack')) ?? '';
    expect(paragraph).toContain('press "Send test payment" on https://inflowtrace.pages.dev');
    expect(paragraph).not.toContain('few minutes');
  });
});

describe('README shape', () => {
  it('opens with what it is and puts the comparison after How it works', () => {
    expect(readme.indexOf('## How it compares')).toBeGreaterThan(readme.indexOf('## How it works'));
    expect(readme.slice(0, readme.indexOf('## What it does'))).not.toMatch(/compar/iu);
  });

  it('ends with Credits that name Circle CCTP V2 and Soroban', () => {
    const credits = readme.slice(readme.indexOf('## Credits'));
    expect(readme.indexOf('## Credits')).toBeGreaterThan(readme.indexOf('## Licence'));
    expect(credits).toContain('Circle CCTP V2');
    expect(credits).toContain('Soroban');
  });

  it('cites a deposit-address transfer that docs/deployment.md records', () => {
    const cited =
      /sepolia\.etherscan\.io\/tx\/(0x[0-9a-f]{64})/u.exec(readme.slice(readme.indexOf('## Deposit addresses')))?.[1] ??
      '';
    expect(read('../docs/deployment.md')).toContain(cited);
  });

  it('does not call the demo business a merchant on the pay page line', () => {
    const line = readme.split('\n').find((l) => l.includes('Pay page:')) ?? '';
    expect(line).toContain('Northwind Supply');
    expect(line).not.toMatch(/merchant/i);
  });

  it('names the pay page merchant, and the buttons it names exist on the desk', () => {
    expect(readme).toContain('Northwind Supply');
    for (const label of ['Check', 'Approve']) expect(read('./web/stray-rows.ts')).toContain(`>${label} ` + '${noun}<');
  });
});

describe('install scripts', () => {
  it('lists every package whose install script npm runs in allowScripts', () => {
    const { allowScripts } = JSON.parse(read('../package.json')) as { allowScripts: Record<string, boolean> };
    expect(allowScripts).toEqual({ esbuild: true, workerd: true });
  });
});

describe('README quality and comparison', () => {
  it('shows the gate badge and a Quality section', () => {
    expect(readme).toContain('actions/workflows/gate.yml/badge.svg');
    expect(readme).toContain('## Quality');
  });

  it('compares against named public repositories and says where the others lead', () => {
    for (const name of ['Landfall', 'Wharf', 'Waybill', 'Counterfoil', 'Doorbell', 'OrbitKit', 'Rillo'])
      expect(readme).toContain(`[${name}](https://github.com/`);
    expect(readme).toContain('lead on refund routes');
  });

  it('names the buyer, the issued pay link and the ranking figures from the evaluation', () => {
    const market = read('../docs/market.md');
    expect(readme).toContain('credits many customers from one Stellar account');
    expect(market.split('\n')[2]).toContain('credits many customers from one Stellar account');
    expect(readme).not.toContain('pay.html?id=7');
    expect(readme).toContain('pay.html?id=43&amount=2');
    expect(readme).toContain('the true owner is in the top three in 64% of owner cases (first in 56%)');
    expect(readme).toContain(
      'decided 77 itself, 55 correctly, 2 wrong credits and 20 refunds where an owner existed, and sent 139 to a person',
    );
  });

  it('says what a production key setup would split', () => {
    expect(readme).toMatch(/multisig account that is not in the approver set/u);
  });
});

describe('docs', () => {
  const names = [
    '../README.md',
    '../AGENTS.md',
    ...readdirSync(new URL('../docs/', import.meta.url))
      .filter((n) => n.endsWith('.md'))
      .map((n) => `../docs/${n}`),
  ];

  it.each(names)('%s calls an arrival with no valid customer unmatched, never a stray, outside code', (name) => {
    expect(prose(read(name))).not.toMatch(/\bstrays?\b/iu);
  });

  it('keeps runtime data out of docs', () => {
    expect(readdirSync(new URL('../docs/', import.meta.url)).filter((n) => n.endsWith('.json'))).toEqual([]);
  });

  it('asks Renovate for Conventional Commits and vulnerability alerts', () => {
    const config = JSON.parse(read('../renovate.json')) as {
      extends: string[];
      vulnerabilityAlerts: { enabled: boolean };
    };
    expect(config.extends).toContain(':semanticCommits');
    expect(config.vulnerabilityAlerts.enabled).toBe(true);
  });
});
