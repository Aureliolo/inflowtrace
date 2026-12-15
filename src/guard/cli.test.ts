import { StrKey } from '@stellar/stellar-sdk';
import { describe, expect, it } from 'vitest';
import { FORWARDERS } from './check.js';
import { runGuard } from './cli.js';
import { buildHookData } from './hook.js';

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
    ...over,
  });
const run = (args: string[], file: string) => runGuard(args, () => file);

describe('guard CLI', () => {
  it('prints ok and exits 0', () => {
    const r = run(['guard', 'check', 'p.json'], plan());
    expect(r.code).toBe(0);
    expect(r.out).toContain('ok');
  });

  it('prints refusals in words and exits 1', () => {
    const r = run(['guard', 'check', 'p.json'], plan({ destinationDomain: 6 }));
    expect(r.code).toBe(1);
    expect(r.out).toContain('DESTINATION_NOT_STELLAR');
    expect(r.out).toContain('Fix:');
  });

  it('prints machine output with --json', () => {
    const r = run(['guard', 'check', 'p.json', '--json'], plan({ amount: '0' }));
    expect(r.code).toBe(1);
    expect((JSON.parse(r.out) as { refusals: { code: string }[] }).refusals[0]?.code).toBe('AMOUNT_ZERO');
  });

  it('accepts issued customer ids as strings', () => {
    const hookData = hex(buildHookData({ recipient: StrKey.encodeContract(new Uint8Array(32)), customerId: 1n }));
    expect(run(['guard', 'check', 'p.json'], plan({ hookData, issuedCustomerIds: ['1'] })).code).toBe(0);
  });

  it('exits 2 on a bad file or bad usage', () => {
    expect(run(['guard', 'check', 'p.json'], 'not json').code).toBe(2);
    expect(run(['guard', 'check', 'p.json'], plan({ network: 'x' })).code).toBe(2);
    expect(run(['guard'], plan()).code).toBe(2);
  });
});
