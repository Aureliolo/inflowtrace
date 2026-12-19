import { describe, expect, it } from 'vitest';
import { CHAINS } from '../burn/chains.ts';
import type { ChainRecord } from '../recovery/types.ts';
import type { ScannedDeposit } from '../scan/scan.ts';
import { NO_WALLET, PAY_NOTE, amountView, chainLabel, customerLabel, failureStep, findArrival, linkFixes, linkIsValid, parsePayLink, payBlock, planPayment, shortAddress, stepsOf, waitForArrival, walletAdvice, payAdvice, type ExpectedArrival, type Tracking } from './pay-model.ts';
import { config } from './testing.ts';

const issued = config.deployments.customerIds?.[0] ?? '';
const input = { chain: 'ethereum-sepolia', amount: '1', customerId: issued };

describe('planPayment', () => {
  it('builds the burn the burn command builds for an issued customer', () => {
    const plan = planPayment(input, config);
    expect(plan.ok && plan.call).toMatchObject({ chain: 'ethereum-sepolia', amount: 1_000_000n, destinationDomain: 27, minFinalityThreshold: 2000 });
  });

  it('refuses a customer id that was never issued, naming the reason', () => {
    const plan = planPayment({ ...input, customerId: '999999' }, config);
    expect(plan).toMatchObject({ ok: false });
    expect(!plan.ok && plan.reasons.join(' ')).toMatch(/issued|customer/i);
  });

  it('does not list the issued ids to the payer', () => {
    const plan = planPayment({ ...input, customerId: '999999' }, config);
    expect(JSON.stringify(plan)).not.toContain(issued);
  });

  it('refuses an amount below the minimum', () => {
    expect(planPayment({ ...input, amount: '0.5' }, config).ok).toBe(false);
  });

  it.each(['', 'abc', '1.1234567', '-1'])('refuses the amount "%s"', (amount) => {
    expect(planPayment({ ...input, amount }, config).ok).toBe(false);
  });

  it.each(['', '-1', '1.5', 'seven', '18446744073709551616'])('refuses the customer id "%s" before it can reach the hook', (customerId) => {
    const plan = planPayment({ ...input, customerId }, config);
    expect(plan).toMatchObject({ ok: false });
    expect(!plan.ok && plan.reasons).toHaveLength(1);
  });

  it('refuses a chain the product does not take', () => {
    expect(planPayment({ ...input, chain: 'solana' }, config)).toEqual({ ok: false, reasons: ['Pick Ethereum Sepolia or Base Sepolia.'] });
  });
});

const states = (t: Tracking): string[] => stepsOf(t).map((s) => `${s.id}:${s.state}`);
const base: Tracking = { chain: 'base-sepolia' };

describe('stepsOf', () => {
  it('starts with the approval active', () => {
    expect(states(base)).toEqual(['approve:active', 'burn:waiting', 'attestation:waiting', 'arrival:waiting']);
  });

  it('names the chains as the desk does', () => {
    expect(chainLabel('ethereum-sepolia')).toBe('Ethereum Sepolia');
    expect(chainLabel('base-sepolia')).toBe('Base Sepolia');
    expect(stepsOf({ chain: 'ethereum-sepolia' })[0]?.label).toBe('Approve USDC on Ethereum Sepolia');
  });

  it('moves on to the burn once the approval is sent, and links it on the chain explorer', () => {
    const steps = stepsOf({ ...base, approveTx: '0xaa' });
    expect(steps.map((s) => s.state)).toEqual(['done', 'active', 'waiting', 'waiting']);
    expect(steps[0]?.url).toBe(`${CHAINS['base-sepolia'].explorer}0xaa`);
  });

  it('skips the approval when the allowance already covered the burn', () => {
    const steps = stepsOf({ ...base, burnTx: '0xbb' });
    expect(steps.map((s) => s.state)).toEqual(['skipped', 'done', 'active', 'waiting']);
    expect(steps[2]?.url).toContain('iris-api-sandbox.circle.com/v2/messages/6?transactionHash=0xbb');
  });

  it('keeps watching Stellar, with the relay command, when Circle cannot be read from the browser', () => {
    const steps = stepsOf({ ...base, approveTx: '0xaa', burnTx: '0xbb', attestationNote: 'blocked' });
    expect(steps.map((s) => s.state)).toEqual(['done', 'done', 'failed', 'active']);
    expect(steps[2]?.detail).toBe('blocked');
    expect(steps[3]?.detail).toContain('inflowtrace relay --chain base-sepolia 0xbb');
  });

  it('shows every step done, with the Stellar link, once the arrival is seen', () => {
    const steps = stepsOf({ ...base, approveTx: '0xaa', burnTx: '0xbb', attestationNote: 'blocked', arrivalTx: 'cc' });
    expect(steps.map((s) => s.state)).toEqual(['done', 'done', 'done', 'done']);
    expect(steps[3]?.url).toBe('https://stellar.expert/explorer/testnet/tx/cc');
  });

  it('marks the failed step with its message and activates nothing after it', () => {
    const steps = stepsOf({ ...base, failed: { step: 'approve', message: 'User rejected the request.' } });
    expect(steps.map((s) => s.state)).toEqual(['failed', 'waiting', 'waiting', 'waiting']);
    expect(steps[0]?.detail).toBe('User rejected the request.');
  });
});

