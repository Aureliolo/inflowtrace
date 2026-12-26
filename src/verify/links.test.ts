import { describe, expect, it } from 'vitest';
import { citationsIn } from './links.ts';

const h = (digit: string): string => digit.repeat(64);

describe('the transaction link finder', () => {
  it('reads each explorer once per transaction and marks the refused ones by their section or row', () => {
    const sample = [
      `[paid](https://stellar.expert/explorer/testnet/tx/${h('a')}) and a payment that was refused`,
      `[burn](https://sepolia.basescan.org/tx/0x${h('b')}), [main](https://etherscan.io/tx/0x${h('c')})`,
      `[mainnet](https://horizon.stellar.org/transactions/${h('d')}/operations)`,
      `[contract](https://stellar.expert/explorer/testnet/contract/CDU5) [elsewhere](https://example.com/tx/0x${h('9')})`,
      `| The contracts refuse attacks | [again](https://stellar.expert/explorer/public/tx/${h('e')}) |`,
      '## Attacks sent and refused',
      `| A stranger pays | [no](https://stellar.expert/explorer/testnet/tx/${h('f')}) |`,
      '## Refunds',
      `| Refused, with a question | [yes](https://stellar.expert/explorer/testnet/tx/${h('1')}) |`,
    ].join('\n');
    const found = citationsIn([
      { name: 'README.md', text: sample },
      { name: 'docs/a.md', text: `https://stellar.expert/explorer/testnet/tx/${h('a')}` },
    ]);
    expect(found.map((c) => [c.network, c.hash.slice(-1), c.refused, c.files.length])).toEqual([
      ['stellar-testnet', 'a', false, 2],
      ['base-sepolia', 'b', false, 1],
      ['ethereum', 'c', false, 1],
      ['stellar-public', 'd', false, 1],
      ['stellar-public', 'e', true, 1],
      ['stellar-testnet', 'f', true, 1],
      ['stellar-testnet', '1', false, 1],
    ]);
  });
});
