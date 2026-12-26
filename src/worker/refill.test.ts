import { describe, expect, it, vi } from 'vitest';
import { StrKey } from '@stellar/stellar-sdk/base';
import {
  bytesToHex,
  decodeFunctionData,
  hexToBytes,
  pad,
  parseAbi,
  parseTransaction,
  toEventSelector,
  toHex,
  type Hex,
} from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { parseCustomerHook } from '../guard/hook.ts';
import { planBurn, type BurnCall } from '../burn/plan.ts';
import { liveRefill, recentBurns, refillSandbox, type RefillDeps } from './refill.ts';
import { sharedStrays } from './strays.ts';
import { stray } from '../web/testing.ts';
import { CHAINS } from '../burn/chains.ts';
import { FAST_FINALITY } from '../burn/fee.ts';
import sandboxSender from '../../data/sandbox-sender.json' with { type: 'json' };

const RECEIVER = 'CBQC4IJRPQKJCBIPXLLQ7VFNQKR2COS4O4SD2C7BQNLZXD43HFAIFE7X';
const HOUR = 3_600_000;
const FIRST_RUN = 40 * HOUR;
const idOf = ({ hookData }: { hookData: Hex }): bigint | undefined => parseCustomerHook(hexToBytes(hookData));

const HEAD = 10_000n;
const burnsAgo = (count: number, age: bigint) => (): Promise<bigint[]> =>
  Promise.resolve(Array.from({ length: count }, (_, i) => HEAD - age - BigInt(i) * 60n));

function deps(over: Partial<RefillDeps> = {}): RefillDeps & { send: ReturnType<typeof vi.fn> } {
  return {
    openStrays: () => Promise.resolve(0),
    waiting: () => Promise.resolve(false),
    head: () => Promise.resolve(HEAD),
    visitorBurns: () => Promise.resolve([]),
    feeBps: () => Promise.resolve(1.3),
    balance: () => Promise.resolve(20_000_000n),
    send: vi.fn(() => Promise.resolve(`0x${'ab'.repeat(32)}` as const)),
    ...over,
  } as RefillDeps & { send: ReturnType<typeof vi.fn> };
}

describe('the live refill RPC', () => {
  it('reads the chain table RPC when no setting names one', async () => {
    const urls: string[] = [];
    vi.stubGlobal('fetch', (input: unknown) => {
      urls.push(input instanceof Request ? input.url : String(input));
      return Promise.reject(new Error('stop'));
    });
    const live = liveRefill(
      { EVM_PRIVATE_KEY: `0x${'11'.repeat(32)}` },
      sharedStrays(() => Promise.resolve([])),
    );
    await live.balance().catch(() => undefined);
    vi.unstubAllGlobals();
    expect(urls[0]?.replace(/\/$/, '')).toBe(CHAINS['ethereum-sepolia'].rpc);
  });
});

describe('the live refill log query', () => {
  it('asks for the fast burns of its own key on the TokenMessenger over the last 7200 blocks', async () => {
    const key = `0x${'11'.repeat(32)}` as const;
    const queries: { address: string; topics: unknown[]; fromBlock: Hex; toBlock: Hex }[] = [];
    vi.stubGlobal('fetch', async (input: string | URL | Request, init?: RequestInit) => {
      const { id, method, params } = (await new Request(input, init).json()) as {
        id: number;
        method: string;
        params?: unknown[];
      };
      if (method === 'eth_getLogs') queries.push(params?.[0] as (typeof queries)[number]);
      return Response.json({ jsonrpc: '2.0', id, result: method === 'eth_blockNumber' ? toHex(100_000n) : [] });
    });
    await recentBurns(
      liveRefill(
        { EVM_PRIVATE_KEY: key },
        sharedStrays(() => Promise.resolve([])),
      ),
    );
    vi.unstubAllGlobals();
    const topics = [
      toEventSelector('DepositForBurn(address,uint256,address,bytes32,uint32,bytes32,bytes32,uint256,uint32,bytes)'),
      null,
      pad(privateKeyToAccount(key).address).toLowerCase(),
      pad(toHex(FAST_FINALITY)),
    ];
    let next = 92_800n;
    for (const query of queries) {
      expect(query.address).toBe(CHAINS['ethereum-sepolia'].tokenMessenger);
      expect(query.topics).toEqual(topics);
      expect(BigInt(query.fromBlock)).toBe(next);
      next = BigInt(query.toBlock) + 1n;
    }
    expect(next).toBe(100_001n);
  });
});

