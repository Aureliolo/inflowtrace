import { MERCHANT_NAME } from './config.ts';
import { describe, expect, it } from 'vitest';
import { depositAddress } from '../deposit/address.ts';
import { muxedContractAddress } from '../strkey.ts';
import type { ScannedDeposit } from '../scan/scan.ts';
import { BurnRevertedError } from '../burn/send.ts';
import type { Progress } from './pay-model.ts';
import {
  exactText,
  amountView,
  arrivalsOf,
  attribute,
  customerLabel,
  follow,
  SESSION_TTL_MS,
  burnFailureShown,
  feeOf,
  headline,
  linkProblem,
  loadSession,
  parsePayLink,
  withInvoiceAmount,
  planPayment,
  saveSession,
  scanTarget,
  restToPay,
  sessionKey,
  timeline,
  toStellarUnits,
  judgeSent,
  sourceMatches,
  refusalAdvice,
  walletAdvice,
  type Arrival,
  type Session,
} from './pay-model.ts';
import { config, fakeStorage } from './testing.ts';

const issued = config.deployments.customerIds?.[0] ?? '';
const input = { chain: 'ethereum-sepolia', amount: '1', customerId: issued };

describe('a rest with a seventh decimal', () => {
  it('is rounded up to what the payer can send', () => {
    const progress = follow(toStellarUnits('2'), 10_000_000n, { held: 9_999_999n, arrivals: [], now: 0 });
    expect(progress).toMatchObject({ stage: 'underpaid', remaining: 10_000_010n });
    expect(restToPay(10_000_001n, 10_000_000n, 'stellar')).toBe(10_000_010n);
    expect(scanTarget('stellar', '7', restToPay(10_000_001n, 10_000_000n, 'stellar'), config)).toMatchObject({
      amount: '1.000001',
    });
  });

  it('is rounded up after a credited part payment too', () => {
    const paid: Arrival = { amount: 10_000_009n, txHash: 't', at: 1 };
    const progress = follow(toStellarUnits('3'), 10_000_000n, { held: 0n, arrivals: [paid], now: 2 });
    expect(progress).toMatchObject({ stage: 'underpaid', remaining: 20_000_000n });
  });
});

describe('a rounded up rest that is paid', () => {
  it('reads as credited, not overpaid', () => {
    const paid: Arrival[] = [10_000_009n, 10_000_000n].map((amount) => ({ amount, txHash: 't', at: 1 }));
    const progress = follow(20_000_000n, 10_000_000n, { held: 0n, arrivals: paid, now: 2 });
    expect(progress).toMatchObject({ stage: 'credited', received: 20_000_009n });
  });
});

