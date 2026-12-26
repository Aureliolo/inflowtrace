import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { CHAINS, type ChainName } from '../burn/chains.ts';
import { depositFactoryOn, parseDeployments } from '../deploy/record.ts';
import { depositAddress as create2Address } from './address.ts';
import { depositAddress, type DepositNetwork } from './index.ts';

const record = parseDeployments(readFileSync(new URL('../../data/deployments.json', import.meta.url), 'utf8'));

describe('the exported deposit address', () => {
  it.each(Object.keys(CHAINS) as ChainName[])('matches the recorded factory on %s', (name) => {
    const factory = depositFactoryOn(record, name);
    if (!factory) throw new Error(`no factory on ${name}`);
    expect(depositAddress(43n, name)).toBe(create2Address(factory, 43n));
    expect(depositAddress(43n, factory)).toBe(create2Address(factory, 43n));
  });

  it.each([
    ['a number as the id', 43, 'base-sepolia', /customerId must be a bigint/],
    ['an id past 64 bits', 1n << 64n, 'base-sepolia', /customerId must be a bigint/],
    ['an unknown network', 43n, 'sepolia', /network must be one of ethereum-sepolia/],
    ['a short init code hash', 43n, { address: `0x${'1'.repeat(40)}`, initCodeHash: '0x12' }, /initCodeHash must be/],
  ])('refuses %s', (_name, id, from, message) => {
    expect(() => depositAddress(id as bigint, from as DepositNetwork)).toThrow(message);
  });
});