const payer = '0x9eF2513068b57e791e193D9bB176216cA7182Fc6';
const want: ExpectedArrival = { sourceDomain: 6, payer, amount: 1_000_000n, customerId: 7n };
const bare: ChainRecord = { network: 'testnet', ledger: 1, eventId: 'e' };
describe('an undelivered burn', () => {
  it('marks the arrival skipped, not failed, and gives the relay command instead of the hosted relayer', () => {
    const steps = stepsOf({ ...base, approveTx: '0xaa', burnTx: '0xbb', attested: true, undelivered: true });
    const last = steps[3];
    expect(last?.state).toBe('skipped');
    expect(last?.detail).toMatch(/too old for the hosted relayer/);
    expect(last?.detail).toContain('inflowtrace relay --chain');
    expect(last?.detail).not.toMatch(/within about 5 minutes/);
    expect(steps.some((s) => s.state === 'failed')).toBe(false);
  });
});

describe('a waiting arrival', () => {
  it('promises the hosted relayer within about 5 minutes', () => {
    const steps = stepsOf({ ...base, approveTx: '0xaa', burnTx: '0xbb', attested: true });
    expect(steps[3]?.detail).toMatch(/hosted relayer delivers it within about 5 minutes/);
  });
});

const arrival = (over: Partial<ScannedDeposit> = {}, sender = payer): ScannedDeposit => ({
  txHash: 'ff',
  ledgerTime: 1,
  sourceChain: 6,
  sender,
  amount: 10_000_000n,
  asset: 'USDC',
  destination: 'W',
  memo: null,
  hookCustomerId: 7n,
  chain: { ...bare, cctp: { sourceDomain: 6, nonce: '0x1', sender } },
  ...over,
});

describe('findArrival', () => {
  it('finds the arrival of the burn, ignoring the case of the payer address', () => {
    expect(findArrival([arrival({}, payer.toLowerCase())], want)?.txHash).toBe('ff');
  });

  it('accepts less than the burn, since a fee may be taken, but never more', () => {
    expect(findArrival([arrival({ amount: 9_000_000n })], want)).toBeDefined();
    expect(findArrival([arrival({ amount: 10_000_001n })], want)).toBeUndefined();
  });

  it('ignores another customer, another chain, another payer and a deposit with no CCTP record', () => {
    const other = '0x0000000000000000000000000000000000000001';
    expect(findArrival([arrival({ hookCustomerId: 43n }), arrival({}, other), arrival({ chain: { ...arrival().chain, cctp: { sourceDomain: 0, nonce: '0x1', sender: payer } } }), arrival({ chain: bare })], want)).toBeUndefined();
  });
});

const clock = () => {
  let now = 0;
  return { now: () => now, sleep: (ms: number) => {
      now += ms;
      return Promise.resolve();
    },
  };
};

