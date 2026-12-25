import { describe, expect, it } from 'vitest';
import { depositAddress } from '../deposit/address.ts';
import { alice, bob, deposit, treasury } from '../recovery/fixtures.ts';
import { deskItems } from './items.ts';

const factory = { address: `0x${'ab'.repeat(20)}`, initCodeHash: `0x${'cd'.repeat(32)}` } as const;
const desk = (deposits: ReturnType<typeof deposit>[], depositFactories: readonly (typeof factory)[] = [factory]) =>
  deskItems({ deposits, records: [], customers: [alice, bob], treasury, depositFactories });
const fromAddress = (id: bigint) =>
  deposit({ sourceChain: 0, sender: depositAddress(factory, id), hookCustomerId: id });

describe('a deposit that came through a deposit address', () => {
  it('shows a paid arrival as attributed via the deposit address', () => {
    const [item] = desk([fromAddress(258n)]);
    expect(item).toMatchObject({ status: 'paid', customerId: 258n, via: 'hook, via deposit address' });
  });

  it('keeps the plain label for a burn from any other sender', () => {
    const [item] = desk([deposit({ sourceChain: 0, hookCustomerId: 258n })]);
    expect(item).toMatchObject({ status: 'paid', via: 'hook' });
  });

  it('knows an address of an older factory too', () => {
    const older = { ...factory, address: `0x${'12'.repeat(20)}` } as const;
    const [item] = desk([{ ...fromAddress(258n), sender: depositAddress(older, 258n) }], [factory, older]);
    expect(item).toMatchObject({ via: 'hook, via deposit address' });
  });

  it('is not suggested a refund when it is an unmatched deposit, and says why', () => {
    const [item] = desk([fromAddress(999n)]);
    expect(item).toMatchObject({ status: 'stray', choice: { kind: 'review' } });
    expect(item?.status === 'stray' && item.exception.explanation).toContain(
      'a refund would go back to the deposit contract and be swept again',
    );
  });

  it('would have been suggested a refund without the factory on record', () => {
    const [item] = desk([fromAddress(999n)], []);
    expect(item).toMatchObject({ status: 'stray', choice: { kind: 'refund' } });
  });
});
