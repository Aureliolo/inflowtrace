import { describe, expect, it, vi } from 'vitest';
import { StrKey } from '@stellar/stellar-sdk/base';
import { bytesToHex, decodeFunctionData, hexToBytes, parseAbi, parseTransaction, toHex, type Hex } from 'viem';
import { parseCustomerHook } from '../guard/hook.ts';
import { planBurn, type BurnCall } from '../burn/plan.ts';
import { liveRefill, refillSandbox, type RefillDeps } from './refill.ts';
import { sharedStrays } from './strays.ts';
import { stray } from '../web/testing.ts';
import { CHAINS } from '../burn/chains.ts';
import sandboxSender from '../../data/sandbox-sender.json' with { type: 'json' };

const RECEIVER = 'CBQC4IJRPQKJCBIPXLLQ7VFNQKR2COS4O4SD2C7BQNLZXD43HFAIFE7X';
const HOUR = 3_600_000;
const FIRST_RUN = 40 * HOUR;
const idOf = ({ hookData }: { hookData: Hex }): bigint | undefined => parseCustomerHook(hexToBytes(hookData));

function deps(open: number, balance: bigint, newestAgeS?: number): RefillDeps & { send: ReturnType<typeof vi.fn> } {
  return {
    openStrays: () => Promise.resolve(open),
    newestOpenAt: () => Promise.resolve(newestAgeS === undefined ? undefined : FIRST_RUN / 1000 - newestAgeS),
    balance: () => Promise.resolve(balance),
    send: vi.fn(() => Promise.resolve(`0x${'ab'.repeat(32)}` as const)),
  };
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

describe('the live refill cap', () => {
  it('counts the relayer burns and ignores the rest', async () => {
    const strays = sharedStrays(() =>
      Promise.resolve([stray({ sender: sandboxSender.address }), stray({ txHash: 'b'.repeat(64) })]),
    );
    const live = liveRefill({ EVM_PRIVATE_KEY: `0x${'11'.repeat(32)}` }, strays);
    expect(await live.openStrays()).toBe(1);
    expect(await live.newestOpenAt?.()).toBe(stray({ sender: sandboxSender.address }).deposit.ledgerTime);
  });

  it('leaves a visitor slot once a renewal burn has landed beside the old deposit', async () => {
    const now = Date.now() / 1000;
    const strays = sharedStrays(() =>
      Promise.resolve([
        stray({ sender: sandboxSender.address, ledgerTime: now - 4.5 * 3600 }),
        stray({ txHash: 'b'.repeat(64), sender: sandboxSender.address, ledgerTime: now - 600 }),
      ]),
    );
    const live = liveRefill({ EVM_PRIVATE_KEY: `0x${'11'.repeat(32)}` }, strays);
    expect(await live.openStrays()).toBe(1);
  });
});

describe('the sandbox refill', () => {
  it('burns 1 USDC to the sandbox receiver with an unissued hook id when no stray is open', async () => {
    const d = deps(0, 20_000_000n);
    await refillSandbox(d, RECEIVER, FIRST_RUN);
    expect(d.send).toHaveBeenCalledOnce();
    const [call] = d.send.mock.calls[0] as [BurnCall];
    expect(call).toMatchObject({
      amount: 1_000_000n,
      chain: 'ethereum-sepolia',
      mintRecipient: bytesToHex(StrKey.decodeContract(RECEIVER)),
    });
    expect([443n, 888n, 999n]).toContain(idOf(call));
  });

  it('keeps one slot free for a visitor: sends nothing when one stray is open', async () => {
    const d = deps(1, 20_000_000n);
    await expect(refillSandbox(d, RECEIVER, FIRST_RUN)).resolves.toContain('1 open strays');
    expect(d.send).not.toHaveBeenCalled();
  });

  it('renews a lone open deposit once it is older than 4 hours', async () => {
    const d = deps(1, 20_000_000n, 4 * 3600 + 1);
    await refillSandbox(d, RECEIVER, FIRST_RUN);
    expect(d.send).toHaveBeenCalledOnce();
  });

  it('keeps a lone open deposit that is 4 hours old or less', async () => {
    const d = deps(1, 20_000_000n, 4 * 3600);
    await refillSandbox(d, RECEIVER, FIRST_RUN);
    expect(d.send).not.toHaveBeenCalled();
  });

  it('does not renew when the key holds under 1 USDC', async () => {
    const d = deps(1, 999_999n, 5 * 3600);
    await expect(refillSandbox(d, RECEIVER, FIRST_RUN)).resolves.toContain('under 1 USDC');
    expect(d.send).not.toHaveBeenCalled();
  });

  it('sends nothing when two strays are already open', async () => {
    const d = deps(2, 20_000_000n);
    await expect(refillSandbox(d, RECEIVER, FIRST_RUN)).resolves.toContain('2 open strays');
    expect(d.send).not.toHaveBeenCalled();
  });

  it('sends nothing when the key holds under 1 USDC', async () => {
    const d = deps(0, 999_999n);
    await expect(refillSandbox(d, RECEIVER, FIRST_RUN)).resolves.toContain('under 1 USDC');
    expect(d.send).not.toHaveBeenCalled();
  });

  it('keeps sending down to the last USDC', async () => {
    const d = deps(0, 1_000_000n);
    await refillSandbox(d, RECEIVER, FIRST_RUN);
    expect(d.send).toHaveBeenCalledOnce();
  });

  it('burns at most once in any hour of one-minute runs', async () => {
    const d = deps(0, 20_000_000n);
    for (let run = 0; run < 60; run += 1) await refillSandbox(d, RECEIVER, FIRST_RUN + run * 60_000);
    expect(d.send).toHaveBeenCalledOnce();
  });

  it('cycles the hook id from hour to hour', async () => {
    const d = deps(0, 20_000_000n);
    for (let hour = 0; hour < 3; hour += 1) await refillSandbox(d, RECEIVER, FIRST_RUN + hour * HOUR);
    const ids = d.send.mock.calls.map(([call]) => idOf(call as BurnCall));
    expect(new Set(ids)).toEqual(new Set([443n, 888n, 999n]));
  });
});
