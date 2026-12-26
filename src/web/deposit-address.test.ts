import {
  custom,
  encodeAbiParameters,
  encodeEventTopics,
  erc20Abi,
  pad,
  zeroAddress,
  type Address,
  type Hex,
  type Log,
} from 'viem';
import { describe, expect, it, vi } from 'vitest';
import { CHAINS, STELLAR_DOMAIN } from '../burn/chains.ts';
import type { Deposit } from '../recovery/types.ts';
import {
  MESSAGE_RECEIVED,
  findSweep,
  openSource,
  paysDepositAddress,
  type OpenSource,
  type SourceTx,
} from './deposit-address.ts';
import { lookUp, type Reads } from './deposit-model.ts';
import { resultHtml } from './deposit-view.ts';
import { depositAddressOf } from './pay-model.ts';
import { config } from './testing.ts';

const CHAIN = 'ethereum-sepolia';
const PAID: Hex = `0x${'7'.repeat(64)}`;
const SWEEP: Hex = `0x${'8'.repeat(64)}`;
const ADDRESS = depositAddressOf(config.deployments, CHAIN, 43n) ?? '0x';
const FOREIGN: Address = `0x${'9'.repeat(40)}`;

const transfer = (to: Address, value: bigint): Log => ({
  address: CHAINS[CHAIN].usdc,
  topics: encodeEventTopics({ abi: erc20Abi, eventName: 'Transfer', args: { from: FOREIGN, to } }) as [Hex, ...Hex[]],
  data: encodeAbiParameters([{ type: 'uint256' }], [value]),
  blockHash: pad('0x1'),
  blockNumber: 100n,
  logIndex: 3,
  transactionHash: PAID,
  transactionIndex: 0,
  removed: false,
});

const source = (over: Partial<SourceTx> & { to?: Address; value?: bigint } = {}): SourceTx => ({
  block: 100n,
  logs: [transfer(over.to ?? ADDRESS, over.value ?? 2_000_000n)],
  head: () => Promise.resolve(150n),
  sent: () => Promise.resolve([]),
  balance: () => Promise.resolve(over.value ?? 2_000_000n),
  ...over,
});

const on =
  (tx: SourceTx): OpenSource =>
  (chain) =>
    Promise.resolve(chain === CHAIN ? tx : undefined);

const reply = (status: number, body: unknown) => ({ ok: status === 200, status, json: () => Promise.resolve(body) });

const reads = (open: OpenSource, sweepKnown = true): Reads => ({
  iris: (url) =>
    Promise.resolve(
      sweepKnown && url.includes('/0?') && url.includes(SWEEP)
        ? reply(200, {
            messages: [
              {
                message: '0x',
                status: 'complete',
                destinationMintTxHash: 'd'.repeat(64),
                decodedMessage: { decodedMessageBody: { amount: '2000000' } },
              },
            ],
          })
        : reply(404, {}),
    ),
  rpc: () => Promise.reject(new Error('unused')),
  sourceTime: () => Promise.resolve(1),
  code: () => Promise.resolve(undefined),
  open,
});

const shown = async (from: Reads): Promise<string> => resultHtml(await lookUp(from, config, PAID, []));

const swept = () => source({ sent: () => Promise.resolve([{ tx: SWEEP, block: 101n, index: 0 }]) });

