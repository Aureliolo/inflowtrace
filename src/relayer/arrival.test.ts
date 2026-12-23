import { readFileSync } from 'node:fs';
import { scValToNative, xdr } from '@stellar/stellar-sdk';
import { describe, expect, it } from 'vitest';
import { decodeArrival } from './arrival.ts';

const fixture = JSON.parse(readFileSync(new URL('../../test/fixtures/arrival-tx.json', import.meta.url), 'utf8')) as {
  treasury: string;
  contractEventsXdr: string[][];
};
const events = fixture.contractEventsXdr.flat().map((e) => xdr.ContractEvent.fromXdr(e, 'base64'));

describe('decodeArrival', () => {
  it('reads amount, W address and customer id from the recorded testnet transfer', () => {
    const arrival = decodeArrival(events);
    expect(arrival).toMatchObject({ amount: 10_000_000n, toMuxedId: 43n });
    expect(arrival?.to).toMatch(/^W/);
  });

  it('ignores events that are not a USDC transfer', () => {
    expect(
      decodeArrival(events.filter((e) => !e.body.v0.topics.some((t) => scValToNative(t) === 'transfer'))),
    ).toBeUndefined();
  });
});
