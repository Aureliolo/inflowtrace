import { privateKeyToAccount } from 'viem/accounts';
import { custom, decodeFunctionData, parseAbi, parseTransaction, toHex, type Hex } from 'viem';
import { CHAINS } from './chains.ts';
import { describe, expect, it } from 'vitest';
import { planBurn } from './plan.ts';
import { BurnRevertedError, BurnSentError, sendBurn, submitBurn } from './send.ts';

const KEY = '0x0123456789012345678901234567890123456789012345678901234567890123';
const HASH = `0x${'ab'.repeat(32)}` as const;
const RECEIVER = 'CC2C5QDACCF6QQE5NFFUHTPU4HSG4ELXEAXKQXHILY55BIPJ5OPCTDVW';
const call = (() => {
  const plan = planBurn({ chain: 'ethereum-sepolia', amount: '1', receiver: RECEIVER, customerId: 1n });
  if (!plan.ok) throw new Error('plan refused');
  return plan.call;
})();
const erc20 = parseAbi([
  'function allowance(address,address) view returns (uint256)',
  'function approve(address spender, uint256 amount) returns (bool)',
]);
const messenger = parseAbi([
  'function depositForBurnWithHook(uint256 amount, uint32 destinationDomain, bytes32 mintRecipient, address burnToken, bytes32 destinationCaller, uint256 maxFee, uint32 minFinalityThreshold, bytes hookData)',
]);

type Failures = Partial<Record<'simulate' | 'estimate' | 'send' | 'wallet', { times: number; message: string }>>;

function fakeChain(
  allowance: bigint,
  chainId = '0xaa36a7',
  staleReads = 0,
  status = '0x1',
  mined = true,
  fail: Failures = {},
  pending = { before: 0, after: 0 },
) {
  let stale = staleReads;
  const methods: string[] = [];
  const sent: Hex[] = [];
  const calls: Hex[] = [];
  const failing = (step: keyof Failures): Promise<never> | undefined => {
    const failure = fail[step];
    return (sent.length > 0 || allowance >= call.amount) && failure && failure.times-- > 0
      ? Promise.reject(new Error(failure.message))
      : undefined;
  };
  const transport = custom({
    request({ method, params }: { method: string; params?: unknown }) {
      methods.push(method);
      const p = params as unknown[];
      switch (method) {
        case 'eth_chainId':
          return Promise.resolve(chainId);
        case 'eth_call': {
          const data = (p[0] as { data: Hex }).data;
          calls.push(data);
          if (!data.startsWith('0xdd62ed3e')) return failing('simulate') ?? Promise.resolve('0x');
          const approved = sent.length > 0 && stale-- <= 0;
          return Promise.resolve(toHex(approved ? call.amount : allowance, { size: 32 }));
        }
        case 'eth_getTransactionCount':
          return Promise.resolve(toHex(sent.length > 0 ? pending.after : pending.before));
        case 'eth_estimateGas':
          return failing('estimate') ?? Promise.resolve('0x30d40');
        case 'eth_maxPriorityFeePerGas':
          return Promise.resolve('0x1');
        case 'eth_gasPrice':
          return Promise.resolve('0x3b9aca00');
        case 'eth_getBlockByNumber':
          return Promise.resolve({ number: '0x1', baseFeePerGas: '0x3b9aca00', timestamp: '0x1', transactions: [] });
        case 'eth_sendRawTransaction': {
          const failed = failing('send');
          sent.push(p[0] as Hex);
          return failed ?? Promise.resolve(HASH);
        }
        case 'eth_sendTransaction': {
          const failed = failing('wallet');
          sent.push('0x');
          return failed ?? Promise.resolve(HASH);
        }
        case 'eth_getTransactionReceipt':
          return Promise.resolve(
            !mined
              ? null
              : {
                  transactionHash: HASH,
                  status,
                  blockNumber: '0x1',
                  blockHash: HASH,
                  transactionIndex: '0x0',
                  from: '0x0',
                  to: '0x0',
                  cumulativeGasUsed: '0x1',
                  gasUsed: '0x1',
                  effectiveGasPrice: '0x1',
                  logs: [],
                  logsBloom: '0x0',
                  type: '0x2',
                  contractAddress: null,
                },
          );
        default:
          return Promise.reject(new Error(`unexpected ${method}`));
      }
    },
  });
  return { transport, methods, calls, sent };
}

