import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { resolvedCsv } from './web/payments.ts';
import { TRIES } from './web/try-attack.ts';
import { MAX_OPEN_STRAYS, TEST_INVOICE_UNITS, TEST_LARGE_UNITS } from './web/sandbox-model.ts';
import { config } from './web/testing.ts';
import { REFUND_WINDOW_LEDGERS } from './worker/routes.ts';

const read = (path: string): string => readFileSync(new URL(path, import.meta.url), 'utf8');
const readme = read('../README.md');
const comparison = read('../docs/comparison.md');
const reference = read('../docs/reference.md');
const webhooks = read('../docs/webhooks.md');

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
    // --allow-git belongs to npm, not to a command.
    const flags = new Set(
      read('../docs/reference.md')
        .replaceAll('--allow-git=root', '')
        .match(/(?<=\s|`)--[a-z][a-z-]*/gu) ?? [],
    );
    expect(flags.size).toBeGreaterThan(5);
    for (const flag of flags) {
      expect(code, flag).toContain(flag.slice(2));
    }
    expect(flags.has('--stray')).toBe(false);
  });
});

describe('webhook events', () => {
  it('are all listed in the webhooks guide and the reference', () => {
    const types = new Set(
      [...read('./webhook/events.ts').matchAll(/'((?:unmatched_)?deposit\.[a-z_]+)'|unmatched\('([a-z]+)'/gu)].map(
        ([, type, unmatched]) => type ?? `unmatched_deposit.${unmatched ?? ''}`,
      ),
    );
    expect(types.size).toBe(6);
    const listed = webhooks.split('\n').find((line) => line.includes('The events are')) ?? '';
    for (const type of types) {
      expect(listed).toContain(`\`${type}\``);
      expect(read('../docs/reference.md')).toContain(`| \`${type}\` |`);
    }
  });
});

describe('README', () => {
  it('links the demo video as a file in the repo', () => {
    expect(readme).toContain('](docs/inflowtrace-demo.mp4)');
    expect(readme).not.toMatch(/\]\(https:\/\/inflowtrace\.paradisia\.ch\/inflowtrace-demo\.mp4\)\n\n!\[/u);
  });

  it('links the pay page with a customer id and an amount', () => {
    const links = readme.match(/https:\/\/inflowtrace\.paradisia\.ch\/pay\.html\S*/gu) ?? [];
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
    const row = comparison.split('\n').find((line) => line.startsWith('| [OrbitKit]')) ?? '';
    expect(row).toContain(
      'Before the burn it checks the trustline or the vault and router, and the fee, not the caller or customer ID',
    );
    expect(readme.length).toBeLessThan(30_000);
  });

  it('claims no uniqueness the comparison table does not support', () => {
    for (const text of [readme, comparison]) {
      expect(text).not.toMatch(/Four things only/u);
      expect(text).not.toMatch(/things only this entry does/u);
    }
    expect(comparison).toMatch(/Two things this entry adds to what the entries in/u);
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
    expect(readme).toMatch(/Open Home\. The treasury balance says "Matches the balance held on Stellar\."/u);
    expect(readme).not.toMatch(/in three minutes/u);
  });
});

describe('approval limits', () => {
  it('says when two approvers are needed and no longer that none ever is', () => {
    const limit = /each with a limit of ([\d.]+) USDC/u.exec(read('../docs/invariants.md'))?.[1] ?? '';
    const [small, large] = [TEST_INVOICE_UNITS, TEST_LARGE_UNITS].map((units) => (Number(units) / 1e6).toFixed(2));
    expect(Number(small)).toBeLessThan(Number(limit));
    expect(Number(large)).toBeGreaterThan(Number(limit));
    expect(readme).not.toMatch(/No decision needs two approvers|does not require two approvers/u);
    expect(readme).toContain(`since ${String(small)} is under the ${limit} USDC limit`);
    expect(readme).toContain(`Send ${String(large)} USDC, which needs two approvers`);
    expect(reference).toContain('## Approval limits');
    expect(reference).toContain(`at ${limit} USDC each`);
  });
});