describe('planPayment', () => {
  it('builds the burn the burn command builds for an issued customer', () => {
    const plan = planPayment(input, config);
    expect(plan.ok && plan.call).toMatchObject({
      chain: 'ethereum-sepolia',
      amount: 1_000_000n,
      destinationDomain: 27,
      minFinalityThreshold: 2000,
    });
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

  it.each(['', '-1', '1.5', 'seven', '18446744073709551616'])(
    'refuses the customer id "%s" before it can reach the hook',
    (customerId) => {
      const plan = planPayment({ ...input, customerId }, config);
      expect(plan).toMatchObject({ ok: false });
      expect(!plan.ok && plan.reasons).toHaveLength(1);
    },
  );

  it('refuses a chain the product does not take', () => {
    expect(planPayment({ ...input, chain: 'solana' }, config)).toEqual({
      ok: false,
      reasons: ['Pick Ethereum Sepolia, Base Sepolia, Arbitrum Sepolia, OP Sepolia or Avalanche Fuji.'],
    });
  });
});

describe('burnFailureShown', () => {
  it('shows a refusal before any hash and a revert after one, but not a timeout after one', () => {
    expect(burnFailureShown(new Error('refused'), false)).toBe(true);
    expect(burnFailureShown(new BurnRevertedError('reverted'), true)).toBe(true);
    expect(burnFailureShown(new Error('Timed out'), true)).toBe(false);
  });
});

describe('refusalAdvice', () => {
  it.each([
    ['txBadSeq', 'The payment did not go through. Press Pay to try again.'],
    ['txTooLate', 'The payment did not go through. Press Pay to try again.'],
    [
      'txInsufficientBalance',
      "Your wallet needs a little XLM, Stellar's own coin, for the network fee. Add some, then press Pay.",
    ],
    [
      'opNoAccount',
      "Your wallet needs a little XLM, Stellar's own coin, for the network fee. Add some, then press Pay.",
    ],
    ['txInsufficientFee', 'The payment did not go through. Press Pay to try again.'],
    [undefined, 'The payment did not go through. Press Pay to try again.'],
  ])('says in plain words what to do after %s', (code, text) => {
    expect(refusalAdvice(code)).toBe(text);
  });
});

describe('walletAdvice', () => {
  it('turns a simulation failure for a missing trustline or too little USDC into a plain sentence', () => {
    expect(walletAdvice(new Error('HostError: Error(Contract, #13)\n\nEvent log'), 'Pay')).toBe(
      'Your wallet cannot hold USDC yet. Add USDC in your wallet, then press Pay.',
    );
    expect(walletAdvice(new Error('HostError: Error(Contract, #10)\n\nEvent log'), 'Pay')).toBe(
      'Your wallet has too little USDC. Add some, then press Pay.',
    );
    expect(walletAdvice(new Error('HostError: Error(Contract, #4)'), 'Pay')).toBe(
      'HostError: Error(Contract, #4). Press Pay to try again.',
    );
  });

  it('turns a refusal, even one wrapped by viem, into one sentence with the next step', () => {
    const wrapped = Object.assign(new Error('Contract Call: ... Docs: https://viem.sh Version: viem@2'), {
      cause: Object.assign(new Error('User rejected the request.'), { code: 4001 }),
    });
    expect(walletAdvice(wrapped, 'Pay')).toBe('The wallet refused the request. Press Pay to try again.');
    expect(walletAdvice(Object.assign(new Error('x'), { name: 'UserRejectedRequestError' }), 'Connect wallet')).toBe(
      'The wallet refused the request. Press Connect wallet to try again.',
    );
  });

  it('names the Varial button when that is the one to press again', () => {
    expect(walletAdvice(Object.assign(new Error('x'), { code: 4001 }), 'Connect Varial')).toBe(
      'The wallet refused the request. Press Connect Varial to try again.',
    );
  });

  it('keeps only the short message of any other error', () => {
    const error = Object.assign(
      new Error('The contract function "burn" reverted.\n\nContract Call:\n  from: 0x1\nVersion: viem@2.58.13'),
      { shortMessage: 'The contract function "burn" reverted.' },
    );
    expect(walletAdvice(error, 'Pay')).toBe('The contract function "burn" reverted. Press Pay to try again.');
    expect(walletAdvice(new Error('Line one.\nDetails: more'), 'Pay')).toBe('Line one. Press Pay to try again.');
  });
});

describe('judgeSent', () => {
  const sent = { tx: '0xabc', network: 'ethereum-sepolia' as const, units: 1n, at: 0 };
  const min = 60_000;

  it('clears a send at once only on a definite failure', () => {
    expect(judgeSent(sent, { state: 'failed' }, 1).lost).toBe(true);
    expect(judgeSent(sent, { state: 'dropped' }, 1).lost).toBe(true);
    for (const state of ['pending', 'error', 'success'] as const)
      expect(judgeSent(sent, { state }, 99 * min).lost).toBe(false);
  });

  it('never clears a send that was seen to succeed', () => {
    const seen = judgeSent(sent, { state: 'success' }, 1).sent;
    expect(seen.confirmed).toBe(true);
    expect(judgeSent(seen, { state: 'failed' }, 2)).toEqual({ sent: seen, lost: false });
    expect(judgeSent(seen, { state: 'missing' }, 99 * min)).toEqual({ sent: seen, lost: false });
  });

  it('calls a missing receipt unfound only on a second read a minute later, then waits ten minutes', () => {
    const first = judgeSent(sent, { state: 'missing', from: '0xf', nonce: 5 }, 10 * min);
    expect(first).toEqual({ sent: { ...sent, from: '0xf', nonce: 5, suspectAt: 10 * min }, lost: false });
    const early = judgeSent(first.sent, { state: 'missing' }, 10 * min + 59_999);
    expect(early.sent.unfoundAt).toBeUndefined();
    const unfound = judgeSent(first.sent, { state: 'missing' }, 11 * min);
    expect(unfound.sent.unfoundAt).toBe(11 * min);
    expect(unfound.lost).toBe(false);
    expect(judgeSent(unfound.sent, { state: 'error' }, 21 * min - 1).lost).toBe(false);
    expect(judgeSent(unfound.sent, { state: 'error' }, 21 * min).lost).toBe(true);
  });

  it('forgets a suspicion when a later read finds the send still pending', () => {
    const first = judgeSent(sent, { state: 'missing' }, 0).sent;
    expect(judgeSent(first, { state: 'pending' }, min).sent.suspectAt).toBeUndefined();
  });

  it('shows success for a send that was unfound and then mined', () => {
    const unfound = { ...sent, suspectAt: 0, unfoundAt: min };
    expect(judgeSent(unfound, { state: 'success' }, 2 * min)).toEqual({
      sent: { ...sent, confirmed: true },
      lost: false,
    });
  });
});

describe('sourceMatches', () => {
  const credited = {
    stage: 'credited',
    received: units('2'),
    credited: units('1.998998'),
    at: 0,
    txHash: 'x',
  } as const;
  it('matches an arrival that came after this page sent and refuses an earlier one or no send', () => {
    expect(sourceMatches(credited, 0)).toBe(true);
    expect(sourceMatches({ ...credited, at: 5_000 }, 6_000)).toBe(false);
    expect(sourceMatches(credited, undefined)).toBe(false);
    expect(sourceMatches({ stage: 'sent', sent: 1n }, undefined)).toBe(true);
  });
});

describe('parsePayLink', () => {
  it('reads the customer id and the amount from the query', () => {
    expect(parsePayLink('?id=43&amount=2.5', 'inflowtrace.paradisia.ch')).toEqual({ customerId: '43', amount: '2.5' });
  });

  it('reads the invoice reference the link carries', () => {
    expect(parsePayLink('?id=43&amount=2.5&invoice=INV-4302', 'inflowtrace.paradisia.ch')).toEqual({
      customerId: '43',
      amount: '2.5',
      invoice: 'INV-4302',
    });
  });

  it('leaves out what the link does not carry', () => {
    expect(parsePayLink('', 'inflowtrace.paradisia.ch')).toEqual({});
    expect(parsePayLink('?id=&amount=', 'inflowtrace.paradisia.ch')).toEqual({});
  });

  it('accepts a return address only on the allowed hosts, over https or on localhost', () => {
    const link = (url: string, host = 'inflowtrace.paradisia.ch'): unknown =>
      parsePayLink('?id=1&amount=2&return=' + encodeURIComponent(url), host);
    expect(link('https://inflowtrace.paradisia.ch/#payments')).toEqual({
      customerId: '1',
      amount: '2',
      returnUrl: 'https://inflowtrace.paradisia.ch/#payments',
    });
    expect(link('https://inflowtrace.pages.dev/#payments')).toMatchObject({
      returnUrl: 'https://inflowtrace.pages.dev/#payments',
    });
    expect(link('http://localhost:5173/done', 'localhost')).toMatchObject({ returnUrl: 'http://localhost:5173/done' });
    for (const local of ['http://localhost:5173/done', 'http://127.0.0.1/', 'http://127.1/', 'http://2130706433/'])
      expect(link(local)).toEqual({ customerId: '1', amount: '2' });
    for (const bad of [
      'https://shop.example/done',
      'https://inflowtrace.paradisia.ch.evil.example/',
      'http://inflowtrace.paradisia.ch/',
      'https://u:p@inflowtrace.paradisia.ch',
      'javascript:alert(1)',
      '/relative',
      'data:text/html,x',
    ])
      expect(link(bad)).toEqual({ customerId: '1', amount: '2' });
  });
});

describe('linkProblem', () => {
  it('accepts an issued customer and a payable amount', () => {
    expect(linkProblem({ customerId: issued, amount: '2.5' }, config)).toBeUndefined();
  });

  it('says which part of the link failed', () => {
    expect(linkProblem({}, config)).toBe('The link has no customer ID.');
    expect(linkProblem({ customerId: 'abc', amount: '2' }, config)).toBe(
      'The customer ID in the link is not a whole number.',
    );
    expect(linkProblem({ customerId: '999999', amount: '2.5' }, config)).toBe('No customer has the ID in the link.');
    for (const long of ['9'.repeat(21), '18446744073709551616'])
      expect(linkProblem({ customerId: long, amount: '2' }, config)).toBe('The customer ID in the link is too long.');
    expect(linkProblem({ customerId: issued }, config)).toBe('The link has no amount.');
    for (const amount of ['-5', '0', 'abc'])
      expect(linkProblem({ customerId: issued, amount }, config)).toBe(
        'The amount in the link is not a positive number of USDC.',
      );
    expect(linkProblem({ customerId: issued, amount: '2,50' }, config)).toBe(
      'Use a dot for decimals, for example 2.50.',
    );
    for (const amount of ['1,000', '1,234,567.5'])
      expect(linkProblem({ customerId: issued, amount }, config)).toBe(
        'Write the amount without thousands separators.',
      );
    expect(linkProblem({ customerId: issued, amount: '2.1234567' }, config)).toBe(
      'The amount has more than 6 decimal places.',
    );
    expect(linkProblem({ customerId: issued, amount: '0.5' }, config)).toBe(
      'The amount in the link is below the 1.00 USDC minimum.',
    );
    expect(linkProblem({ customerId: issued, amount: '10000000' }, config)).toBeUndefined();
    expect(linkProblem({ customerId: issued, amount: '99999999999' }, config)).toBe(
      'The amount in the link is above the 10,000,000 USDC limit.',
    );
  });

  it('compares the customer id by value, as the guard does', () => {
    expect(linkProblem({ customerId: `0${issued}`, amount: '2' }, config)).toBeUndefined();
    expect(linkProblem({ customerId: `${issued}x`, amount: '2' }, config)).toBe(
      'The customer ID in the link is not a whole number.',
    );
  });
});

describe('exactText', () => {
  it('writes zero as a number, never as a validation message', () => {
    expect(exactText(0n)).toBe('0.00');
    expect(exactText(toStellarUnits('1234.5'))).toBe('1,234.50');
  });
});

describe('credited timeline order', () => {
  const done = { stage: 'credited', received: 1n, credited: 1n, at: 1000, txHash: 'x' } as const;
  const times = (openedAt: number): (number | undefined)[] =>
    timeline(done, 'ethereum-sepolia', openedAt).map((s) => s.at);

  it('shows only the chain time of the credit, never a time this page saw the money', () => {
    expect(times(1)).toEqual([1, undefined, undefined, 1000]);
  });

  it('leaves out a link time that would follow the credit', () => {
    expect(times(5000)).toEqual([undefined, undefined, undefined, 1000]);
  });
});

describe('amountView', () => {
  it.each([
    ['1', '1.00'],
    ['2.5', '2.50'],
    ['0.05', '0.05'],
    ['2.345', '2.345'],
    ['1.100022', '1.100022'],
    ['1.999', '1.999'],
    ['2.10', '2.10'],
    ['1234', '1,234.00'],
  ])('shows "%s" as %s', (raw, shown) => {
    expect(amountView(raw)).toMatchObject({ text: shown, valid: true });
  });

  it.each(['-5', '-0.5', '0', '0.000'])('says "%s" must be above zero', (raw) => {
    expect(amountView(raw)).toEqual({ text: 'Amount must be above zero', valid: false });
  });

  it.each(['', 'abc', '-abc', '--1', '1.1234567', '1e3'])('asks for an amount instead of "%s"', (raw) => {
    expect(amountView(raw)).toEqual({ text: 'Enter an amount', valid: false });
  });
});

it.each([
  ['0.001', '0.001'],
  ['0.004999', '0.004999'],
])('does not round the valid amount "%s" to 0.00', (raw, shown) => {
  expect(amountView(raw)).toMatchObject({ text: shown, valid: true });
});

describe('customerLabel', () => {
  it.each([
    ['07', 'Customer 7'],
    [' 7 ', 'Customer 7'],
    ['', 'Customer unknown'],
    ['x', 'Customer x'],
  ])('shows "%s" as %s', (raw, shown) => {
    expect(customerLabel(raw)).toBe(shown);
  });
});

const units = (amount: string): bigint => toStellarUnits(amount);
const customer = BigInt(issued);

describe('scanTarget', () => {
  it('shows the customer deposit address on Ethereum Sepolia, from the deployments factory', () => {
    const target = scanTarget('ethereum-sepolia', issued, units('2'), config);
    const factory = config.deployments.depositFactory;
    expect(factory).toBeDefined();
    expect(target).toMatchObject({ kind: 'evm', chain: 'ethereum-sepolia', amount: '2', chainId: 11155111 });
    expect(target.kind === 'evm' && target.address).toBe(factory && depositAddress(factory, customer));
    expect(target.kind === 'evm' && target.uri).toMatch(
      /^ethereum:0x[0-9a-fA-F]{40}@11155111\/transfer\?address=0x[0-9a-fA-F]{40}&uint256=2000000$/,
    );
  });

  it('shows the recorded Base deposit address for customer 43', () => {
    expect(scanTarget('base-sepolia', '43', units('2'), config)).toMatchObject({
      kind: 'evm',
      chain: 'base-sepolia',
      chainId: 84532,
      address: '0x09D0Ba28Dd259421EBF787608A13a700e6C7e496',
    });
  });

  it.each([
    ['arbitrum-sepolia', 'arbitrumDepositFactory', 421614],
    ['op-sepolia', 'opDepositFactory', 11155420],
    ['avalanche-fuji', 'avalancheDepositFactory', 43113],
  ] as const)(
    'shows the %s deposit address from its own factory, with its chain id in the QR link',
    (chain, field, chainId) => {
      const factory = {
        address: `0x${'ab'.repeat(20)}`,
        initCodeHash: `0x${'cd'.repeat(32)}`,
        deployTx: `0x${'ef'.repeat(32)}`,
      } as const;
      const target = scanTarget(chain, issued, units('2'), {
        ...config,
        deployments: { ...config.deployments, [field]: factory },
      });
      expect(target).toMatchObject({ kind: 'evm', chain, chainId });
      expect(target.kind === 'evm' && target.address).toBe(depositAddress(factory, customer));
      const without = Object.fromEntries(
        Object.entries(config.deployments).filter(([key]) => key !== field),
      ) as typeof config.deployments;
      expect(scanTarget(chain, issued, units('2'), { ...config, deployments: without })).toMatchObject({
        kind: 'unavailable',
      });
    },
  );

  it('offers no deposit address for an amount the factory would never sweep', () => {
    const target = scanTarget('ethereum-sepolia', issued, units('1.001001'), config);
    expect(target).toEqual({
      kind: 'unavailable',
      reason: 'An amount under 1.001002 USDC can only be paid with Connect wallet.',
    });
    expect(scanTarget('ethereum-sepolia', issued, units('1.001002'), config).kind).toBe('evm');
    expect(scanTarget('stellar', issued, units('1'), config).kind).toBe('stellar');
  });

  it('offers Base only when the record carries a Base factory', () => {
    const rest = Object.fromEntries(
      Object.entries(config.deployments).filter(([key]) => key !== 'baseDepositFactory'),
    ) as typeof config.deployments;
    expect(scanTarget('base-sepolia', issued, units('2'), { ...config, deployments: rest })).toEqual({
      kind: 'unavailable',
      reason: 'Base Sepolia has no deposit address yet. Use Connect wallet.',
    });
  });

  it('gives Stellar the customer W address and the amount, with no SEP-7 link', () => {
    const target = scanTarget('stellar', issued, units('1.5'), config);
    expect(target).toEqual({
      kind: 'stellar',
      address: muxedContractAddress(config.deployments.treasury.id, customer),
      amount: '1.5',
    });
  });
});

const arrival = (amount: string, at = 1000): Arrival => ({ amount: units(amount), txHash: 'abc', at });
const crossed = (amount: string): Arrival => ({ ...arrival(amount), sourceChain: 6 });
const seen = (over: Partial<Parameters<typeof follow>[2]> = {}): Parameters<typeof follow>[2] => ({
  held: 0n,
  arrivals: [],
  now: 0,
  ...over,
});
const MIN = 10_000_000n;

describe('follow', () => {
  it('waits while nothing has arrived', () => {
    expect(follow(units('2'), MIN, seen())).toEqual({ stage: 'waiting' });
  });

  it('calls a balance on the deposit address a received payment', () => {
    expect(follow(units('2'), MIN, seen({ held: units('2') }))).toEqual({ stage: 'received', received: units('2') });
  });

  it('calls a wallet burn sent, not received, until something shows on chain', () => {
    expect(follow(units('2'), MIN, seen({ burn: units('2') }))).toEqual({ stage: 'sent', sent: units('2') });
    expect(follow(units('2'), MIN, seen({ burn: units('2'), held: units('2') })).stage).toBe('received');
  });

  it('turns delayed once a received payment has waited past the threshold', () => {
    const received = seen({ held: units('2'), receivedAt: 0, now: 18 * 60_000 });
    expect(follow(units('2'), MIN, received).stage).toBe('received');
    expect(follow(units('2'), MIN, { ...received, now: 30 * 60_000 }).stage).toBe('received');
    expect(follow(units('2'), MIN, { ...received, now: 30 * 60_000 + 1 }).stage).toBe('delayed');
  });

  it('is underpaid below the minimum and says what is left to pay', () => {
    expect(follow(units('2'), MIN, seen({ held: units('1.5') }))).toEqual({
      stage: 'underpaid',
      received: units('1.5'),
      remaining: units('0.5'),
    });
    expect(follow(units('2'), MIN, seen({ held: units('0.75') }))).toEqual({
      stage: 'underpaid',
      received: units('0.75'),
      remaining: units('1.25'),
    });
  });

  it('is credited when the arrival reaches the treasury', () => {
    expect(
      follow(units('2'), MIN, seen({ held: units('2'), arrivals: [{ ...arrival('1.998998', 5), fee: 10_020n }] })),
    ).toEqual({
      stage: 'credited',
      received: units('2'),
      credited: units('1.998998'),
      at: 5,
      txHash: 'abc',
      fee: 10_020n,
    });
  });

  it('does not claim the paid amount when the burn covers only part of the credited arrivals', () => {
    const result = follow(
      units('2.5'),
      MIN,
      seen({ burn: units('1'), arrivals: [{ ...arrival('1.4985', 4), fee: 15_000n }, arrival('1', 5)] }),
    );
    expect(result).toMatchObject({ stage: 'credited', credited: units('2.4985') });
    expect(result).not.toHaveProperty('burnKnown');
  });

  it('is overpaid when more arrived than was requested', () => {
    expect(follow(units('2'), MIN, seen({ arrivals: [arrival('3.498998')] }))).toMatchObject({
      stage: 'overpaid',
      credited: units('3.498998'),
    });
    expect(follow(units('2'), MIN, seen({ held: units('3.5'), arrivals: [arrival('3.498998')] }))).toMatchObject({
      stage: 'overpaid',
      received: units('3.5'),
    });
  });

  it('is underpaid, with the rest owed, when a credited arrival is below the link amount', () => {
    expect(follow(units('2'), MIN, seen({ arrivals: [arrival('1')] }))).toEqual({
      stage: 'underpaid',
      received: units('1'),
      remaining: units('1'),
    });
  });

  it('counts a rest sent by wallet while the first part is not yet credited', () => {
    const progress = follow(units('3'), MIN, seen({ held: units('1.5'), burn: units('1.5') }));
    expect(progress).toEqual({ stage: 'underpaid', received: units('1.5'), remaining: units('1.5'), sent: true });
    expect(headline(progress, units('3'), 'ethereum-sepolia')).toMatchObject({
      title: 'Payment sent',
      sub: '1.50 of 3.00 USDC has arrived so far. The rest is on its way.',
    });
  });

  it('adds part payments up to the link amount', () => {
    expect(follow(units('2'), MIN, seen({ arrivals: [arrival('1'), arrival('1')] }))).toMatchObject({
      stage: 'credited',
      credited: units('2'),
    });
  });

  it('does not call a fee-sized excess more than requested', () => {
    expect(follow(units('2'), MIN, seen({ burn: units('2.00008'), arrivals: [arrival('2.00004')] }))).toMatchObject({
      stage: 'overpaid',
      received: units('2.00008'),
      credited: units('2.00004'),
      burnKnown: true,
    });
    expect(follow(units('2'), MIN, seen({ arrivals: [arrival('2.5')] })).stage).toBe('overpaid');
  });

  it('is short when a plain Stellar payment misses the amount, and says what is missing', () => {
    const progress = follow(units('2'), MIN, seen({ arrivals: [arrival('1.998')] }));
    expect(progress).toEqual({ stage: 'underpaid', received: units('1.998'), remaining: units('0.002') });
    expect(headline(progress, units('2'), 'stellar')).toMatchObject({
      title: '1.998 of 2.00 USDC arrived',
      sub: 'Pay 0.002 USDC more.',
    });
  });

  it('asks no more for a cross-chain arrival whose fee is not recorded', () => {
    const at = (amount: string) => follow(units('2'), MIN, seen({ arrivals: [crossed(amount)] }));
    expect(at('1.9998')).toMatchObject({ stage: 'credited' });
    expect(at('1.9998')).not.toHaveProperty('fee');
    expect(at('1.9979').stage).toBe('underpaid');
  });

  it('says what arrived when no one payment closes an invoice', () => {
    const over = (arrivals: Arrival[]) => follow(units('2'), MIN, seen({ arrivals }));
    const split = over([arrival('1'), arrival('1')]);
    expect(headline(split, units('2'), 'stellar', true)).toMatchObject({
      title: 'Payment received',
      sub: `2.00 USDC received in 2 payments. ${MERCHANT_NAME} will match them to this invoice.`,
    });
    expect(headline(split, units('2'), 'stellar')?.title).toBe('Payment complete');
    expect(headline(over([arrival('2.5')]), units('2'), 'stellar', true)?.sub).toBe(
      `2.50 USDC received. ${MERCHANT_NAME} will match it to this invoice.`,
    );
    expect(headline(over([arrival('2')]), units('2'), 'stellar', true)?.title).toBe('Payment complete');
  });

  it('counts two payments that together reach the amount', () => {
    expect(follow(units('2'), MIN, seen({ arrivals: [arrival('1'), arrival('1')] })).stage).toBe('credited');
  });

  it('keeps the transfer fee of a payment that sent the whole amount', () => {
    const short = (amount: string) => follow(units('2'), MIN, seen({ arrivals: [{ ...arrival(amount), fee: 2000n }] }));
    expect(short('1.9998')).toMatchObject({ stage: 'credited', fee: 2000n });
    expect(short('1.999799')).toEqual({
      stage: 'underpaid',
      received: units('1.999799'),
      remaining: units('0.000001'),
    });
    expect(short('2')).not.toHaveProperty('fee');
  });

  it('does not count an arrival below the minimum as credited', () => {
    expect(follow(units('2'), MIN, seen({ arrivals: [arrival('0.5')] }))).toMatchObject({ stage: 'underpaid' });
  });
});

describe('headline', () => {
  const requested = units('2');
  it.each([
    [
      { stage: 'received', received: units('2') },
      'ethereum-sepolia',
      'Payment received',
      '2.00 USDC arrived on Ethereum Sepolia. It is being moved to your account.',
    ],
    [
      { stage: 'underpaid', received: units('0.75'), remaining: units('1.25') },
      'ethereum-sepolia',
      '0.75 of 2.00 USDC arrived',
      'Pay 1.25 USDC more.',
    ],
    [
      { stage: 'credited', received: requested, credited: units('1.998998'), at: 0, txHash: 'x' },
      'stellar',
      'Payment complete',
      'Northwind Supply credited 1.998998 USDC to your account.',
    ],
    [
      { stage: 'credited', received: requested, credited: units('1.998998'), at: 0, txHash: 'x' },
      'ethereum-sepolia',
      'Payment complete',
      'Northwind Supply credited 1.998998 USDC to your account.',
    ],
    [
      { stage: 'overpaid', received: units('3.5'), credited: units('3.498998'), at: 0, txHash: 'x' },
      'stellar',
      'Payment complete',
      'Northwind Supply credited 3.498998 USDC to your account.',
    ],
  ] as const)('words case %#', (progress, network, title, sub) => {
    expect(headline(progress, requested, network)).toMatchObject({ title, sub });
  });

  it('shows no time for a delayed payment, since no chain time is known', () => {
    expect(headline({ stage: 'delayed', received: requested }, requested, 'base-sepolia')?.sub).toBe(
      'Received, not yet credited.',
    );
  });

  it('says a sent payment is arriving and not yet received', () => {
    expect(headline({ stage: 'sent', sent: requested }, requested, 'base-sepolia')).toMatchObject({
      icon: 'clock',
      tone: 'info',
      title: 'Payment sent',
      sub: '2.00 USDC was sent from Base Sepolia and is arriving on Stellar.',
    });
    expect(headline({ stage: 'sent', sent: requested }, requested, 'stellar')).toMatchObject({
      title: 'Payment sent',
      sub: '2.00 USDC is on its way.',
    });
  });

  it('words any arrival for the customer as paid, with no doubt', () => {
    const credited = {
      stage: 'credited',
      received: requested,
      credited: units('1.998998'),
      at: 0,
      txHash: 'x',
    } as const;
    expect(headline(credited, requested, 'ethereum-sepolia')).toMatchObject({
      title: 'Payment complete',
      sub: 'Northwind Supply credited 1.998998 USDC to your account.',
    });
    expect(headline({ stage: 'received', received: requested }, requested, 'stellar')?.title).toBe('Payment received');
  });

  it('has nothing to say while waiting', () => {
    expect(headline({ stage: 'waiting' }, requested, 'stellar')).toBeUndefined();
  });
});

describe('fee', () => {
  it('rounds the fee up to the unit, so the credited amount is never overstated', () => {
    expect(feeOf(units('2'), 5.01)).toBe(10_020n);
    expect(feeOf(units('2'), 1.3)).toBe(2_600n);
    expect(feeOf(1n, 1)).toBe(1n);
    expect(feeOf(units('2'), 0)).toBe(0n);
  });
});

describe('timeline', () => {
  const labels = (steps: ReturnType<typeof timeline>): string[] => steps.map((s) => s.label + ':' + s.state);
  it('lists the link, the payment, the move to Stellar and the credit', () => {
    expect(labels(timeline({ stage: 'received', received: 1n }, 'ethereum-sepolia', 1))).toEqual([
      'Link opened:done',
      'Payment received:done',
      'Processing:active',
      'Credited:todo',
    ]);
    expect(timeline({ stage: 'received', received: 1n }, 'ethereum-sepolia', 1)[2]?.detail).toBe('Sending to Stellar');
    expect(labels(timeline({ stage: 'delayed', received: 1n }, 'base-sepolia', 1))).toContain('Processing:warn');
  });

  it('stamps a Stellar receipt with the ledger time', () => {
    const done = { stage: 'credited', received: 1n, credited: 1n, at: 9, txHash: 'x' } as const;
    expect(timeline(done, 'stellar', 1)[1]?.at).toBe(9);
  });

  it('holds a sent payment as active and keeps the later steps open', () => {
    expect(labels(timeline({ stage: 'sent', sent: 1n }, 'ethereum-sepolia', 1))).toEqual([
      'Link opened:done',
      'Payment sent:active',
      'Processing:todo',
      'Credited:todo',
    ]);
  });

  it('skips the move for a direct Stellar payment and for an underpayment', () => {
    const done = { stage: 'credited', received: 1n, credited: 1n, at: 9, txHash: 'x' } as const;
    expect(labels(timeline(done, 'stellar', 1))).toEqual([
      'Link opened:done',
      'Payment received:done',
      'Credited:done',
    ]);
    expect(labels(timeline({ stage: 'underpaid', received: 1n, remaining: 1n }, 'ethereum-sepolia', 1))).toEqual([
      'Link opened:done',
      'Payment received:warn',
      'Credited:todo',
    ]);
  });
});

describe('sessions', () => {
  const store = () => fakeStorage() as Storage & { data: Map<string, string> };
  const session: Session = {
    ledger: 12,
    openedAt: 5,
    receivedAt: 9,
    network: 'stellar',
    held: 2_000_000n,
    base: 500_000n,
  };

  it('keeps a requested payment for an hour from the request', () => {
    const s = fakeStorage(new Map<string, string>());
    const prompted = { network: 'base-sepolia' as const, units: 20_000_000n, at: 50 * 60_000 };
    saveSession(s, 'k', { ...session, prompted });
    expect(loadSession(s, 'k', 50 * 60_000 + SESSION_TTL_MS)?.prompted).toEqual(prompted);
    expect(loadSession(s, 'k', 50 * 60_000 + SESSION_TTL_MS + 1)).toBeUndefined();
  });

  it('loads a session stored before requests were kept', () => {
    const stored = { ledger: 100, openedAt: 5, held: '0', base: '0', network: 'base-sepolia' };
    const old = { getItem: () => JSON.stringify(stored) };
    expect(loadSession(old, 'k', 6)).toEqual({ ...stored, held: 0n, base: 0n });
  });

  it('keeps a session per link through a reload', () => {
    const s = store();
    const key = sessionKey('CT', '7', '2');
    saveSession(s, key, session);
    expect(loadSession(s, key, 6)).toEqual(session);
    expect(loadSession(s, sessionKey('CT', '7', '3'), 6)).toBeUndefined();
  });

  it('keeps a payment sent from this page through a reload', () => {
    const s = store();
    const sent = { ...session, sent: { tx: '0xabc', network: 'base-sepolia' as const, units: 20_000_000n, at: 5 } };
    saveSession(s, 'k', sent);
    expect(loadSession(s, 'k', 6)).toEqual(sent);
    saveSession(s, 'k', { ...sent, sent: undefined });
    expect(loadSession(s, 'k', 6)?.sent).toBeUndefined();
  });

  it('keeps a sent record for an hour from the send, not from the link opening', () => {
    const s = store();
    const sent = {
      ...session,
      openedAt: 0,
      sent: { tx: '0xabc', network: 'base-sepolia' as const, units: 20_000_000n, at: 50 * 60_000 },
    };
    saveSession(s, 'k', sent);
    expect(loadSession(s, 'k', 61 * 60_000)?.sent).toEqual(sent.sent);
    expect(loadSession(s, 'k', 50 * 60_000 + SESSION_TTL_MS)?.sent).toEqual(sent.sent);
    expect(loadSession(s, 'k', 50 * 60_000 + SESSION_TTL_MS + 1)).toBeUndefined();
  });

  it('ignores a record whose send or opening time is in the future', () => {
    const s = store();
    saveSession(s, 'k', { ...session, sent: { tx: '0xabc', network: 'stellar', units: 1n, at: 100, confirmed: true } });
    expect(loadSession(s, 'k', 99)).toBeUndefined();
    saveSession(s, 'j', { ...session, openedAt: 100 });
    expect(loadSession(s, 'j', 99)).toBeUndefined();
  });

  it('keeps a send saved before the first ledger read, with no ledger yet', () => {
    const s = store();
    saveSession(s, 'k', {
      openedAt: 1,
      held: 0n,
      base: 0n,
      sent: { tx: '0xabc', network: 'base-sepolia', units: 1n, at: 2 },
    });
    expect(loadSession(s, 'k', 3)).toMatchObject({ openedAt: 1, sent: { tx: '0xabc', at: 2 } });
    expect(loadSession(s, 'k', 3)?.ledger).toBeUndefined();
  });

  it('keeps a record from an earlier build with no send time for an hour from the load', () => {
    const s = store();
    s.setItem(
      'k',
      '{"ledger":1,"openedAt":1,"held":"0","base":"0","sent":{"tx":"0xabc","network":"base-sepolia","units":"5"}}',
    );
    expect(loadSession(s, 'k', 5 * 60_000)?.sent).toEqual({
      tx: '0xabc',
      network: 'base-sepolia',
      units: 5n,
      at: 5 * 60_000,
    });
  });

  it('keeps the send time and the check state a record already has', () => {
    const s = store();
    const sent = {
      tx: '0xabc',
      network: 'base-sepolia' as const,
      units: 5n,
      at: 7,
      from: '0xfrom',
      nonce: 3,
      expires: 99,
      confirmed: true as const,
      suspectAt: 3,
      unfoundAt: 4,
    };
    saveSession(s, 'k', { ...session, sent });
    expect(loadSession(s, 'k', 8)?.sent).toEqual(sent);
  });

  it('ignores a damaged sent record and keeps the rest', () => {
    const s = store();
    s.setItem(
      'k',
      '{"ledger":1,"openedAt":1,"held":"0","base":"0","sent":{"tx":"0xabc","network":"mars","units":"5"}}',
    );
    expect(loadSession(s, 'k', 2)).toEqual({ ledger: 1, openedAt: 1, held: 0n, base: 0n });
  });

  it('drops a session older than an hour so a later top-up is a new payment', () => {
    const s = store();
    saveSession(s, 'k', session);
    expect(loadSession(s, 'k', session.openedAt + SESSION_TTL_MS)).toEqual(session);
    expect(loadSession(s, 'k', session.openedAt + SESSION_TTL_MS + 1)).toBeUndefined();
  });

  it.each([
    'not json',
    '{"ledger":"x"}',
    '{"ledger":1,"openedAt":1,"held":"-1","base":"0"}',
    '{"ledger":1,"openedAt":1,"held":"1"}',
    'null',
  ])('ignores the damaged record %s', (raw) => {
    const s = store();
    s.setItem('k', raw);
    expect(loadSession(s, 'k', 2)).toBeUndefined();
  });
});

describe('arrivalsOf', () => {
  it('keeps only this customer and turns ledger seconds into milliseconds', () => {
    const deposit = (hookCustomerId: bigint): ScannedDeposit =>
      ({ hookCustomerId, ledgerTime: 100, txHash: 'h', amount: units('1') }) as ScannedDeposit;
    expect(arrivalsOf([deposit(7n), deposit(8n)], 7n)).toEqual([{ amount: units('1'), txHash: 'h', at: 100_000 }]);
    expect(arrivalsOf([{ ...deposit(7n), fee: 2000n }], 7n)).toMatchObject([{ fee: 2000n }]);
  });
});

describe('attribute', () => {
  const a = (amount: string, txHash: string): Arrival => ({ amount: units(amount), txHash, at: 1 });

  it('gives an arrival that fits the balance held at open to the earlier payment', () => {
    expect(attribute([a('4.995', 'e')], units('5'))).toEqual({ mine: [], earlier: units('4.995') });
  });

  it('keeps an arrival the balance held at open cannot explain', () => {
    expect(attribute([a('4.995', 'e'), a('2', 'm')], units('5'))).toEqual({
      mine: [a('2', 'm')],
      earlier: units('4.995'),
    });
    expect(attribute([a('2', 'm')], 0n)).toEqual({ mine: [a('2', 'm')], earlier: 0n });
  });
});

describe('the rest of a part payment', () => {
  it('treats a held amount as received only when it reaches the request', () => {
    const stage = (held: string) =>
      follow(toStellarUnits('2'), 10_000_000n, { held: toStellarUnits(held), arrivals: [], now: 0 }).stage;
    expect(stage('2')).toBe('received');
    expect(stage('1.9995')).toBe('underpaid');
  });
  it('marks an unfound sent step in the warning colour', () => {
    expect(timeline({ stage: 'sent', sent: 1n }, 'ethereum-sepolia', 1, true)[1]?.state).toBe('warn');
    expect(timeline({ stage: 'sent', sent: 1n }, 'ethereum-sepolia', 1)[1]?.state).toBe('active');
  });
  it('asks for what a deposit address accepts when the rest is smaller', () => {
    expect(restToPay(toStellarUnits('0.5'), 10_000_000n, 'ethereum-sepolia')).toBe(10_010_020n);
    expect(restToPay(toStellarUnits('0.5'), 10_000_000n, 'stellar')).toBe(10_000_000n);
  });
  it('formats the credited sum like every other amount', () => {
    const progress: Progress = {
      stage: 'credited',
      received: 1n,
      credited: toStellarUnits('12344.444333'),
      at: 1,
      txHash: 't',
    };
    expect(headline(progress, 1n, 'ethereum-sepolia')?.sub).toBe(
      'Northwind Supply credited 12,344.444333 USDC to your account.',
    );
  });
});

describe('a link naming an invoice', () => {
  const problem = (amount: string | undefined, invoice: string): string | undefined =>
    linkProblem({ customerId: '43', invoice, ...(amount && { amount }) }, config);

  it('is refused when the customer has no such invoice, with the reference cut short', () => {
    for (const amount of ['1.100022', undefined])
      expect(problem(amount, 'INV-9999')).toBe('This customer has no invoice INV-9999.');
    expect(problem('2', 'x'.repeat(500))).toBe(`This customer has no invoice ${'x'.repeat(40)}….`);
  });

  it('is refused with both amounts when the amount is not that invoice', () => {
    expect(problem('2', 'INV-4301')).toBe(
      `This link asks 2.00 USDC, but invoice INV-4301 is 1.100022 USDC. Ask ${MERCHANT_NAME} for a new link.`,
    );
    expect(problem('1.100022', 'INV-4301')).toBeUndefined();
  });

  it('takes its amount from the invoice for a zero-padded ID', () => {
    expect(withInvoiceAmount({ customerId: '0043', invoice: 'INV-4301' }, config).amount).toBe('1.100022');
    expect(withInvoiceAmount({ customerId: 'abc', invoice: 'INV-4301' }, config).amount).toBeUndefined();
  });
});

describe('a part payment of an amount with six decimals', () => {
  it.each([
    ['1.1', '1.100022', '1.10 of 1.100022 USDC arrived'],
    ['1.001001', '1.001002', '1.001001 of 1.001002 USDC arrived'],
  ])('shows every decimal of %s and %s', (received, requested, title) => {
    const progress = { stage: 'underpaid' as const, received: toStellarUnits(received), remaining: 1n };
    expect(headline(progress, toStellarUnits(requested), 'stellar')?.title).toBe(title);
    expect(headline({ ...progress, sent: true }, toStellarUnits(requested), 'stellar')?.sub).toContain(
      title.replace(' arrived', ' has arrived'),
    );
  });
});