describe('a failure between the approval and the burn', () => {
  const failingChain = (fail: Failures) => fakeChain(0n, '0xaa36a7', 0, '0x1', true, fail);
  const burn = (chain: ReturnType<typeof fakeChain>) =>
    sendBurn(call, { env: { EVM_PRIVATE_KEY: KEY }, transport: chain.transport, pollMs: 0 });

  it.each(['simulate', 'estimate'] as const)('tries the burn again after a failed %s', async (step) => {
    const chain = failingChain({ [step]: { times: 4, message: 'execution reverted' } });
    await expect(burn(chain)).resolves.toBe(HASH);
    expect(chain.sent).toHaveLength(2);
  });

  it.each([
    [0n, 2],
    [call.amount, 1],
  ])(
    'signs one burn only when the node says the nonce is already used (allowance %s)',
    async (allowance, transactions) => {
      const chain = fakeChain(allowance, '0xaa36a7', 0, '0x1', true, { send: { times: 1, message: 'nonce too low' } });
      await expect(burn(chain)).rejects.toBeInstanceOf(BurnSentError);
      expect(chain.sent).toHaveLength(transactions);
    },
  );

  it.each([
    [5, 6],
    [6, 6],
    [9, 9],
  ])('gives the burn the right nonce when the node counts %s after the approval', async (after, nonce) => {
    const chain = fakeChain(0n, '0xaa36a7', 0, '0x1', true, {}, { before: 5, after });
    await burn(chain);
    expect(chain.sent.map((raw) => parseTransaction(raw).nonce)).toEqual([5, nonce]);
  });

  it.each(['simulate', 'estimate'] as const)(
    'does not try again after a failed %s when no approval was sent',
    async (step) => {
      const chain = fakeChain(call.amount, '0xaa36a7', 0, '0x1', true, {
        [step]: { times: 4, message: 'execution reverted' },
      });
      await expect(burn(chain)).rejects.toThrow();
      expect(chain.sent).toHaveLength(0);
    },
  );

  it('gives up after a few tries with nothing sent', async () => {
    const chain = failingChain({ estimate: { times: Infinity, message: 'execution reverted' } });
    const failed: unknown = await burn(chain).catch((error: unknown) => error);
    expect(failed).toBeInstanceOf(Error);
    expect(failed).not.toBeInstanceOf(BurnSentError);
    expect(chain.sent).toHaveLength(1);
  });

  it('never sends a second burn when the first may have gone out', async () => {
    const chain = failingChain({ send: { times: 1, message: 'socket closed' } });
    await expect(burn(chain)).rejects.toBeInstanceOf(BurnSentError);
    expect(chain.sent).toHaveLength(2);
  });

  it('does not ask a wallet twice for the burn', async () => {
    const chain = failingChain({ wallet: { times: 1, message: 'rejected' } });
    await expect(
      submitBurn(call, '0x9eF2513068b57e791e193D9bB176216cA7182Fc6', { transport: chain.transport, pollMs: 0 }),
    ).rejects.toThrow();
    expect(chain.sent).toHaveLength(2);
  });

  it.each([
    [50_000_000n, 50_000_000n],
    [1n, call.amount],
  ])('approves %s when asked, and never less than the burn', async (approveAmount, approved) => {
    const chain = fakeChain(0n);
    await submitBurn(call, privateKeyToAccount(KEY), { transport: chain.transport, approveAmount, pollMs: 0 }).catch(
      () => undefined,
    );
    expect(decodeFunctionData({ abi: erc20, data: parseTransaction(chain.sent[0] ?? '0x').data ?? '0x' }).args[1]).toBe(
      approved,
    );
  });
});

