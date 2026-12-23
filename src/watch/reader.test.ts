import { custom, encodeAbiParameters, encodeEventTopics, parseAbiItem, toHex, type Hex } from 'viem';
import { describe, expect, it } from 'vitest';
import { CHAINS } from '../burn/chains.ts';
import { evmReader, receiverBytes32 } from './reader.ts';

const RECEIVER = 'CC2C5QDACCF6QQE5NFFUHTPU4HSG4ELXEAXKQXHILY55BIPJ5OPCTDVW';
const event = parseAbiItem(
  'event DepositForBurn(address indexed burnToken, uint256 amount, address indexed depositor, bytes32 mintRecipient, uint32 destinationDomain, bytes32 destinationTokenMessenger, bytes32 destinationCaller, uint256 maxFee, uint32 indexed minFinalityThreshold, bytes hookData)',
);
const DEPOSITOR = '0x9ef2513068b57e791e193d9bb176216ca7182fc6';
const ZERO = `0x${'00'.repeat(32)}` as const;

function log(
  n: number,
  mintRecipient: Hex,
  destinationDomain: number,
  hookData: Hex,
  destinationCaller: Hex = mintRecipient,
) {
  const topics = encodeEventTopics({
    abi: [event],
    eventName: 'DepositForBurn',
    args: { burnToken: CHAINS['base-sepolia'].usdc, depositor: DEPOSITOR, minFinalityThreshold: 1000 },
  });
  const data = encodeAbiParameters(
    [
      { type: 'uint256' },
      { type: 'bytes32' },
      { type: 'uint32' },
      { type: 'bytes32' },
      { type: 'bytes32' },
      { type: 'uint256' },
      { type: 'bytes' },
    ],
    [1_000_130n, mintRecipient, destinationDomain, ZERO, destinationCaller, 157n, hookData],
  );
  const hash = `0x${String(n).repeat(64)}`;
  return {
    address: CHAINS['base-sepolia'].tokenMessenger,
    topics,
    data,
    blockNumber: toHex(n),
    blockHash: hash,
    transactionHash: hash,
    transactionIndex: '0x0',
    logIndex: '0x0',
    removed: false,
  };
}

describe('evmReader', () => {
  const ours = receiverBytes32(RECEIVER);
  const logs = [
    log(1, ours, 27, '0x000000000000002b'),
    log(2, ZERO, 27, '0x000000000000002b'),
    log(3, ours, 0, '0x000000000000002b'),
    log(4, ours, 27, '0xabcd'),
    log(5, ours, 27, '0x000000000000002b', ('0x' + '11'.repeat(32)) as Hex),
    log(6, ours, 27, '0x000000000000002b', ZERO),
  ];
  const params: unknown[] = [];
  const transport = custom({
    request({ method, params: p }: { method: string; params?: unknown }) {
      if (method === 'eth_getLogs') {
        params.push(p);
        return Promise.resolve(logs);
      }
      if (method === 'eth_blockNumber') return Promise.resolve('0x64');
      if (method === 'eth_getBlockByNumber')
        return Promise.resolve({
          number: '0x5',
          hash: `0x${'5'.repeat(64)}`,
          timestamp: '0x6580f9d0',
          transactions: [],
        });
      return Promise.reject(new Error(`unexpected ${method}`));
    },
  });

  it('keeps only burns to our receiver on the Stellar domain that no other address must call, and reads the customer from the hook', async () => {
    const reader = evmReader('base-sepolia', ours, { transport });
    const found = await reader.burns(1n, 9n);
    expect(found.map(({ tx, block, amount, customerId }) => ({ tx, block, amount, customerId }))).toEqual([
      { tx: `0x${'1'.repeat(64)}`, block: 1n, amount: 1_000_130n, customerId: 43n },
      { tx: `0x${'4'.repeat(64)}`, block: 4n, amount: 1_000_130n, customerId: undefined },
      { tx: `0x${'6'.repeat(64)}`, block: 6n, amount: 1_000_130n, customerId: 43n },
    ]);
    expect(params[0]).toEqual([
      expect.objectContaining({ address: CHAINS['base-sepolia'].tokenMessenger, fromBlock: '0x1', toBlock: '0x9' }),
    ]);
    await expect(reader.head()).resolves.toBe(100n);
  });

  it('gives the time of a block in seconds', async () => {
    await expect(evmReader('base-sepolia', ours, { transport }).time(5n)).resolves.toBe(0x6580f9d0);
  });
});