describe('the live refill approval', () => {
  it('approves 50 USDC for the TokenMessenger when the allowance is short', async () => {
    const sent: Hex[] = [];
    const hash = `0x${'ab'.repeat(32)}`;
    vi.stubGlobal('fetch', async (input: string | URL | Request, init?: RequestInit) => {
      const { id, method, params } = (await new Request(input, init).json()) as {
        id: number;
        method: string;
        params?: unknown[];
      };
      if (method === 'eth_sendRawTransaction') sent.push(params?.[0] as Hex);
      const results: Record<string, unknown> = {
        eth_chainId: '0xaa36a7',
        eth_call: toHex(sent.length === 0 ? 0n : 50_000_000n, { size: 32 }),
        eth_getTransactionCount: '0x0',
        eth_estimateGas: '0x30d40',
        eth_maxPriorityFeePerGas: '0x1',
        eth_getBlockByNumber: { number: '0x1', baseFeePerGas: '0x1', timestamp: '0x1', transactions: [] },
        eth_sendRawTransaction: hash,
        eth_getTransactionReceipt: { status: '0x1', blockNumber: '0x1', transactionHash: hash, logs: [] },
        eth_blockNumber: '0x2',
      };
      return Response.json({
        jsonrpc: '2.0',
        id,
        ...(method in results ? { result: results[method] } : { error: { code: -32601, message: 'unknown method' } }),
      });
    });
    const plan = planBurn({ chain: 'ethereum-sepolia', amount: '1', receiver: RECEIVER, customerId: 1n });
    if (!plan.ok) throw new Error('plan refused');
    await liveRefill(
      { EVM_PRIVATE_KEY: `0x${'11'.repeat(32)}` },
      sharedStrays(() => Promise.resolve([])),
    ).send(plan.call);
    vi.unstubAllGlobals();
    const approve = decodeFunctionData({
      abi: parseAbi(['function approve(address spender, uint256 amount)']),
      data: parseTransaction(sent[0] ?? '0x').data ?? '0x',
    });
    expect(approve.args).toEqual([CHAINS['ethereum-sepolia'].tokenMessenger, 50_000_000n]);
  });
});

const relayerStray = (over: Parameters<typeof stray>[0] = {}): ReturnType<typeof stray> =>
  stray({ sender: sandboxSender.address, hookCustomerId: 443n, amount: 13_500_000n, ...over });

const liveWith = (...items: ReturnType<typeof stray>[]): RefillDeps =>
  liveRefill(
    { EVM_PRIVATE_KEY: `0x${'11'.repeat(32)}` },
    sharedStrays(() => Promise.resolve(items)),
  );

describe('the live refill cap', () => {
  it('counts the relayer burns and ignores the rest', async () => {
    const live = liveWith(stray({ sender: sandboxSender.address }), stray({ txHash: 'b'.repeat(64) }));
    expect(await live.openStrays()).toBe(1);
  });

  it('counts only a 1.35 USDC deposit for ID 443 from the relayer as waiting', async () => {
    expect(await liveWith(relayerStray()).waiting()).toBe(true);
    expect(await liveWith(relayerStray({ amount: 10_000_000n })).waiting()).toBe(false);
    expect(await liveWith(relayerStray({ amount: 13_499_999n })).waiting()).toBe(false);
    expect(await liveWith(relayerStray({ hookCustomerId: 999n })).waiting()).toBe(false);
    expect(await liveWith(stray({ hookCustomerId: 443n, amount: 13_500_000n })).waiting()).toBe(false);
  });
});

describe('the sandbox refill', () => {
  it('burns 1.35 USDC fast for ID 443 as soon as none is waiting, not only at the top of the hour', async () => {
    const d = deps();
    await refillSandbox(d, RECEIVER, FIRST_RUN + 25 * 60_000);
    expect(d.send).toHaveBeenCalledOnce();
    const [call] = d.send.mock.calls[0] as [BurnCall];
    expect(call).toMatchObject({
      chain: 'ethereum-sepolia',
      mintRecipient: bytesToHex(StrKey.decodeContract(RECEIVER)),
      minFinalityThreshold: FAST_FINALITY,
    });
    expect(call.amount - call.maxFee).toBeGreaterThanOrEqual(1_350_000n);
    expect(idOf(call)).toBe(443n);
  });

  it.each([
    ['a deposit is waiting', { waiting: () => Promise.resolve(true) }, 'is waiting'],
    ['an earlier payment has not arrived', { unarrived: () => Promise.resolve(true) }, 'not arrived yet'],
    ['10 sends were made today', { visitorBurns: burnsAgo(10, 100n) }, 'kept for visitors'],
    ['a payment left under 10 minutes ago', { visitorBurns: burnsAgo(1, 49n) }, 'under 10 minutes'],
    ['the key holds too little', { balance: () => Promise.resolve(1_350_000n) }, 'too little'],
  ])('sends nothing when %s', async (_name, over, line) => {
    const d = deps(over);
    await expect(refillSandbox(d, RECEIVER, FIRST_RUN)).resolves.toContain(line);
    expect(d.send).not.toHaveBeenCalled();
  });

  it('holds back after an approval and says why', async () => {
    const d = deps({ justApproved: () => Promise.resolve(true) });
    await expect(refillSandbox(d, RECEIVER, FIRST_RUN)).resolves.toContain('an approval was sent under 10 minutes ago');
    expect(d.send).not.toHaveBeenCalled();
  });

  it.each([
    ['the quiet time is over', () => Promise.resolve(false)],
    ['the approval time cannot be read', () => Promise.reject(new Error('gate down'))],
  ])('sends when %s', async (_name, justApproved) => {
    const d = deps({ justApproved });
    await refillSandbox(d, RECEIVER, FIRST_RUN);
    expect(d.send).toHaveBeenCalledOnce();
  });

  it('still sends after nine sends today, once 10 minutes have passed', async () => {
    const d = deps({ visitorBurns: burnsAgo(9, 50n) });
    await refillSandbox(d, RECEIVER, FIRST_RUN);
    expect(d.send).toHaveBeenCalledOnce();
  });

  it('looks only on every fifth one-minute run', async () => {
    const d = deps();
    for (let run = 0; run < 60; run += 1) await refillSandbox(d, RECEIVER, FIRST_RUN + run * 60_000);
    expect(d.send).toHaveBeenCalledTimes(12);
  });
});