describe('sendBurn', () => {
  it('approves when the allowance is short, then burns and returns the hash', async () => {
    const chain = fakeChain(0n);
    await expect(sendBurn(call, { env: { EVM_PRIVATE_KEY: KEY }, transport: chain.transport })).resolves.toBe(HASH);
    expect(chain.methods.filter((m) => m === 'eth_sendRawTransaction')).toHaveLength(2);
    expect(decodeFunctionData({ abi: erc20, data: chain.calls[0] ?? '0x' }).functionName).toBe('allowance');
  });

  it('waits until the RPC shows the new allowance before simulating the burn', async () => {
    const chain = fakeChain(0n, '0xaa36a7', 3);
    await sendBurn(call, { env: { EVM_PRIVATE_KEY: KEY }, transport: chain.transport, pollMs: 0 });
    expect(chain.calls.filter((data) => data.startsWith('0xdd62ed3e'))).toHaveLength(5);
    expect(chain.methods.filter((m) => m === 'eth_sendRawTransaction')).toHaveLength(2);
  });

  it('gives up when the allowance never shows', async () => {
    const chain = fakeChain(0n, '0xaa36a7', Infinity);
    await expect(
      sendBurn(call, { env: { EVM_PRIVATE_KEY: KEY }, transport: chain.transport, pollMs: 0 }),
    ).rejects.toThrow(/no allowance/);
    expect(chain.sent).toHaveLength(1);
  });

  it.each([
    ['ethereum-sepolia', '0xaa36a7'],
    ['base-sepolia', '0x14a34'],
  ] as const)('sends exactly the planned approve and burn on %s', async (name, chainId) => {
    const planned = planBurn({ chain: name, amount: '1', receiver: RECEIVER, customerId: 1n, maxFee: 5n });
    if (!planned.ok) throw new Error('plan refused');
    const burn = planned.call;
    const chain = fakeChain(0n, chainId);
    await sendBurn(burn, { env: { EVM_PRIVATE_KEY: KEY }, transport: chain.transport });
    const [approveTx, burnTx] = chain.sent.map((raw) => parseTransaction(raw));
    expect(chain.sent).toHaveLength(2);
    const target = CHAINS[name];
    expect(approveTx?.to?.toLowerCase()).toBe(target.usdc.toLowerCase());
    const approve = decodeFunctionData({ abi: erc20, data: approveTx?.data ?? '0x' });
    expect(approve.functionName).toBe('approve');
    expect(approve.args).toEqual([target.tokenMessenger, burn.amount]);
    expect(burnTx?.to?.toLowerCase()).toBe(target.tokenMessenger.toLowerCase());
    const deposit = decodeFunctionData({ abi: messenger, data: burnTx?.data ?? '0x' });
    expect(deposit.functionName).toBe('depositForBurnWithHook');
    expect(deposit.args).toEqual([
      burn.amount,
      27,
      burn.mintRecipient,
      burn.burnToken,
      burn.destinationCaller,
      5n,
      2000,
      burn.hookData,
    ]);
  });

  it.each([
    ['eth_sendRawTransaction', true],
    ['eth_estimateGas', false],
  ])('says the approval may have been sent only when the send itself fails (%s)', async (method, maybe) => {
    const chain = fakeChain(0n);
    const transport = custom({
      request: (args: { method: string; params?: unknown }) =>
        args.method === method ? Promise.reject(new Error('timed out')) : chain.transport({}).request(args),
    });
    const failed = await sendBurn(call, { env: { EVM_PRIVATE_KEY: KEY }, transport }).catch((error: unknown) => error);
    expect(failed).toBeInstanceOf(Error);
    expect(failed instanceof BurnSentError).toBe(maybe);
  });

  it('says the approval may be out when its receipt never comes', async () => {
    const chain = fakeChain(0n, '0xaa36a7', 0, '0x1', false);
    await expect(
      submitBurn(call, privateKeyToAccount(KEY), { transport: chain.transport, receiptTimeoutMs: 50 }),
    ).rejects.toBeInstanceOf(BurnSentError);
    expect(chain.sent).toHaveLength(1);
  });

  it('reports each hash as it is sent, for a wallet account that holds no key', async () => {
    const chain = fakeChain(0n);
    const steps: [string, Hex][] = [];
    await submitBurn(call, '0x9eF2513068b57e791e193D9bB176216cA7182Fc6', {
      transport: chain.transport,
      onStep: (step, hash) => steps.push([step, hash]),
    });
    expect(steps).toEqual([
      ['approve', HASH],
      ['burn', HASH],
    ]);
    expect(chain.methods).toContain('eth_sendTransaction');
  });

  it('says when the wallet is about to be asked for the burn, after the approval', async () => {
    const chain = fakeChain(0n);
    const asked: number[] = [];
    const sends = () => chain.methods.filter((m) => m === 'eth_sendTransaction').length;
    await submitBurn(call, '0x9eF2513068b57e791e193D9bB176216cA7182Fc6', {
      transport: chain.transport,
      pollMs: 0,
      onBurnRequest: () => {
        asked.push(sends());
      },
    });
    expect(asked).toEqual([1]);
    expect(sends()).toBe(2);
  });

  it('skips the approval when the allowance covers the burn', async () => {
    const chain = fakeChain(call.amount);
    await sendBurn(call, { env: { EVM_PRIVATE_KEY: KEY }, transport: chain.transport });
    expect(chain.methods.filter((m) => m === 'eth_sendRawTransaction')).toHaveLength(1);
  });

  it.each([
    [0n, false],
    [call.amount, true],
  ])('says before any wallet request whether the allowance covers the burn (%s)', async (allowance, covers) => {
    const chain = fakeChain(allowance);
    const seen: boolean[] = [];
    await submitBurn(call, '0x9eF2513068b57e791e193D9bB176216cA7182Fc6', {
      transport: chain.transport,
      onAllowance: (enough) => {
        seen.push(enough);
      },
    });
    expect(seen).toEqual([covers]);
  });

  it.each([undefined, '', 'not-a-key'])('refuses a missing or malformed key (%s) without echoing it', async (key) => {
    const chain = fakeChain(0n);
    const attempt = sendBurn(call, { env: { EVM_PRIVATE_KEY: key }, transport: chain.transport });
    await expect(attempt).rejects.toThrow(/EVM_PRIVATE_KEY/);
    await attempt.catch((e: unknown) => {
      expect(String(e)).not.toContain('not-a-key');
    });
    expect(chain.methods).toEqual([]);
  });

  it('stops waiting for a receipt that never comes once the timeout passes', async () => {
    const chain = fakeChain(call.amount, '0xaa36a7', 0, '0x1', false);
    await expect(
      submitBurn(call, privateKeyToAccount(KEY), { transport: chain.transport, receiptTimeoutMs: 50 }),
    ).rejects.toBeInstanceOf(BurnSentError);
  });

  it('reports the burn as sent before it reads the receipt', async () => {
    const chain = fakeChain(call.amount);
    const before: string[][] = [];
    await submitBurn(call, privateKeyToAccount(KEY), {
      transport: chain.transport,
      sent: () => {
        before.push([...chain.methods]);
        return Promise.resolve();
      },
    });
    expect(before).toHaveLength(1);
    expect(before[0]).toContain('eth_sendRawTransaction');
    expect(before[0]).not.toContain('eth_getTransactionReceipt');
  });

  it('fails when the burn is mined but reverts', async () => {
    const chain = fakeChain(call.amount, '0xaa36a7', 0, '0x0');
    await expect(sendBurn(call, { env: { EVM_PRIVATE_KEY: KEY }, transport: chain.transport })).rejects.toBeInstanceOf(
      BurnRevertedError,
    );
  });
});