describe('waitForArrival', () => {
  it('tries again after a failed read and returns the arrival once it shows', async () => {
    const reads = [() => Promise.reject(new Error('rpc down')), () => Promise.resolve([]), () => Promise.resolve([arrival()])];
    const found = await waitForArrival(() => reads.shift()?.() ?? Promise.resolve([]), want, { intervalMs: 10, timeoutMs: 1000, clock: clock() });
    expect(found?.txHash).toBe('ff');
    expect(reads).toHaveLength(0);
  });

  it('gives up at the timeout', async () => {
    await expect(waitForArrival(() => Promise.resolve([]), want, { intervalMs: 10, timeoutMs: 25, clock: clock() })).resolves.toBeUndefined();
  });
});

describe('payAdvice', () => {
  it('offers Pay again before the burn is sent', () => {
    expect(payAdvice(new Error('Failed to fetch'), { chain: 'ethereum-sepolia', networkReady: true })).toBe('Failed to fetch. Press Pay to try again.');
  });

  it('warns against a second burn once the burn is sent', () => {
    const text = payAdvice(new Error('Timed out while waiting'), { chain: 'ethereum-sepolia', networkReady: true, burnTx: '0x1' });
    expect(text).not.toContain('to try again');
    expect(text).toContain('do not press Pay again');
  });
});

describe('walletAdvice', () => {
  it('turns a refusal, even one wrapped by viem, into one sentence with the next step', () => {
    const wrapped = Object.assign(new Error('Contract Call: ... Docs: https://viem.sh Version: viem@2'), { cause: Object.assign(new Error('User rejected the request.'), { code: 4001 }) });
    expect(walletAdvice(wrapped, 'Pay')).toBe('The wallet refused the request. Press Pay to try again.');
    expect(walletAdvice(Object.assign(new Error('x'), { name: 'UserRejectedRequestError' }), 'Connect wallet')).toBe('The wallet refused the request. Press Connect wallet to try again.');
  });

  it('keeps only the short message of any other error', () => {
    const error = Object.assign(new Error('The contract function "burn" reverted.\n\nContract Call:\n  from: 0x1\nVersion: viem@2.58.13'), { shortMessage: 'The contract function "burn" reverted.' });
    expect(walletAdvice(error, 'Pay')).toBe('The contract function "burn" reverted. Press Pay to try again.');
    expect(walletAdvice(new Error('Line one.\nDetails: more'), 'Pay')).toBe('Line one. Press Pay to try again.');
  });
});

describe('failureStep', () => {
  it('blames the network switch until the wallet is on the chain, then the approval, then the burn', () => {
    const base: Tracking = { chain: 'ethereum-sepolia' };
    expect(failureStep(base)).toBe('network');
    expect(failureStep({ ...base, networkReady: true })).toBe('approve');
    expect(failureStep({ ...base, networkReady: true, approveTx: '0x1' })).toBe('burn');
  });

  it('shows a refused switch as its own failed step, before the approval', () => {
    const steps = stepsOf({ chain: 'ethereum-sepolia', failed: { step: 'network', message: 'x' } });
    expect(steps.map((s) => [s.id, s.state])).toEqual([['network', 'failed'], ['approve', 'waiting'], ['burn', 'waiting'], ['attestation', 'waiting'], ['arrival', 'waiting']]);
    expect(stepsOf({ chain: 'ethereum-sepolia' }).some((s) => s.id === 'network')).toBe(false);
  });
});

describe('parsePayLink', () => {
  it('reads the customer id and the amount from the query', () => {
    expect(parsePayLink('?id=43&amount=2.5')).toEqual({ customerId: '43', amount: '2.5' });
  });

  it('leaves out what the link does not carry', () => {
    expect(parsePayLink('')).toEqual({});
    expect(parsePayLink('?id=&amount=')).toEqual({});
  });
});

describe('linkIsValid', () => {
  it('accepts a link with no customer or an issued customer and refuses an unknown one', () => {
    expect(linkIsValid({}, config)).toBe(true);
    expect(linkIsValid({ customerId: issued }, config)).toBe(true);
    expect(linkIsValid({ customerId: '999999' }, config)).toBe(false);
  });

  it('compares the customer id by value, as the guard does', () => {
    expect(linkIsValid({ customerId: `0${issued}` }, config)).toBe(true);
    expect(linkIsValid({ customerId: `${issued}x` }, config)).toBe(false);
  });

  it('refuses a link whose amount is not a positive decimal', () => {
    expect(linkIsValid({ customerId: issued, amount: '2.5' }, config)).toBe(true);
    for (const amount of ['-5', '0', 'abc']) expect(linkIsValid({ customerId: issued, amount }, config)).toBe(false);
  });

  it('refuses a fixed link the guard would refuse on every chain', () => {
    expect(linkIsValid({ customerId: issued, amount: '0.5' }, config)).toBe(false);
  });
});

