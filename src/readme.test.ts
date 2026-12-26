import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { CHAINS } from './burn/chains.ts';
import { MIN_ATTRIBUTABLE } from './minimum.ts';
import { MERCHANT_NAME } from './web/config.ts';
import { resolvedCsv } from './web/payments.ts';
import { TRIES } from './web/try-attack.ts';
import { EXAMPLE_ID, MAX_OPEN_STRAYS, TEST_INVOICE_UNITS, TEST_LARGE_UNITS } from './web/sandbox-model.ts';
import { config } from './web/testing.ts';
import { REFUND_WINDOW_LEDGERS } from './worker/routes.ts';
import { QUIET_MS, VISITOR_DAILY } from './worker/send-lock.ts';

const read = (path: string): string => readFileSync(new URL(path, import.meta.url), 'utf8');
const readme = read('../README.md');
const comparison = read('../docs/comparison.md');
const reference = read('../docs/reference.md');
const webhooks = read('../docs/webhooks.md');

const prose = (text: string): string => text.replace(/`[^`]*`|\]\([^)]*\)|https?:\/\/\S+/gu, '');

const found = (path: string, pattern: RegExp): string[] => {
  const match = pattern.exec(read(path));
  expect(match, `${path} ${pattern.source}`).not.toBeNull();
  return match?.slice(1) ?? [];
};

const constant = (path: string, name: string): number =>
  Number(found(path, new RegExp(`const ${name}(?:: u32)? = ([\\d_]+)`, 'u'))[0]?.replaceAll('_', ''));

const term = (text: string): string => {
  const start = /^\w/u.test(text) ? String.raw`(?<!\w|\d[.,])` : '';
  const end = /\w$/u.test(text) ? String.raw`(?!\w|[.,]\d)` : '';
  return `${start}${text.replace(/[$()*+./?[\\\]^{|}]/gu, String.raw`\$&`)}${end}`;
};

const states = (first: string | number, second: string, text = readme): void => {
  const [a, b] = [term(String(first)), term(second)];
  expect(text).toMatch(new RegExp(`${a}[^\\n]{0,160}?${b}|${b}[^\\n]{0,160}?${a}`, 'iu'));
};

const word = (n: number): string =>
  ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten'][n] ?? String(n);

const everyCount = (pattern: RegExp, expected: string): void => {
  const counts = [...readme.matchAll(pattern)].map(([, count = '']) => count);
  expect(counts, pattern.source).not.toEqual([]);
  expect(counts, pattern.source).toEqual(counts.map(() => expected));
};

const slugs = (markdown: string): string[] =>
  [...markdown.matchAll(/^#{1,6} (.+)$/gmu)].map(([, heading = '']) =>
    heading
      .toLowerCase()
      .replace(/[^\p{L}\p{N} _-]/gu, '')
      .replaceAll(' ', '-'),
  );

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
    const [minutes, seconds] = found('../docs/inflowtrace-demo.srt', /--> 00:(\d\d):(\d\d),\d{3}\s*\n(?![\s\S]*-->)/u);
    states(`${String(Number(minutes))} min ${String(Number(seconds))} s`, 'video');
  });

  it('links only files and headings that exist', () => {
    const links = [...readme.matchAll(/\]\((?!https?:)([^)\s]+)\)/gu)].map(([, link = '']) => link);
    for (const link of links) {
      const [path = '', anchor] = link.split('#');
      const target = path || 'README.md';
      expect(existsSync(new URL(`../${target}`, import.meta.url)), link).toBe(true);
      if (anchor !== undefined) expect(slugs(read(`../${target}`)), link).toContain(anchor);
    }
    for (const path of [
      'docs/inflowtrace-demo.srt',
      'docs/comparison.md',
      'docs/deployment.md',
      'docs/guard.md',
      'docs/invariants.md',
      'docs/market.md',
      'docs/ranking-eval.md',
      'docs/real-deposits.md',
      'docs/reference.md',
      'docs/returned-deposits.csv',
      'docs/stranded-usdc.md',
      'docs/threat-model.md',
      'docs/webhooks.md',
    ])
      expect(links.map((link) => link.split('#')[0])).toContain(path);
    expect(links).toContain('docs/threat-model.md');
  });

  it('names only files and npm scripts that exist', () => {
    const paths = [
      ...[...readme.matchAll(/`([\w.-]+\/[\w./-]*)`/gu)].map(([, path = '']) => path),
      ...(readme.match(/examples\/[\w./-]+\.json/gu) ?? []),
    ];
    expect(paths.length).toBeGreaterThan(5);
    for (const path of paths)
      expect(
        ['../', '../contracts/'].some((root) => existsSync(new URL(`${root}${path}`, import.meta.url))),
        path,
      ).toBe(true);
    const { scripts } = JSON.parse(read('../package.json')) as { scripts: Record<string, string> };
    const named = [...readme.matchAll(/npm (?:run )?(test\b|(?<=run )[\w:-]+)/gu)].map(([, name = '']) => name);
    for (const name of named) expect(Object.keys(scripts)).toContain(name);
    for (const name of ['demo', 'guard', 'test', 'gate', 'check:web', 'eval:senders', 'eval:ranking', 'attack'])
      expect(named).toContain(name);
  });

  it('cites only transactions and projects the docs record', () => {
    const docs = readdirSync(new URL('../docs/', import.meta.url))
      .filter((name) => /\.(?:md|csv)$/u.test(name))
      .map((name) => read(`../docs/${name}`))
      .join('\n');
    const hashes = [...readme.matchAll(/\/tx\/((?:0x)?[0-9a-f]{64})/gu)].map(([, hash = '']) => hash);
    expect(hashes.length).toBeGreaterThan(0);
    for (const hash of hashes) expect(docs).toContain(hash);
    const projects = readme.match(/https:\/\/(?:github\.com\/(?!Aureliolo)|cubby\.)[^)\s]+/gu) ?? [];
    expect(projects.length).toBeGreaterThan(0);
    for (const project of projects) expect(comparison).toContain(project);
  });

  it('links the pay page with the example customer and an amount', () => {
    const { customers } = JSON.parse(read('../data/customers.json')) as {
      customers: { id: string; openInvoices: { recurring?: boolean }[] }[];
    };
    const example = customers.find((c) => c.openInvoices.some((invoice) => invoice.recurring))?.id ?? '';
    const links = readme.match(/https:\/\/inflowtrace\.paradisia\.ch\/pay\.html\S*/gu) ?? [];
    expect(links.length).toBeGreaterThan(0);
    for (const link of links) expect(link).toMatch(new RegExp(`\\?id=${example}&amount=\\d+`, 'u'));
  });

  it('names the example deposit, customer and merchant as the data and code do', () => {
    const { customers } = JSON.parse(read('../data/customers.json')) as {
      customers: { label: string; openInvoices: { amount: string; recurring?: boolean }[] }[];
    };
    const example = customers.find((c) => c.openInvoices.some((invoice) => invoice.recurring));
    const invoice = example?.openInvoices.find((i) => i.recurring);
    states((Number(invoice?.amount) / 1e7).toFixed(2), String(EXAMPLE_ID));
    states(String(EXAMPLE_ID), example?.label ?? '');
    states(MERCHANT_NAME, 'pay page');
  });

  it('does not pin the live desk paid-arrival count', () => {
    expect(readme).not.toMatch(/shows \d+ paid arrivals/u);
  });

  it('states what the hosted relayer reads as the Worker sets it', () => {
    const [ethereum = '', base = ''] = found(
      './worker/relayer.ts',
      /'ethereum-sepolia': (\d+)n,\s*'base-sepolia': (\d+)n/u,
    );
    states(ethereum, 'blocks of Ethereum Sepolia');
    states(Number(base).toLocaleString('en-US'), 'blocks of Base Sepolia');
    states(`${String(constant('./worker/relayer.ts', 'MAX_BURNS'))} newest burns`, 'chain');
    states(`${String(MIN_ATTRIBUTABLE / 10_000_000n)} USDC`, 'newest');
  });

  it('says what OrbitKit checks before the burn and what it does not', () => {
    const row = comparison.split('\n').find((line) => line.startsWith('| [OrbitKit]')) ?? '';
    expect(row).toContain(
      'Before the burn it checks the trustline or the vault and router, and the fee, not the caller or customer ID',
    );
  });

  it('keeps the secret scan allowlist on the sandbox approver data file', () => {
    const config = read('../.betterleaks.toml');
    expect(config).toContain('data/sandbox-approver');
    expect(config).not.toContain('docs/sandbox-approver');
  });

  it('names the Rust tooling the gate workflow installs', () => {
    const workflow = '../.github/workflows/gate.yml';
    const needs = [
      ...found(workflow, /targets: ([\w-]+)/u),
      ...found(workflow, /components: ([\w-]+), ([\w-]+)/u),
      ...found(workflow, /tool: ([\w-]+)/u),
    ];
    for (const need of needs) expect(readme).toContain(need);
  });

  it('quotes the screen and the guard as the code writes them', () => {
    for (const [label, source] of [
      ['Matches the balance held on Stellar.', './web/home.ts'],
      ['Send payment', './web/home.ts'],
      ['Send test payment', './web/desk-shell.ts'],
      ['Approve as second approver', './web/decision-card.ts'],
      ['Post-quantum key', './web/decision-card.ts'],
      ['Connect wallet', './web/freighter.ts'],
      ['Varial (formerly Freighter)', './web/freighter.ts'],
      ['Missing memos', './web/desk.ts'],
      ['Try to break it', './web/try-attack.ts'],
      ['Run all', './web/try-attack.ts'],
      ['Refused by the contract', './web/try-attack.ts'],
      ['Refused: do not send this burn.', './guard/cli.ts'],
      ['MINT_RECIPIENT_NOT_FORWARDER', './guard/check.ts'],
    ] as const) {
      expect(readme).toContain(label);
      expect(read(source), label).toContain(label);
    }
    states('Open Home', 'Matches the balance held on Stellar.');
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
    states(String(small), `${limit} USDC limit`);
    states(`${String(large)} USDC`, 'two approvers');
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

  it('ends with Credits that license the demo music', () => {
    const credits = readme.slice(readme.indexOf('## Credits'));
    expect(readme.indexOf('## Credits')).toBeGreaterThan(readme.indexOf('## Licence'));
    expect(credits).toContain('Kevin MacLeod');
    expect(credits).toContain('https://creativecommons.org/licenses/by/4.0/');
  });

  it('cites a deposit-address transfer that docs/deployment.md records', () => {
    const cited =
      /sepolia\.etherscan\.io\/tx\/(0x[0-9a-f]{64})/u.exec(
        reference.slice(reference.indexOf('## Deposit addresses')),
      )?.[1] ?? '';
    expect(cited).not.toBe('');
    expect(read('../docs/deployment.md')).toContain(cited);
  });

  it('names a button the desk has', () => {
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
    const { scripts, devDependencies, license } = JSON.parse(read('../package.json')) as {
      scripts: Record<string, string>;
      devDependencies: Record<string, string>;
      license: string;
    };
    for (const [tool, script] of [
      ['solhint', 'gate:evm'],
      ['stylelint', 'gate:ts'],
    ] as const) {
      expect(scripts[script]).toContain(tool);
      expect(readme.toLowerCase()).toContain(tool);
    }
    expect(Object.keys(devDependencies)).toContain('axe-core');
    expect(readme).toContain('axe-core');
    expect(readme).toContain(license);
    const [receiver, treasury] = found(
      '../docs/reference.md',
      /caught (\d+) changes in the receiver and (\d+) in the treasury/u,
    );
    states(Number(receiver) + Number(treasury), 'caught');
  });

  it('compares against named public repositories and says where the others lead', () => {
    for (const name of ['Landfall', 'Wharf', 'Waybill', 'Counterfoil', 'Doorbell', 'OrbitKit', 'Rillo'])
      expect(comparison).toContain(`[${name}](https://github.com/`);
    expect(comparison).toContain('lead on refund routes');
    expect(comparison).toContain('back to Ethereum Sepolia or Base Sepolia');
    const entries = comparison.match(/^\| \[[^\]]+\]\(https:/gmu) ?? [];
    states(entries.length, 'entries');
  });

  it('names the buyer as docs/market.md does', () => {
    const buyer = /many customers from one Stellar account/u;
    expect(readme).toMatch(buyer);
    expect(read('../docs/market.md')).toMatch(buyer);
  });

  it('states the ranking figures as the evaluation records them', () => {
    const report = '../docs/ranking-eval.md';
    const [cases = '', answered = '', left = '', right = '', wrong = '', refunds = ''] = found(
      report,
      /On (\d+) synthetic cases the desk suggested an answer for (\d+) and left (\d+) [\s\S]*?, (\d+) were right, (\d+) credited a wrong owner and (\d+) were refunds/u,
    );
    const [first = ''] = found(report, /true owner first in (\d+)% of owner cases/u);
    const [topThree = ''] = found(report, /top three in (\d+)%/u);
    const [named = ''] = found(report, /names a false owner for the other (\d+)%/u);
    const [baseline = '', wrongRefunds = ''] = found(
      report,
      /would be right in (\d+) of \d+ cases and would refund (\d+) deposits/u,
    );
    states(cases, 'unmatched deposits');
    states(answered, 'suggested');
    states(`${right} were right`, 'credited');
    states(`${wrong} credited`, 'right');
    states(`${refunds} were refunds`, 'credited');
    states(left, 'person');
    states(`top three in ${topThree}%`, 'owner cases');
    states(`first in ${first}%`, 'owner cases');
    states(`${named}%`, 'no owner');
    states(baseline, 'refunding every deposit');
    states(wrongRefunds, 'wrong refunds');
    const at = readme.indexOf(`${wrongRefunds} wrong refunds`);
    expect(at).toBeGreaterThan(0);
    expect(at).toBeLessThan(readme.search(new RegExp(`answer for ${answered}\\b`, 'u')));
  });

  it('states the real sender rule figures as the evaluation records them', () => {
    const report = '../docs/ranking-eval.md';
    const [deposits = ''] = found(report, /\| 2 to 15 December\s*\| (\d+) /u);
    const [right = '', suggested = ''] = found(report, /it was right ([\d,]+) times out of ([\d,]+)/u);
    const [busy = '', theirs = '', all = ''] = found(report, /The (\d+) busiest gave (\d+) of the (\d+)/u);
    const count = (text: string): number => Number(text.replaceAll(',', ''));
    states(count(deposits).toLocaleString('en-US'), 'deposits');
    states(`owner for ${suggested}`, 'right');
    states(`right for ${right}`, 'wrong');
    states(count(suggested) - count(right), 'wrong');
    states(busy, 'busy senders');
    expect(Math.round(count(all) / count(theirs))).toBe(3);
    states(busy, 'a third');
  });

  it('says what a production key setup would split', () => {
    expect(readme).toMatch(/multisig[^\n]*approver/iu);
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
    const market = '../docs/market.md';
    const [week = '', missing = ''] = found(market, /from (\d+ to \d+ \w+ \d{4}) \(UTC\), (\d+) deposits of at least/u);
    const [total = ''] = found(market, /of the ([\d,]+) such deposits/u);
    const [xlm = '', usdc = ''] = found(market, /they carried ([\d,]+) XLM and ([\d,]+) USDC/u);
    const [oneSender = ''] = found(market, /(\d+) came from one sender/u);
    const [exchange = ''] = found(market, /(\d+) came from accounts/u);
    const [likely = '', possible = ''] = found(market, /(\d+) of them have a likely owner and (\d+) a possible owner/u);
    const [text = ''] = found(market, /(\d+) more deposits, from \d+ senders, carried a text memo/u);
    states(week, 'Stellar mainnet');
    states(total, 'deposits');
    states(missing, 'no memo');
    states(`${usdc} USDC`, `${xlm} XLM`);
    states(`${oneSender} of the ${missing}`, 'one sender');
    states(exchange, "exchange's name");
    states(`${likely} have a likely owner`, 'sender');
    states(`${possible} have a possible owner`, 'none');
    states(`${String(Number(missing) - Number(likely) - Number(possible))} have none`, 'possible owner');
    states(text, 'text');
    expect(read('../docs/real-deposits.md')).toContain('not a blind test');
  });

  it('states what docs/market.md says about cross-chain deliveries and recovery fees', () => {
    const [deliveries = '', muxed = ''] = found(
      '../docs/market.md',
      /Of ([\d,]+) CCTP deliveries[^\n]*?, (\d+) carried a muxed address/u,
    );
    const [fee = ''] = found('../docs/market.md', /charges a (\d+)% fee/u);
    states(muxed, deliveries);
    states(`${fee}%`, 'deposit');
  });

  it('states the stranded transfers as their guard plans list them', () => {
    const amounts = readdirSync(new URL('../examples/stranded/', import.meta.url)).map((name) =>
      Number((JSON.parse(read(`../examples/stranded/${name}`)) as { amount: string }).amount),
    );
    const largest = `${String(Math.max(...amounts))} USDC`;
    states(word(amounts.length), 'stuck');
    states(amounts.reduce((sum, amount) => sum + amount, 0).toFixed(1), 'USDC');
    states(largest, 'largest');
    states(largest, 'stuck');
    states(word(amounts.length), 'refuses');
    expect(read('../docs/guard.md')).toContain('exits 1');
    states('exits 1', 'refuses');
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
    const [traced = ''] = found('../docs/market.md', /We traced (\d+) deposits that reached Binance/u);
    states(traced, 'Binance');
    everyCount(/(\d+) came back/gu, String(rows.length));
    states(median.toFixed(0), 'median');
    states(hours.filter((h) => h > 24).length, 'more than a day');
  });

  it('says the admin alone can take every booked deposit', () => {
    expect(readme).toMatch(/admin alone[^\n]*booked deposit/iu);
    expect(readme).toMatch(/list its own approver/iu);
  });

  it('names the open unmatched limit the code sets', () => {
    states(word(MAX_OPEN_STRAYS), 'open unmatched');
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

  it('says what the desk cannot settle and what a wrong customer costs', () => {
    expect(readme).toMatch(/at most[^\n]*likely owner[^\n]*refund/iu);
    expect(readme).toMatch(/wrong[^.\n]*customer[^.\n]*counts as paid/iu);
  });

  it('leads with the wrong-digit return as the returned deposits list it', () => {
    const problem = readme.slice(readme.indexOf('## The problem'), readme.indexOf('## Three links'));
    const hash = '20654beaae4e3592fa8c5fa86c5f89e734ab24c34c1fb0f752e9140b46a00e54';
    const row = read('../docs/returned-deposits.csv')
      .split('\n')
      .find((line) => line.includes(hash));
    const [received = '', , amount = '', returned = '', back = '', , , , returnLink = ''] = (row ?? '').split(',');
    const minutes = Math.floor((Date.parse(returned) - Date.parse(received)) / 60_000);
    const day = new Date(received).toLocaleDateString('en-GB', {
      day: 'numeric',
      month: 'long',
      year: 'numeric',
      timeZone: 'UTC',
    });
    for (const fact of [
      hash,
      returnLink.trim(),
      day,
      Number(amount).toFixed(2),
      Number(back).toFixed(2),
      `${String(Math.floor(minutes / 60))} h ${String(minutes % 60)} min`,
      '3992454321',
      '399245431',
    ])
      expect(problem).toContain(fact);
    states('StellarExpert directory', 'Binance', problem);
    expect(problem).toMatch(/plain Stellar payments/iu);
  });

  it('links the webhook check instead of repeating it', () => {
    expect(webhooks).toContain('function verify');
    expect(readme).not.toContain('function verify');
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
      expect(text).toContain(`${word(TRIES.length)} attacks`);
    }
  });

  it('gives the look-back window of a refund in hours', () => {
    expect(reference).toContain(
      `look-back window (about ${String(Math.round((REFUND_WINDOW_LEDGERS * 5) / 3600))} hours)`,
    );
  });

  it('lists every column of the Resolved export', () => {
    const [header = ''] = resolvedCsv([], config.treasury, [], [], [], 0).replace('\u{FEFF}', '').split('\n');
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

  it('states the contract and setup rules the sources hold', () => {
    const [commit = ''] = found('../docs/deployment.md', /source at commit `([0-9a-f]+)`/u);
    states(commit, 'main treasury');
    states(constant('../contracts/treasury/src/lib.rs', 'MAX_BATCH'), 'releases');
    everyCount(/(\w+) EVM testnets/gu, word(Object.keys(CHAINS).length));
    states(`${String(MIN_ATTRIBUTABLE / 10_000_000n)} USDC`, 'paid');
    states(`${String(constant('./guard/hook.ts', 'ID_BYTES'))}-byte`, 'hook data');
    for (const standard of ['CAP-84', 'CAP-87', 'ML-DSA-44']) {
      expect(readme).toContain(standard);
      expect(`${reference}\n${read('../docs/invariants.md')}\n${read('../docs/market.md')}`).toContain(standard);
    }
    const [sent = ''] = found('../docs/deployment.md', /(\w+) attacks were sent to the Test mode pair/u);
    const [listed = ''] = found('../docs/deployment.md', /(\w+) are in the table/u);
    states(sent, 'real');
    states(listed.toLowerCase(), 'real attacks');
    states(word(TRIES.length), 'simulated attacks');
    expect(readme).toMatch(/npx --allow-git=root github:Aureliolo\/inflowtrace memos [^`]*--from [^`]*--to /u);
    expect(readme).toMatch(/turn on Post-quantum key/iu);
    expect(readme).toMatch(/cannot settle[^.\n]*unmatched/iu);
  });

  it('names the Test mode limits the code sets', () => {
    const daily = String(constant('./worker/settle.ts', 'SETTLE_DAILY'));
    const minute = /"SETTLE_LIMIT".*"limit": (\d+), "period": 60 /u.exec(read('../wrangler.jsonc'))?.[1] ?? '';
    states(daily, 'times a day');
    expect(reference).toContain(`within ${minute} calls a minute and ${daily} settlements a UTC day`);
    expect(threats).toContain(`\`SETTLE_LIMIT\` (${minute} a minute)`);
    expect(threats).toContain(`at most ${daily} approvals a UTC day, reset at 00:00 UTC`);

    const day = constant('./worker/refill.ts', 'DAY_LIMIT');
    const gap = (constant('./worker/refill.ts', 'GAP_BLOCKS') * 12) / 60;
    states(`${String(day)} test payments a day`, 'across everyone');
    states(`${word(VISITOR_DAILY)} for each visitor`, 'test payments');
    states(`one every ${String(gap)} minutes`, 'visitor');
    states(`${word(constant('./worker/refill.ts', 'CHECK_MS') / 60_000)} minutes`, 'looks');
    states(`${String(QUIET_MS / 60_000)} minutes`, 'approval');
    states(`shares the ${String(day)} a day`, 'stops');
    states(`once ${String(constant('./worker/refill.ts', 'REFILL_DAY_LIMIT'))} have left`, 'a day');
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
