import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { StrKey } from '@stellar/stellar-sdk';
import { describe, expect, it } from 'vitest';
import { FORWARDERS } from './check.ts';
import { runGuard } from './cli.ts';
import { buildCustomerHook, buildHookData } from './hook.ts';

const hex = (b: Uint8Array) => '0x' + Buffer.from(b).toString('hex');
const fwd = hex(StrKey.decodeContract(FORWARDERS.testnet));
const plan = (over: object = {}) =>
  JSON.stringify({
    sourceDomain: 6,
    destinationDomain: 27,
    mintRecipient: fwd,
    destinationCaller: fwd,
    amount: '5',
    sourceDecimals: 6,
    hookData: hex(buildHookData({ recipient: StrKey.encodeContract(new Uint8Array(32)) })),
    network: 'testnet',
    route: { kind: 'forwarder' },
    ...over,
  });
const run = (args: string[], file: string) => runGuard(args, () => file);

describe('guard CLI', () => {
  it('passes the shipped example plans against the current deployment', async () => {
    const read = (p: string): string => readFileSync(fileURLToPath(new URL(`../../${p}`, import.meta.url)), 'utf8');
    const receiver = (JSON.parse(read('data/deployments.json')) as { receiver: { id: string } }).receiver.id;
    expect((JSON.parse(read('examples/plan.json')) as { route: { receiver: string } }).route.receiver).toBe(receiver);
    expect((await runGuard(['check', 'examples/plan.json'], read)).code).toBe(0);
    const stranded = await runGuard(['check', 'examples/plan-stranded.json'], read);
    expect(stranded.code).toBe(1);
    expect(stranded.out.match(/[A-Z]+(_[A-Z]+)+/g)).toEqual(['MINT_RECIPIENT_NOT_RECEIVER']);
  });

  it('refuses each stranded mainnet transfer, as the table in the doc lists it', async () => {
    const root = new URL('../../', import.meta.url);
    const dir = new URL('examples/stranded/', root);
    const doc = readFileSync(new URL('docs/stranded-usdc.md', root), 'utf8');
    const rows = doc.split('\n').map((line) => line.split('|').map((cell) => cell.trim().replaceAll('`', '')));
    const chains: Record<number, string> = { 0: 'Ethereum', 3: 'Arbitrum', 6: 'Base' };
    const files = readdirSync(dir);
    expect(files).toHaveLength(5);
    expect([...doc.matchAll(/\(\.\.\/examples\/stranded\/([^)]+)\)/g)].map((m) => m[1]).sort()).toEqual(files.sort());
    const contracts = new Set<string>();
    for (const name of files) {
      const json = readFileSync(new URL(name, dir), 'utf8');
      const stored = JSON.parse(json) as { sourceDomain: number; mintRecipient: string; amount: string };
      const key = Buffer.from(stored.mintRecipient.slice(2), 'hex');
      const contract = StrKey.encodeContract(key);
      const wallet = StrKey.encodeEd25519PublicKey(key);
      contracts.add(contract);
      const transfer = rows.find((cells) => cells[6]?.includes(`/${name})`));
      expect(transfer?.slice(1, 4)).toEqual([name.slice(0, 10), chains[stored.sourceDomain], stored.amount]);
      expect(rows.find((cells) => cells[1] === contract)?.[3]).toBe(wallet);
      const r = await run(['check', name, '--json'], json);
      const { refusals } = JSON.parse(r.out) as { refusals: { code: string; message: string }[] };
      const recipient = refusals.find((x) => x.code === 'MINT_RECIPIENT_NOT_FORWARDER');
      expect(r.code).toBe(1);
      expect(recipient?.message).toContain(`the contract ${contract}`);
      expect(recipient?.message).toContain(`the wallet ${wallet}`);
    }
    expect(rows.filter((cells) => StrKey.isValidContract(cells[1] ?? ''))).toHaveLength(contracts.size);
  });

  const real = (name: string): string =>
    readFileSync(fileURLToPath(new URL(`../../test/fixtures/guard/${name}.json`, import.meta.url)), 'utf8');
  const codesOf = (out: string): string[] => out.match(/(?<=^- (warning )?)[A-Z_]+/gm) ?? [];

  it.each([
    ['p02', 0, ['HOOK_PADDING_IGNORED']],
    ['p03', 0, ['HOOK_PADDING_IGNORED']],
    ['p05', 0, ['HOOK_EXTRA_IGNORED']],
    ['p07', 0, []],
    ['p08', 0, []],
    ['v01', 0, ['SOURCE_DOMAIN_UNKNOWN']],
    ['v02', 1, ['TRUSTLINE_MISSING']],
    ['v04', 0, ['AMOUNT_OVER_BURN_LIMIT']],
    ['v06', 0, ['CONTRACT_NOT_LOOKED_UP']],
  ])('reads the real plan %s', async (name, code, expected) => {
    const r = await run(['check', 'p.json'], real(name));
    const usual = ['ISSUED_IDS_NOT_GIVEN', 'TRUSTLINE_REQUIRED'];
    expect([r.code, codesOf(r.out).filter((c) => !usual.includes(c))]).toEqual([code, expected]);
  });

  it('asks for the big customer id of a real plan in quotes, since a number is rounded', async () => {
    const r = await run(['check', 'p.json'], real('v03'));
    expect([r.code, r.out]).toEqual([2, 'Cannot read the plan: issuedCustomerIds[0] must be a whole number in quotes']);
  });

  it.each(['', ' 7', '0x7', '-7', '18446744073709551616', 7, null])('exits 2 on the issued id %j', async (id) => {
    const r = await run(['check', 'p.json'], plan({ issuedCustomerIds: ['7', id] }));
    expect([r.code, r.out]).toEqual([2, 'Cannot read the plan: issuedCustomerIds[1] must be a whole number in quotes']);
  });

  it.each(['sourceDomain', 'destinationDomain', 'sourceDecimals', 'minFinalityThreshold'])(
    'exits 2 when %s is not a whole number that reads exactly',
    async (field) => {
      for (const value of [6.5, -1, 2 ** 53]) {
        const r = await run(['check', 'p.json'], plan({ [field]: value }));
        expect([r.code, r.out]).toEqual([2, `Cannot read the plan: The ${field} must be a whole number`]);
      }
    },
  );

  it('says that nothing was looked up when the plan already fails', async () => {
    const line = 'The recipient was not looked up, because the plan already fails.';
    expect((await run(['check', 'p.json', '--live'], real('v02'))).out.split('\n').at(-1)).toBe(line);
    expect((await run(['check', 'p.json'], real('v02'))).out).not.toContain(line);
    const json = await run(['check', 'p.json', '--live', '--json'], real('v02'));
    expect((JSON.parse(json.out) as { note: string }).note).toBe(line);
  });

  it('prints ok and exits 0', async () => {
    const r = await run(['check', 'p.json'], plan());
    expect(r.code).toBe(0);
    expect(r.out).toContain('Ok');
  });

  it('does not call a burn safe when the result carries a warning', async () => {
    const unchecked = StrKey.encodeMed25519PublicKey(Buffer.alloc(40, 1));
    const hookData = hex(buildHookData({ recipient: unchecked }));
    const one = await run(['check', 'p.json'], plan({ hookData, hasTrustline: true }));
    expect(one.code).toBe(0);
    expect(one.out.split('\n')[0]).toBe('Passed with a warning: read it before you send this burn.');
    expect(one.out).toContain('ISSUED_IDS_NOT_GIVEN');
    const account = StrKey.encodeEd25519PublicKey(new Uint8Array(32).fill(1));
    const muxed = StrKey.encodeMed25519PublicKey(
      Buffer.from([...StrKey.decodeEd25519PublicKey(account), ...buildCustomerHook(1n)]),
    );
    const two = await run(['check', 'p.json'], plan({ hookData: hex(buildHookData({ recipient: muxed })) }));
    expect(two.out.split('\n')[0]).toBe('Passed with warnings: read them before you send this burn.');
    expect((await run(['check', 'p.json'], plan())).out).toBe('Ok: the burn is safe to send.');
  });

  it('rejects an unknown flag and a missing plan with the usage line', async () => {
    const unknown = await run(['check', 'p.json', '--verbose'], plan());
    expect(unknown.code).toBe(2);
    expect(unknown.out).toBe(
      '--verbose is not an option of this command.\nUsage: inflowtrace guard check (<plan.json> | --tx <hash> --chain <name>) [--live] [--json]',
    );
    expect((await run(['check', 'p.json', 'extra'], plan())).code).toBe(2);
  });

  it('prints refusals in words and exits 1', async () => {
    const r = await run(['check', 'p.json'], plan({ destinationDomain: 6 }));
    expect(r.code).toBe(1);
    expect(r.out).toContain('DESTINATION_NOT_STELLAR');
    expect(r.out).toContain('Fix:');
  });

  it('prints machine output with --json', async () => {
    const r = await run(['check', 'p.json', '--json'], plan({ amount: '0' }));
    expect(r.code).toBe(1);
    expect((JSON.parse(r.out) as { refusals: { code: string }[] }).refusals[0]?.code).toBe('AMOUNT_ZERO');
  });

  it('accepts issued customer ids as strings', async () => {
    const hookData = hex(buildHookData({ recipient: StrKey.encodeContract(new Uint8Array(32)), customerId: 1n }));
    expect((await run(['check', 'p.json'], plan({ hookData, issuedCustomerIds: ['1'] }))).code).toBe(0);
  });

  it('checks the inflowtrace route from the plan file', async () => {
    const receiver = StrKey.encodeContract(new Uint8Array(32).fill(9));
    const bytes = hex(StrKey.decodeContract(receiver));
    const own = {
      route: { kind: 'inflowtrace', receiver },
      mintRecipient: bytes,
      destinationCaller: bytes,
      hookData: hex(buildCustomerHook(5n)),
    };
    expect((await run(['check', 'p.json'], plan(own))).code).toBe(0);
    expect(
      (await run(['check', 'p.json'], plan({ ...own, destinationCaller: hex(new Uint8Array(32)) }))).out,
    ).toContain('DESTINATION_CALLER_NOT_RECEIVER');
  });

  it('refuses a wrong burnToken and has no desk minimum on the forwarder route', async () => {
    const r = await run(
      ['check', 'p.json'],
      plan({ amount: '1', maxFee: '0.5', minFinalityThreshold: 1000, burnToken: '0x' + '11'.repeat(20) }),
    );
    expect(r.code).toBe(1);
    expect(r.out).toContain('BURN_TOKEN_NOT_USDC');
    expect(r.out).not.toContain('MAX_FEE_BELOW_MINIMUM');
  });

  it('reports a field it does not read and does not call the burn safe', async () => {
    const r = await run(['check', 'p.json'], plan({ maxfee: '0.5' }));
    expect(r.out.split('\n')[0]).toBe('Passed with a warning: read it before you send this burn.');
    expect(r.out).toContain('UNKNOWN_FIELD');
    expect(r.out).toContain('maxfee');
  });

  it.each([
    { maxFee: 0.5 },
    { minFinalityThreshold: '1000' },
    { burnToken: 1 },
    { hasTrustline: 'yes' },
    { issuedCustomerIds: '7' },
  ])('exits 2 on a field of the wrong type: %o', async (over) => {
    expect((await run(['check', 'p.json'], plan(over))).code).toBe(2);
  });

  it('exits 2 on a bad file or bad usage', async () => {
    expect((await run(['check', 'p.json'], 'not json')).code).toBe(2);
    expect((await run(['check', 'p.json'], plan({ network: 'x' }))).code).toBe(2);
    expect((await run(['check', 'p.json'], plan({ route: undefined }))).code).toBe(2);
    expect((await run(['check'], plan())).code).toBe(2);
  });
});