describe('linkFixes', () => {
  it('fixes each field the link carries', () => {
    expect(linkFixes({ customerId: '7', amount: '1' })).toEqual({ customer: true, amount: true });
    expect(linkFixes({ customerId: '7' })).toEqual({ customer: true, amount: false });
    expect(linkFixes({ amount: '1' })).toEqual({ customer: false, amount: true });
    expect(linkFixes({})).toEqual({ customer: false, amount: false });
  });
});

describe('amountView', () => {
  it.each([['1', '1.00'], ['2.5', '2.50'], ['0.05', '0.05'], ['2.345', '2.35'], ['1.100022', '1.10'], ['1.999', '2.00'], ['1234', '1,234.00']])('shows "%s" as %s', (raw, shown) => {
    expect(amountView(raw)).toMatchObject({ text: shown, valid: true });
  });

  it('keeps the exact value for the tooltip', () => {
    expect(amountView('1.100022').exact).toBe('1.100022');
    expect(amountView('1234').exact).toBe('1,234');
  });

  it.each(['-5', '-0.5', '0', '0.000'])('says "%s" must be above zero', (raw) => {
    expect(amountView(raw)).toEqual({ text: 'Amount must be above zero', valid: false });
  });

  it.each(['', 'abc', '-abc', '--1', '1.1234567', '1e3'])('asks for an amount instead of "%s"', (raw) => {
    expect(amountView(raw)).toEqual({ text: 'Enter an amount', valid: false });
  });
});

it.each([['0.001', '0.001'], ['0.004999', '0.004999']])('does not round the valid amount "%s" to 0.00', (raw, shown) => {
  expect(amountView(raw)).toMatchObject({ text: shown, valid: true });
});

describe('customerLabel', () => {
  it.each([['07', 'Customer 7'], [' 7 ', 'Customer 7'], ['', 'Customer unknown'], ['x', 'Customer x']])('shows "%s" as %s', (raw, shown) => {
    expect(customerLabel(raw)).toBe(shown);
  });
});

describe('shortAddress', () => {
  it('keeps the first six and last four characters', () => {
    expect(shortAddress('0x9eF2aBcDeF0123456789aBcDeF01234567892Fc6')).toBe('0x9eF2…2Fc6');
  });
});

describe('payBlock', () => {
  const ok = planPayment(input, config);
  const bad = planPayment({ ...input, amount: '0.5' }, config);

  it('says why Pay is disabled, wallet first', () => {
    expect(payBlock(ok, 'missing', false)).toBe('Install a wallet to pay.');
    expect(payBlock(ok, 'unconnected', false)).toBe('Connect a wallet to pay.');
    expect(payBlock(bad, 'connected', false)).toBe('Fix the payment details to pay.');
    expect(payBlock(ok, 'connected', true)).toBe('Payment in progress.');
  });

  it('gives no reason when Pay is ready', () => {
    expect(payBlock(ok, 'connected', false)).toBeUndefined();
  });
});

describe('the pay page texts', () => {
  it('keeps the developer notes behind a disclosure and names the hosted relayer first', () => {
    expect(PAY_NOTE).toMatch(/^<details class="dev"><summary>For developers<\/summary>/);
  });

  it('links Circle\'s faucet, shows no markdown backticks and names the hosted relayer first', () => {
    expect(PAY_NOTE).toContain('<a href="https://faucet.circle.com"');
    expect(PAY_NOTE).not.toContain('`');
    expect(PAY_NOTE.indexOf('hosted relayer')).toBeLessThan(PAY_NOTE.indexOf('inflowtrace relay'));
  });

  it('points a phone visitor to a wallet app\'s own browser', () => {
    expect(NO_WALLET).toContain("wallet app's built-in browser");
  });
});