describe('attack check claims', () => {
  it('names Rust tests that exist for what the live check cannot show', () => {
    const paragraph = reference.split('\n').find((line) => line.startsWith('`npm run attack`')) ?? '';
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
    const paragraph = reference.split('\n').find((line) => line.startsWith('`npm run attack`')) ?? '';
    expect(paragraph).toContain('press "Send test payment" on https://inflowtrace.paradisia.ch');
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
      /sepolia\.etherscan\.io\/tx\/(0x[0-9a-f]{64})/u.exec(
        reference.slice(reference.indexOf('## Deposit addresses')),
      )?.[1] ?? '';
    expect(cited).not.toBe('');
    expect(read('../docs/deployment.md')).toContain(cited);
  });

  it('does not call the demo business a merchant on the pay page line', () => {
    const line = readme.split('\n').find((l) => l.includes('Pay page:')) ?? '';
    expect(line).toContain('Northwind Supply');
    expect(line).not.toMatch(/merchant/i);
  });

  it('names the pay page merchant, and the buttons it names exist on the desk', () => {
    expect(readme).toContain('Northwind Supply');
    expect(read('./web/decision-card.ts')).toContain('`Approve ${nounOf(');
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
    expect(readme).toMatch(/^### Quality$/mu);
  });

  it('compares against named public repositories and says where the others lead', () => {
    for (const name of ['Landfall', 'Wharf', 'Waybill', 'Counterfoil', 'Doorbell', 'OrbitKit', 'Rillo'])
      expect(comparison).toContain(`[${name}](https://github.com/`);
    expect(comparison).toContain('lead on refund routes');
    expect(comparison).toContain('back to Ethereum Sepolia or Base Sepolia');
  });

  it('names the buyer, the issued pay link and the ranking figures from the evaluation', () => {
    const market = read('../docs/market.md');
    expect(readme).toContain('credits many customers from one Stellar account');
    expect(market.split('\n')[2]).toContain('credits many customers from one Stellar account');
    expect(readme).not.toContain('pay.html?id=7');
    expect(readme).toContain('pay.html?id=43&amount=2');
    expect(readme).toContain('the true owner is in the top three in 64% of owner cases (first in 56%)');
    expect(readme).toContain(
      'suggested an answer for 76: 54 were right, 2 credited the wrong customer and 20 were refunds where an owner existed. It left 140 to a person',
    );
  });

  it('says what a production key setup would split', () => {
    expect(readme).toMatch(/multisig account that is not in the approver set/u);
  });
});

describe('README at a glance', () => {
  it('stays under 18,000 bytes', () => {
    expect(Buffer.byteLength(readme)).toBeLessThan(18_000);
  });

  it('keeps its sections in reading order', () => {
    const headings = [...readme.matchAll(/^## (.+)$/gmu)].map((m) => m[1]);
    expect(headings).toEqual([
      'The problem',
      'Three links, two minutes',
      'What you can check',
      'What it does',
      'Add it to your stack',
      'How to run and test',
      'How it works',
      'What the contract enforces',
      'How well the suggestions work',
      'How it compares',
      'What is not covered',
      'How AI was used',
      'Licence',
      'Credits',
    ]);
  });

  it('states the missing memo week as docs/market.md records it, with its limits', () => {
    const market = read('../docs/market.md');
    for (const figure of ['25,886', '20,424 USDC', '122,340 XLM']) {
      expect(readme).toContain(figure);
      expect(market).toContain(figure);
    }
    for (const limit of ['114 had no memo', '28 of the 114 come from one sender', 'Only 4 have a likely owner'])
      expect(readme).toContain(limit);
  });

  it('lists every muxed delivery docs/market.md counts, with the address cut short', () => {
    const market = read('../docs/market.md');
    const rows = read('../docs/muxed-arrivals.csv').trim().split('\n').slice(1);
    expect(market).toContain(`${String(rows.length)} carried a muxed address`);
    expect(market).toContain('(muxed-arrivals.csv)');
    for (const row of rows)
      expect(row).toMatch(
        /,M[A-Z2-7]{5}\.{3}[A-Z2-7]{4},\d+,https:\/\/stellar\.expert\/explorer\/public\/tx\/[0-9a-f]{64}$/u,
      );
  });

  it('states the returned deposits as docs/returned-deposits.csv lists them', () => {
    const market = read('../docs/market.md');
    const rows = read('../docs/returned-deposits.csv')
      .trim()
      .split('\n')
      .slice(1)
      .map((line) => {
        const [, asset = '', amount = '', , , hours = '', memo = ''] = line.split(',');
        return { asset, amount: Number(amount), hours: Number(hours), memo };
      });
    const sum = (asset: string): string =>
      rows
        .reduce((total, row) => total + (row.asset === asset ? row.amount : 0), 0)
        .toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    const hours = rows.map((row) => row.hours).sort((a, b) => a - b);
    const middle = (hours.length - 1) / 2;
    const median = ((hours[Math.floor(middle)] ?? 0) + (hours[Math.ceil(middle)] ?? 0)) / 2;
    const absent = rows.filter((row) => row.memo === 'absent').length;
    for (const figure of [
      `${String(rows.length)} came back`,
      `${String(absent)} had no memo and ${String(rows.length - absent)} had`,
      `${sum('USDC')} USDC and ${sum('XLM')} XLM`,
      `median time to come back was ${median.toFixed(1)} hours and the longest ${String(hours.at(-1))} hours`,
      `${String(hours.filter((h) => h > 24).length)} took more than a day`,
    ])
      expect(market).toContain(figure);
    expect(readme).toContain(`at least ${String(rows.length)} came back`);
    expect(readme).toContain(`after a median ${median.toFixed(0)} hours`);
  });

  it('says the admin alone can take every booked deposit', () => {
    expect(readme).toContain('The admin alone can take every booked deposit');
    expect(readme).toContain('list its own approver');
  });

  it('names the open unmatched limit the code sets', () => {
    expect(MAX_OPEN_STRAYS).toBe(5);
    expect(readme).toContain('Five open unmatched deposits at most');
  });

  it('leads the ranking figures with what refunding everything would do', () => {
    expect(readme.indexOf('162 wrong refunds')).toBeGreaterThan(0);
    expect(readme.indexOf('162 wrong refunds')).toBeLessThan(readme.indexOf('suggested an answer for 76'));
  });

  it('points at the stranded transfers', () => {
    expect(readme).toContain('[USDC stranded on Stellar mainnet](docs/stranded-usdc.md)');
  });

  it('links only pages of the site that the repo builds', () => {
    const build = read('../vite.config.ts');
    const pages = [...readme.matchAll(/https:\/\/inflowtrace\.paradisia\.ch\/([\w-]+\.html)/gu)].map((m) =>
      String(m[1]),
    );
    expect(pages.length).toBeGreaterThan(0);
    expect(pages).toContain('deposit.html');
    for (const page of pages) {
      expect(build, page).toContain(`'src/web/${page}'`);
      expect(existsSync(new URL(`./web/${page}`, import.meta.url)), page).toBe(true);
    }
  });

  it('links the threat model itself, not only a section of it', () => {
    expect(readme).toContain('](docs/threat-model.md)');
  });

  it('says what the owner figures leave out and what the desk cannot settle', () => {
    expect(readme).toContain('10 have a possible owner and 100 have none');
    expect(read('../docs/real-deposits.md')).toContain('So this is not a blind test');
    expect(readme).toContain('at most it names a likely owner');
    expect(readme).toContain('names the wrong issued customer counts as paid');
  });

  it('leads with the wrong-digit return and the count, and says they are plain payments', () => {
    const problem = readme.slice(readme.indexOf('## The problem'), readme.indexOf('## Three links'));
    for (const sentence of [
      '3992454321',
      '399245431',
      '34 h 35 min',
      'an account the StellarExpert directory lists as Binance',
      '20654beaae4e3592fa8c5fa86c5f89e734ab24c34c1fb0f752e9140b46a00e54',
      '7f0210362e79eb29421e775b8cef7e977bbe36c7fd9e60834a29b3b2e6686e28',
      '12 more held text where that ID belongs.',
      'These are plain Stellar payments.',
    ])
      expect(problem).toContain(sentence);
    expect(readme).toContain('at most it names a likely owner and checks a refund');
    expect(readme).not.toContain('dearest');
  });

  it('links the webhook check instead of repeating it', () => {
    expect(webhooks).toContain('function verify');
    expect(readme).not.toContain('function verify');
  });

  it('links each page it moved detail to', () => {
    for (const doc of ['comparison', 'webhooks', 'guard']) expect(readme).toContain(`](docs/${doc}.md)`);
  });
});

describe('docs/comparison.md', () => {
  it('lists Countersign and Titian, and Landfall with its mainnet payments', () => {
    for (const name of ['Countersign', 'Titian']) expect(comparison).toContain(`| [${name}](https://github.com/`);
    const landfall = comparison.split('\n').find((line) => line.startsWith('| [Landfall]')) ?? '';
    expect(landfall).toContain('CCTP V2 from Base mainnet and');
    expect(landfall).toContain('signed webhooks');
    expect(comparison).not.toContain('source chains and');
  });
});

describe('docs pictures', () => {
  it('keeps no picture the README does not show', () => {
    const pictures = readdirSync(new URL('../docs/', import.meta.url)).filter((n) => n.endsWith('.png'));
    for (const picture of pictures) expect(readme).toContain(`(docs/${picture})`);
  });
});

describe('the Try to break it panel and the Resolved export', () => {
  const threats = read('../docs/threat-model.md');

  it('are described in the reference and the threat model', () => {
    for (const text of [reference, threats]) {
      expect(text).toContain('Try to break it');
      expect(text).toContain('Resolved');
      const count = ['zero', 'one', 'two', 'three', 'four', 'five'][TRIES.length];
      expect(count).toBeDefined();
      expect(text).toContain(`${String(count)} attacks`);
    }
  });

  it('gives the look-back window of a refund in hours', () => {
    expect(reference).toContain(
      `look-back window (about ${String(Math.round((REFUND_WINDOW_LEDGERS * 5) / 3600))} hours)`,
    );
  });

  it('lists every column of the Resolved export', () => {
    const [header = ''] = resolvedCsv([], config.treasury, [], [], [], 0).split('\n');
    const columns = [...header.matchAll(/"([^"]*)"|([^,]+)/gu)].map((m) => m[1] ?? m[2] ?? '');
    expect(columns.length).toBeGreaterThan(20);
    for (const column of columns) expect(reference).toContain(column);
  });
});

describe('docs/webhooks.md', () => {
  it('says how long an event can be delivered, also after a pause', () => {
    expect(webhooks).toContain('6 to 7 hours');
    expect(webhooks).toContain('about 6 more hours');
  });

  it('names every event the Worker sends and shows where it came from', () => {
    const events = read('./webhook/events.ts');
    for (const sent of ["'deposit.credited'", "'deposit.released'", "'unmatched_deposit.received'"])
      expect(events).toContain(sent);
    expect(events).toContain('`unmatched_deposit.${type}`');
    for (const type of ['deposit.credited', 'deposit.released']) expect(webhooks).toContain(`\`${type}\``);
    for (const type of ['received', 'refunded', 'credited'])
      expect(webhooks).toContain(`\`unmatched_deposit.${type}\``);
    expect(webhooks).toMatch(/"treasury": "[^"]+", "network": "testnet"/u);
  });
});

describe('the docs match what the code does', () => {
  const threats = read('../docs/threat-model.md');
  const pkg = read('../package.json');

  it.each([
    'turn on Post-quantum key and approve.',
    'npx --allow-git=root github:Aureliolo/inflowtrace memos <address> --from <date> --to <date>',
    'cannot settle an unmatched deposit',
    'Only the admin can `release`',
    'commit `956f6a3`',
    'Stylelint',
    'axe-core accessibility audit',
  ])('has %s in the README', (sentence) => {
    expect(readme).toContain(sentence);
  });

  it('names the Test mode limits the code sets', () => {
    const constant = (path: string, name: string): number =>
      Number(new RegExp(`const ${name} = ([\\d_]+)`, 'u').exec(read(path))?.[1]?.replaceAll('_', ''));
    const daily = String(constant('./worker/settle.ts', 'SETTLE_DAILY'));
    const minute = /"SETTLE_LIMIT".*"limit": (\d+), "period": 60 /u.exec(read('../wrangler.jsonc'))?.[1] ?? '';
    expect(readme).toContain(`Each internet connection can approve ${daily} times a day in Test mode.`);
    expect(reference).toContain(`within ${minute} calls a minute and ${daily} settlements a UTC day`);
    expect(threats).toContain(`\`SETTLE_LIMIT\` (${minute} a minute)`);
    expect(threats).toContain(`at most ${daily} approvals a UTC day, reset at 00:00 UTC`);

    const day = String(constant('./worker/refill.ts', 'DAY_LIMIT'));
    const visitor = ['zero', 'one', 'two', 'three'][constant('./worker/send-lock.ts', 'VISITOR_DAILY')];
    const gap = String((constant('./worker/refill.ts', 'GAP_BLOCKS') * 12) / 60);
    expect(readme).toContain(
      `${day} test payments a day across everyone, ${String(visitor)} for each visitor and one every ${gap} minutes.`,
    );
    const check = ['zero', 'one', 'two', 'three', 'four', 'five'][constant('./worker/refill.ts', 'CHECK_MS') / 60_000];
    const refill = String(constant('./worker/refill.ts', 'REFILL_DAY_LIMIT'));
    expect(readme).toContain(
      `looks every ${String(check)} minutes. It shares the ${day} a day and stops once ${refill} have left in a day.`,
    );
  });

  it('counts refund receives for both treasuries', () => {
    expect(threats).toContain('at most 4 per run, 2 for each treasury');
    expect(reference).toContain('two per run for each of the two treasuries');
  });

  it('lists the relay records and the three exports', () => {
    expect(threats).toContain('`refund:relay:<burn hash>`');
    expect(threats).toContain('`refund:relay-failed:<burn hash>`');
    expect(threats).toContain('the open Unmatched list or Payments as CSV');
    expect(threats).not.toContain('a few testnet USDC at most');
  });

  it('names the Home figures and the reason field', () => {
    expect(reference).toContain('the median time to settle and the share that arrived unmatched');
    expect(reference).toContain('`unmatched_deposit.received` also has `reason`');
  });

  it('limits the build jobs of the mutation check and says what a stopped run leaves', () => {
    expect(pkg).toContain('cargo mutants --in-place --cargo-arg=--jobs=4');
    expect(reference).toContain('After a stopped run, check `git diff contracts`');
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

  it('lets npm 12 fetch from git in every install and npx command', () => {
    const commands = names.flatMap((name) => read(name).match(/(?:npm install|npx) [^`\n]*github:[^`\n]*/gu) ?? []);
    expect(commands.some((command) => command.startsWith('npx '))).toBe(true);
    expect(commands.some((command) => command.startsWith('npm install '))).toBe(true);
    for (const command of commands) expect(command).toContain('--allow-git=root');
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