describe('a plain transfer', () => {
  it('knows the deposit address of an earlier Test mode pair', async () => {
    const main = { ...config.deployments, history: [] };
    const factory = main.depositFactory;
    if (!factory || !main.sandbox) throw new Error('no factory or Test mode pair');
    const old = { ...main.sandbox, depositFactory: { ...factory, address: FOREIGN } };
    const earlier = { ...config, deployments: { ...main, sandbox: { ...main.sandbox, history: [old] } } };
    const to = depositAddressOf(old, CHAIN, 43n) ?? '0x';
    expect(await paysDepositAddress(on(source({ to })), earlier, CHAIN, PAID)).toBe(true);
  });

  it('follows the sweep to the arrival on Stellar', async () => {
    const html = await shown(reads(on(swept())));
    expect(html).toContain('Arrived on Stellar');
    expect(html).toContain('moved on to Stellar. Everything the address held moved together');
    expect(html).toContain('Sent from Ethereum Sepolia');
    expect(html).not.toContain('Onward transaction');
    expect(html).toContain('Amount moved on');
    expect(html).toContain('Your amount</dt><dd>2.00 USDC');
    expect(html).toContain(`sepolia.etherscan.io/tx/${SWEEP}`);
    expect(html).not.toContain('customer ID 43');
  });

  it('says swept while Circle does not know the sweep yet', async () => {
    const html = await shown(reads(on(swept()), false));
    expect(html).toContain('Left the deposit address, on its way to Stellar');
    expect(html).toContain('It has left the deposit address and not arrived yet.');
  });

  it('says received and not swept yet', async () => {
    const html = await shown(reads(on(source())));
    expect(html).toContain('It has not moved on to Stellar yet.');
    expect(html).toContain('Check again');
    expect(html).not.toContain(ADDRESS);
  });

  it('says what a small amount waits for', async () => {
    expect(await shown(reads(on(source({ value: 500_000n }))))).toContain('at least 1.001002 USDC');
  });

  it('does not take an earlier send out of the address for the sweep', async () => {
    const earlier = source({ sent: () => Promise.resolve([{ tx: SWEEP, block: 100n, index: 1 }]) });
    expect(await shown(reads(on(earlier)))).toContain('It has not moved on to Stellar yet.');
  });

  it('does not guess when the reads do not reach the head', async () => {
    const sent = vi.fn(() => Promise.resolve([]));
    const html = await shown(reads(on(source({ head: () => Promise.resolve(1_000_000n), sent }))));
    expect(html).toContain('cannot tell whether it has moved on');
    expect(sent).toHaveBeenCalledTimes(10);
  });

  it('does not guess when the address holds less and no sweep is found', async () => {
    const html = await shown(reads(on(source({ balance: () => Promise.resolve(0n) }))));
    expect(html).toContain('cannot tell whether it has moved on');
  });

  it('says so when a transaction moved no USDC', async () => {
    const html = await shown(reads(on(source({ logs: [] }))));
    expect(html).toContain('No USDC moved in this transaction');
    expect(html).not.toContain('Check again');
  });

  it('only says a small payment may be waiting when the search does not reach the head', async () => {
    const old = source({
      value: 500_000n,
      head: () => Promise.resolve(1_000_000n),
      sent: (_, from, to) =>
        Promise.resolve(from <= 900_000n && 900_000n <= to ? [{ tx: SWEEP, block: 900_000n, index: 0 }] : []),
    });
    const html = await shown(reads(on(old)));
    expect(html).toContain('May still be waiting at the deposit address');
    expect(html).toContain('or it may have moved on already');
    expect(html).not.toContain('It moves on once');
  });

  it('finds a Fuji sweep made 90,000 blocks after the payment', async () => {
    const late = source({
      head: () => Promise.resolve(100_099n),
      sent: (_, from, to) =>
        Promise.resolve(from <= 90_100n && 90_100n <= to ? [{ tx: SWEEP, block: 90_100n, index: 0 }] : []),
    });
    const payment = {
      chain: 'avalanche-fuji',
      source: late,
      tx: pad('0x01'),
      to: ADDRESS,
      amount: 1n,
      more: false,
      block: 100n,
      index: 0,
    } as const;
    expect(await findSweep(payment)).toEqual({ kind: 'swept', tx: SWEEP });
  });

  it('says so when a transaction pays two deposit addresses', async () => {
    const two = source({ logs: [transfer(ADDRESS, 2_000_000n), transfer(ADDRESS, 3_000_000n)] });
    expect(await shown(reads(on(two)))).toContain('more than one payment');
  });

  it('says a transfer to another address did not come here', async () => {
    const html = await shown(reads(on(source({ to: FOREIGN }))));
    expect(html).toContain('This payment did not go to an Inflowtrace address.');
  });

  const mintLog = (to: Address): Log => ({
    ...transfer(to, 2_000_000n),
    topics: encodeEventTopics({ abi: erc20Abi, eventName: 'Transfer', args: { from: zeroAddress, to } }) as [
      Hex,
      ...Hex[],
    ],
  });
  const NONCE = pad('0x5');
  const received: Log = {
    ...transfer(FOREIGN, 0n),
    address: CHAINS[CHAIN].messageTransmitter,
    topics: encodeEventTopics({
      abi: [MESSAGE_RECEIVED],
      eventName: 'MessageReceived',
      args: { caller: FOREIGN, nonce: NONCE, finalityThresholdExecuted: 2000 },
    }) as [Hex, ...Hex[]],
    data: encodeAbiParameters(
      [{ type: 'uint32' }, { type: 'bytes32' }, { type: 'bytes' }],
      [STELLAR_DOMAIN, pad('0x1'), '0x'],
    ),
  };
  const REFUND = 'a'.repeat(64);
  const minted = (logs: Log[]): Reads => ({
    ...reads(on(source({ logs }))),
    iris: (url) =>
      Promise.resolve(url.includes(`/27?nonce=${NONCE}`) ? reply(200, { sourceTxHash: REFUND }) : reply(404, {})),
  });

  it('says which deposit a received refund sent back, and leads to it', async () => {
    const paid: Deposit = {
      txHash: 'b'.repeat(64),
      ledgerTime: 1,
      sourceChain: 0,
      sender: FOREIGN,
      amount: 1n,
      asset: 'USDC',
      destination: config.deployments.treasury.id,
      memo: null,
      hookCustomerId: null,
      chain: { network: 'testnet', ledger: 1, eventId: 'e', settled: { kind: 'refund', txHash: REFUND } },
    };
    const html = resultHtml(await lookUp(minted([mintLog(FOREIGN), received]), config, PAID, [paid]));
    expect(html).toContain('<h2>This is a refund</h2>');
    expect(html).toContain(`href="deposit.html?tx=${paid.txHash}"`);
    expect(html).not.toContain('did not go to');
  });

  it('says plainly that a mint it cannot trace brought USDC to a wallet', async () => {
    const html = await shown(minted([mintLog(FOREIGN)]));
    expect(html).toContain('This transaction brought USDC to a wallet');
    expect(html).toContain('Paste the hash of your payment.');
    expect(html).not.toContain('did not go to');
  });

  it('reports a Circle that does not answer for a received refund', async () => {
    const down: Reads = {
      ...minted([mintLog(FOREIGN), received]),
      iris: (url) => Promise.resolve(reply(url.includes('/27?') ? 500 : 404, {})),
    };
    await expect(shown(down)).rejects.toMatchObject({ failure: 'iris-down' });
  });

  it('reports a receipt that cannot be read', async () => {
    const open: OpenSource = () => Promise.reject(new Error('down'));
    await expect(shown(reads(open))).rejects.toMatchObject({ failure: 'source-down' });
  });

  it('asks the second node for a receipt the first no longer keeps', async () => {
    const node = (result: unknown) => custom({ request: () => Promise.resolve(result) }, { retryCount: 0 });
    const receipt = { blockNumber: '0x64', logs: [], status: '0x1', type: '0x2' };
    const found = await openSource(CHAIN, PAID, [node(null), node(receipt)]);
    expect(found?.block).toBe(100n);
    expect(await openSource(CHAIN, PAID, [node(null), node(null)])).toBeUndefined();
  });
});
