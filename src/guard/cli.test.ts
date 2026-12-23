import { readFileSync } from 'node:fs';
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
  it('passes the shipped example plans against the current deployment', () => {
    const read = (p: string): string => readFileSync(fileURLToPath(new URL(`../../${p}`, import.meta.url)), 'utf8');
    const receiver = (JSON.parse(read('data/deployments.json')) as { receiver: { id: string } }).receiver.id;
    expect((JSON.parse(read('examples/plan.json')) as { route: { receiver: string } }).route.receiver).toBe(receiver);
    expect(runGuard(['check', 'examples/plan.json'], read).code).toBe(0);
    const stranded = runGuard(['check', 'examples/plan-stranded.json'], read);
    expect(stranded.code).toBe(1);
    expect(stranded.out.match(/[A-Z]+(_[A-Z]+)+/g)).toEqual(['MINT_RECIPIENT_NOT_RECEIVER']);
  });

  it('prints ok and exits 0', () => {
    const r = run(['check', 'p.json'], plan());
    expect(r.code).toBe(0);
    expect(r.out).toContain('Ok');
  });

  it('does not call a burn safe when the result carries a warning', () => {
    const hookData = hex(buildHookData({ recipient: StrKey.encodeContract(new Uint8Array(32)), customerId: 1n }));
    const one = run(['check', 'p.json'], plan({ hookData }));
    expect(one.code).toBe(0);
    expect(one.out.split('\n')[0]).toBe('Passed with a warning: read it before you send this burn.');
    expect(one.out).toContain('ISSUED_IDS_NOT_GIVEN');
    const account = StrKey.encodeEd25519PublicKey(new Uint8Array(32).fill(1));
    const two = run(
      ['check', 'p.json'],
      plan({ hookData: hex(buildHookData({ recipient: account, customerId: 1n })) }),
    );
    expect(two.out.split('\n')[0]).toBe('Passed with warnings: read them before you send this burn.');
    expect(run(['check', 'p.json'], plan()).out).toBe('Ok: the burn is safe to send.');
  });

  it('rejects an unknown flag and a missing plan with the usage line', () => {
    const unknown = run(['check', 'p.json', '--verbose'], plan());
    expect(unknown.code).toBe(2);
    expect(unknown.out).toBe(
      '--verbose is not an option of this command.\nUsage: inflowtrace guard check <plan.json> [--json]',
    );
    expect(run(['check', 'p.json', 'extra'], plan()).code).toBe(2);
  });

  it('prints refusals in words and exits 1', () => {
    const r = run(['check', 'p.json'], plan({ destinationDomain: 6 }));
    expect(r.code).toBe(1);
    expect(r.out).toContain('DESTINATION_NOT_STELLAR');
    expect(r.out).toContain('Fix:');
  });

  it('prints machine output with --json', () => {
    const r = run(['check', 'p.json', '--json'], plan({ amount: '0' }));
    expect(r.code).toBe(1);
    expect((JSON.parse(r.out) as { refusals: { code: string }[] }).refusals[0]?.code).toBe('AMOUNT_ZERO');
  });

  it('accepts issued customer ids as strings', () => {
    const hookData = hex(buildHookData({ recipient: StrKey.encodeContract(new Uint8Array(32)), customerId: 1n }));
    expect(run(['check', 'p.json'], plan({ hookData, issuedCustomerIds: ['1'] })).code).toBe(0);
  });

  it('checks the inflowtrace route from the plan file', () => {
    const receiver = StrKey.encodeContract(new Uint8Array(32).fill(9));
    const bytes = hex(StrKey.decodeContract(receiver));
    const own = {
      route: { kind: 'inflowtrace', receiver },
      mintRecipient: bytes,
      destinationCaller: bytes,
      hookData: hex(buildCustomerHook(5n)),
    };
    expect(run(['check', 'p.json'], plan(own)).code).toBe(0);
    expect(run(['check', 'p.json'], plan({ ...own, destinationCaller: hex(new Uint8Array(32)) })).out).toContain(
      'DESTINATION_CALLER_NOT_RECEIVER',
    );
  });

  it('exits 2 on a bad file or bad usage', () => {
    expect(run(['check', 'p.json'], 'not json').code).toBe(2);
    expect(run(['check', 'p.json'], plan({ network: 'x' })).code).toBe(2);
    expect(run(['check', 'p.json'], plan({ route: undefined })).code).toBe(2);
    expect(run(['check'], plan()).code).toBe(2);
  });
});
