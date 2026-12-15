import { expect, it } from 'vitest';
import { isContractAddress } from './index.ts';

it('rejects an address that is not a contract id', () => {
  expect(isContractAddress('not-an-address')).toBe(false);
});
