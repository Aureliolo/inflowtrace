import { Keypair } from '@stellar/stellar-sdk';
import { fileURLToPath } from 'node:url';
import { describe, expect, it, vi } from 'vitest';
import { USDC_ASSET } from '../burn/chains.ts';
import { DEPLOYMENTS, fakeLive } from '../live/fake.ts';
import type { Live } from '../live/live.ts';
import { depositAddress } from '../deposit/address.ts';
import { runCredit } from './credit.ts';
import { json } from '../recovery/approve.ts';
import { propose, sign, type Decision } from '../recovery/decide.ts';
import { parseDeposits } from '../recovery/load.ts';
import {
  REFUND_USAGE,
  approverRefusal,
  depositRefusal,
  readRefunds,
  refusalOf,
  runRefund,
  type RefundClient,
} from './refund.ts';

const approver = Keypair.fromRawEd25519Seed(Buffer.alloc(32, 5));
const approvers = [{ name: 'Test approver', publicKey: approver.publicKey() }];
const SENDER = '0x9eF2513068b57e791e193D9bB176216cA7182Fc6';
const STRAY = 'a'.repeat(64);
const NONCE = `0x${'12'.repeat(32)}`;
const DEMO_RECORD = fileURLToPath(new URL('../../test/fixtures/demo/refunds.json', import.meta.url));

function approval(
  overrides: {
    kind?: 'refund' | 'credit' | 'hold';
    amount?: bigint;
    sourceChain?: 0 | 6 | 'stellar';
    sender?: string;
    signer?: Keypair;
  } = {},
): Decision {
  const { kind = 'refund', amount = 1_000_000n, sourceChain = 0, sender = SENDER, signer = approver } = overrides;
  const stray = {
    txHash: STRAY,
    sender,
    sourceChain,
    asset: USDC_ASSET,
    amount,
    reason: 'AMOUNT_DUST' as const,
    candidates: [43n],
  };
  const choice = kind === 'credit' ? ({ kind, customerId: 43n } as const) : ({ kind } as const);
  return sign(propose(stray, choice, [43n]), {
    decidedBy: signer.publicKey(),
    decidedAt: new Date('2026-12-16T09:00:00Z'),
    signer,
  });
}

function client(overrides: Partial<RefundClient> = {}): RefundClient {
  return { ...fakeLive().refundClient(), ...overrides };
}

function unanswered(later: 'recorded' | 'success'): RefundClient {
  return client({
    settleRefund: vi.fn().mockImplementationOnce((_d: number, _n: string, onSigned: (h: string, e: number) => void) => {
      onSigned('pending-settle', 100);
      return Promise.reject(new Error('NOT_FOUND'));
    }),
    settle: vi.fn().mockResolvedValueOnce(later),
  });
}

const missing = (): string => {
  throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' });
};

function desk(decision: Decision, refundClient: RefundClient, record?: string, live: Partial<Live> = {}) {
  const files = new Map<string, string>([
    ['approvals.json', json({ approvals: [decision] })],
    ['approvers.json', json({ approvers })],
    [
      'deposits.json',
      JSON.stringify([
        {
          txHash: STRAY,
          ledgerTime: 1797333998,
          sourceChain: decision.sourceChain,
          sender: decision.refundTo ?? SENDER,
          amount: String(decision.amount),
          asset: decision.asset,
          destination: 'D',
          memo: null,
          hookCustomerId: null,
          chain: {
            network: 'testnet',
            ledger: 1,
            eventId: 'e',
            cctp: { sourceDomain: decision.sourceChain, nonce: NONCE, sender: SENDER },
          },
        },
      ]),
    ],
  ]);
  if (record !== undefined) files.set('refunds.json', record);
  const run = (
    args: string[] = [
      'approvals.json',
      '--tx',
      STRAY,
      '--approvers',
      'approvers.json',
      '--deposits',
      'deposits.json',
      '--record',
      'refunds.json',
    ],
  ) =>
    runRefund(
      args,
      {
        read: (p) => files.get(p) ?? missing(),
        write: (p, text) => {
          files.set(p, text);
        },
        say: vi.fn(),
        demoRecord: DEMO_RECORD,
      },
      fakeLive({ refundClient: () => refundClient, preflight: () => approver.publicKey(), ...live }),
    );
  return { run, files };
}

describe('two approvers in one approvals file', () => {
  const second = Keypair.fromRawEd25519Seed(Buffer.alloc(32, 6));
  const both = json({ approvers: [...approvers, { name: 'Second', publicKey: second.publicKey() }] });

  it('refuses a refund and a credit while their choices differ, and sends nothing', async () => {
    const settleRefund = vi.fn();
    const settleCredit = vi.fn();
    const { run, files } = desk(approval(), client({ settleRefund }));
    files.set('approvers.json', both);
    files.set('approvals.json', json({ approvals: [approval(), approval({ kind: 'credit', signer: second })] }));
    const credit = await runCredit(
      ['approvals.json', '--tx', STRAY, '--approvers', 'approvers.json', '--deposits', 'deposits.json'],
      (p) => files.get(p) ?? missing(),
      fakeLive({ creditClient: () => ({ settleCredit }), preflight: () => second.publicKey() }),
    );
    for (const r of [await run(), credit]) {
      expect(r.code).toBe(1);
      expect(r.out).toContain(`${second.publicKey()} chose credit to customer 43`);
      expect(r.out).toContain(`${approver.publicKey()} chose a refund to ${SENDER}`);
    }
    expect(settleRefund).not.toHaveBeenCalled();
    expect(settleCredit).not.toHaveBeenCalled();
  });

  it('calls a damaged record damaged and names its key, not a choice', async () => {
    const settleRefund = vi.fn();
    const { run, files } = desk(approval(), client({ settleRefund }));
    files.set('approvers.json', both);
    const damaged = { ...approval({ kind: 'credit', signer: second }), customerId: 7n };
    files.set('approvals.json', json({ approvals: [approval(), damaged] }));
    const r = await run();
    expect(r.code).toBe(1);
    expect(r.out).toContain(`The saved record under ${second.publicKey()} is damaged`);
    expect(r.out).not.toContain('chose');
    expect(settleRefund).not.toHaveBeenCalled();
  });

  it('lets the first approver finish a refund the second one half did, so the treasury burns once', async () => {
    const half = unanswered('success');
    const preflight = vi.fn().mockReturnValueOnce(second.publicKey()).mockReturnValue(approver.publicKey());
    const { run, files } = desk(approval(), half, undefined, { preflight });
    files.set('approvers.json', both);
    files.set('approvals.json', json({ approvals: [approval(), approval({ signer: second })] }));
    expect((await run()).code).toBe(1);
    expect((await run()).code).toBe(0);
    expect(half.settleRefund).toHaveBeenCalledTimes(1);
    expect(JSON.parse(files.get('refunds.json') ?? '')).toMatchObject({
      refunds: [{ approval: { signature: approval().signature }, settleTx: 'pending-settle' }],
    });
  });

  it('uses the record of the key in use when a second approver agreed later', async () => {
    const { run, files } = desk(approval(), client());
    files.set('approvers.json', both);
    files.set('approvals.json', json({ approvals: [approval(), approval({ signer: second })] }));
    expect((await run()).code).toBe(0);
    expect(JSON.parse(files.get('refunds.json') ?? '')).toMatchObject({
      refunds: [{ approval: { signature: approval().signature } }],
    });
  });
});

describe('the demo refund record', () => {
  it('is found wherever the command is run from', async () => {
    const { run, files } = desk(approval(), client());
    files.set(DEMO_RECORD, json({ refunds: [{ stray: STRAY, approval: approval(), receiveTx: 'demo-receive' }] }));
    expect((await run()).out).toContain('was already refunded, receive demo-receive.');
  });
});

describe('a refund that already arrived', () => {
  it('is reported as already received, exit 0, and is not received again', async () => {
    const receive = vi.fn(() => Promise.reject(new Error('Nonce already used')));
    const { run } = desk(approval(), client({ received: () => Promise.resolve(true), receive }));
    const result = await run();
    expect(result.code).toBe(0);
    expect(result.out).toContain('The refund had already been received on ethereum-sepolia');
    expect(receive).not.toHaveBeenCalled();
  });
});

describe('refusalOf', () => {
  it('accepts a refund signed by a listed approver', () => {
    expect(refusalOf(approval(), approvers)).toBeUndefined();
  });
  it('refuses a key that is not on the list', () => {
    expect(refusalOf(approval({ signer: Keypair.random() }), approvers)).toContain('not on the approvers list');
  });
  it('refuses a signature that does not match the approval', () => {
    expect(refusalOf({ ...approval(), amount: 9_000_000n }, approvers)).toContain('signature does not match');
  });
  it.each(['credit', 'hold'] as const)('refuses a %s', (kind) => {
    expect(refusalOf(approval({ kind }), approvers)).toBe(`This approval is for a ${kind}, not a refund.`);
  });
  it('accepts a credit as a credit, and a refund is not one', () => {
    expect(refusalOf(approval({ kind: 'credit' }), approvers, 'credit')).toBeUndefined();
    expect(refusalOf(approval(), approvers, 'credit')).toBe('This approval is for a refund, not a credit.');
  });
  it('refuses another asset', () => {
    const other = sign(
      {
        ...propose(
          {
            txHash: STRAY,
            sender: SENDER,
            sourceChain: 0,
            asset: 'EURC:G',
            amount: 10n,
            reason: 'WRONG_ASSET',
            candidates: [],
          },
          { kind: 'refund' },
          [],
        ),
      },
      { decidedBy: approver.publicKey(), decidedAt: new Date(), signer: approver },
    );
    expect(refusalOf(other, approvers)).toContain('not the USDC');
  });
  it('refuses a deposit that came from Stellar', () => {
    expect(refusalOf(approval({ sourceChain: 'stellar', sender: approver.publicKey() }), approvers)).toContain(
      'CCTP can refund to',
    );
  });
  it.each([[0n], [1_000_001n]])('refuses the amount %s, which the burn cannot carry whole', (amount) => {
    expect(refusalOf(approval({ amount }), approvers)).toContain('seventh decimal');
  });
});

describe('approverRefusal', () => {
  it('wants the stellar key in use to be the approver who signed', () => {
    expect(approverRefusal(approval(), approver.publicKey())).toBeUndefined();
    expect(approverRefusal(approval(), Keypair.random().publicKey())).toContain('the stellar key in use is');
  });
});

describe('inflowtrace refund', () => {
  it('has the treasury burn the arrival, then attests and receives, and writes the record', async () => {
    const c = client();
    const { run, files } = desk(approval(), c);
    const result = await run();
    expect(result.code).toBe(0);
    expect(c.settleRefund).toHaveBeenCalledExactlyOnceWith(0, NONCE, expect.any(Function));
    expect(c.attest).toHaveBeenCalledWith('b'.repeat(64));
    expect(c.receive).toHaveBeenCalledWith('ethereum-sepolia', { message: '0x0102', attestation: '0x03' });
    const record = JSON.parse(files.get('refunds.json') ?? '') as {
      refunds: { stray: string; settleTx: string; receiveTx: string; approval: { signature: string } }[];
    };
    expect(record.refunds).toHaveLength(1);
    expect(record.refunds[0]).toMatchObject({
      stray: STRAY,
      settleTx: 'b'.repeat(64),
      receiveTx: `0x${'e'.repeat(64)}`,
    });
    expect(record.refunds[0]?.approval.signature).toBe(approval().signature);
    expect(result.out).toContain(`https://sepolia.etherscan.io/tx/0x${'e'.repeat(64)}`);
  });

  it('refunds to Base Sepolia when the deposit came from there', async () => {
    const c = client();
    await desk(approval({ sourceChain: 6 }), c).run();
    expect(c.settleRefund).toHaveBeenCalledWith(6, NONCE, expect.any(Function));
    expect(c.receive).toHaveBeenCalledWith('base-sepolia', expect.anything());
  });

  it('refuses an unmatched deposit that was already refunded and moves nothing', async () => {
    const first = desk(approval(), client());
    await first.run();
    const c = client();
    const second = desk(approval(), c, first.files.get('refunds.json'));
    const result = await second.run();
    expect(result.code).toBe(1);
    expect(result.out).toContain('already refunded');
    expect(c.settleRefund).not.toHaveBeenCalled();
  });

  it.each([
    ['a credit', approval({ kind: 'credit' })],
    ['an unknown key', approval({ signer: Keypair.random() })],
    ['a tampered amount', { ...approval(), amount: 9_000_000n }],
  ])('refuses %s and moves nothing', async (_, decision) => {
    const c = client();
    const { run, files } = desk(decision, c);
    const result = await run();
    expect(result.code).toBe(1);
    expect(result.out).toMatch(/^Refused: /);
    expect(c.settleRefund).not.toHaveBeenCalled();
    expect(files.has('refunds.json')).toBe(false);
  });

  it('refuses to refund a deposit-address stray, since the burn would loop back', async () => {
    const factory = {
      address: `0x${'ab'.repeat(20)}`,
      initCodeHash: `0x${'cd'.repeat(32)}`,
      deployTx: `0x${'ef'.repeat(32)}`,
    } as const;
    const sender = depositAddress(factory, 999n);
    const c = client();
    const { run, files } = desk(approval({ sender }), c, undefined, {
      deployments: () => ({ ...DEPLOYMENTS, depositFactory: factory }),
    });
    files.set(
      'deposits.json',
      (files.get('deposits.json') ?? '').replace('"hookCustomerId":null', '"hookCustomerId":"999"'),
    );
    const result = await run();
    expect(result.code).toBe(1);
    expect(result.out).toContain('Refused: The deposit came through a deposit address');
    expect(c.settleRefund).not.toHaveBeenCalled();
    expect(files.has('refunds.json')).toBe(false);
  });

  it('refuses an unmatched deposit with no approval in the file', async () => {
    const result = await desk(approval(), client()).run([
      'approvals.json',
      '--tx',
      'f'.repeat(64),
      '--approvers',
      'approvers.json',
      '--deposits',
      'deposits.json',
    ]);
    expect(result).toMatchObject({ code: 1 });
    expect(result.out).toContain('no approval for deposit');
  });

  it('says nothing was sent when the settle fails before any step was saved', async () => {
    const c = client({
      settleRefund: vi
        .fn()
        .mockRejectedValueOnce(new Error('simulation failed'))
        .mockResolvedValue({ hash: 'b'.repeat(64), settled: true }),
    });
    const { run } = desk(approval(), c);
    const failed = await run();
    expect(failed.code).toBe(1);
    expect(failed.out).toContain('simulation failed');
    expect(failed.out).toContain('Nothing was sent.');
    expect((await run()).code).toBe(0);
  });

  it('stops before any step when the stellar key or the EVM key is missing', async () => {
    const c = client();
    const { files } = desk(approval(), c);
    const result = await runRefund(
      ['approvals.json', '--tx', STRAY, '--approvers', 'approvers.json', '--deposits', 'deposits.json'],
      { read: (p) => files.get(p) ?? missing(), write: vi.fn(), say: vi.fn() },
      fakeLive({
        refundClient: () => c,
        preflight: () => {
          throw new Error('The program "stellar" was not found.');
        },
      }),
    );
    expect(result.code).toBe(1);
    expect(result.out).toBe('Cannot start: The program "stellar" was not found.\nNothing was run.');
    expect(c.settleRefund).not.toHaveBeenCalled();
  });

  it('refuses when the stellar key is not the approver who signed', async () => {
    const c = client();
    const { files } = desk(approval(), c);
    const other = Keypair.random().publicKey();
    const result = await runRefund(
      ['approvals.json', '--tx', STRAY, '--approvers', 'approvers.json', '--deposits', 'deposits.json'],
      { read: (p) => files.get(p) ?? missing(), write: vi.fn(), say: vi.fn() },
      fakeLive({ refundClient: () => c, preflight: () => other }),
    );
    expect(result.out).toContain('Refused: The approval was signed by');
    expect(c.settleRefund).not.toHaveBeenCalled();
  });

  it('refuses an approval whose deposit carries no arrival from the chain', async () => {
    const c = client();
    const { run, files } = desk(approval(), c);
    const deposits = JSON.parse(files.get('deposits.json') ?? '') as { chain?: unknown }[];
    files.set('deposits.json', JSON.stringify(deposits.map((d) => ({ ...d, chain: undefined }))));
    const result = await run();
    expect(result.out).toContain('no CCTP message');
    expect(c.settleRefund).not.toHaveBeenCalled();
  });

  it('carries on from the saved settle, so the treasury burns once', async () => {
    const c = client({ receive: vi.fn().mockRejectedValueOnce(new Error('rpc down')).mockResolvedValue('0xabc') });
    const { run, files } = desk(approval(), c);
    const failed = await run();
    expect(failed.out).toContain('carry on from the last saved step');
    expect(JSON.parse(files.get('refunds.json') ?? '')).toMatchObject({ refunds: [{ settleTx: 'b'.repeat(64) }] });
    expect((await run()).code).toBe(0);
    expect(c.settleRefund).toHaveBeenCalledTimes(1);
  });

  it('exits 2 with the usage when the unmatched deposit or the approvers file is missing', async () => {
    const result = await desk(approval(), client()).run(['approvals.json']);
    expect(result).toEqual({ code: 2, out: `Usage: ${REFUND_USAGE}` });
  });
});

describe('refund safety', () => {
  const args = (record = 'refunds.json'): string[] => [
    'approvals.json',
    '--tx',
    STRAY,
    '--approvers',
    'approvers.json',
    '--deposits',
    'deposits.json',
    '--record',
    record,
  ];

  it('ignores the approval in a hand-edited record and refuses a different one', async () => {
    const forged = { ...approval(), amount: 900_000_000n, signature: 'AAAA' };
    const c = client();
    const { run } = desk(approval(), c, json({ refunds: [{ stray: STRAY, approval: forged }] }));
    const result = await run();
    expect(result.code).toBe(1);
    expect(result.out).toContain('different approval');
    expect(c.settleRefund).not.toHaveBeenCalled();
  });

  it('refuses a refund approval that a newer hold replaced', async () => {
    const c = client();
    const { run, files } = desk(approval(), c);
    files.set('approvals.json', json({ approvals: [approval(), approval({ kind: 'hold' })] }));
    const result = await run();
    expect(result.code).toBe(1);
    expect(result.out).toContain('hold');
    expect(c.settleRefund).not.toHaveBeenCalled();
  });

  it('pays a refund approval that replaced an earlier hold', async () => {
    const c = client();
    const { run, files } = desk(approval(), c);
    files.set('approvals.json', json({ approvals: [approval({ kind: 'hold' }), approval()] }));
    expect((await run()).code).toBe(0);
    expect(c.settleRefund).toHaveBeenCalledTimes(1);
  });

  it('does not refund again when another record file is given', async () => {
    const c = client();
    const first = desk(approval(), c);
    await first.run(args('refunds.json'));
    const files = first.files;
    const again = await runRefund(
      args('other.json'),
      {
        read: (p) => files.get(p) ?? missing(),
        write: (p, text) => {
          files.set(p, text);
        },
        say: vi.fn(),
        demoRecord: DEMO_RECORD,
      },
      fakeLive({ refundClient: () => c, preflight: () => approver.publicKey() }),
    );
    expect(again.code).toBe(1);
    expect(again.out).toContain('already refunded');
    expect(c.settleRefund).toHaveBeenCalledTimes(1);
  });

  it('refuses an approval that differs from the deposit', async () => {
    const c = client();
    const { run, files } = desk(approval(), c);
    files.set('deposits.json', files.get('deposits.json')?.replace('1000000', '2000000') ?? '');
    const result = await run();
    expect(result.code).toBe(1);
    expect(result.out).toContain('does not match the deposit');
    expect(c.settleRefund).not.toHaveBeenCalled();
  });

  it('refuses an unmatched deposit that is not a deposit', () => {
    expect(depositRefusal(approval(), parseDeposits('[]'))).toContain('not in the deposits file');
  });

  it('does not send a settle again while an earlier one has an unknown outcome', async () => {
    const c = client({
      settleRefund: vi.fn().mockImplementation((_d: number, _n: string, onSigned: (h: string, e: number) => void) => {
        onSigned('pending-settle', 100);
        return Promise.reject(new Error('NOT_FOUND'));
      }),
      settle: vi.fn().mockResolvedValue('unknown'),
    });
    const { run, files } = desk(approval(), c);
    expect((await run()).code).toBe(1);
    expect(JSON.parse(files.get('refunds.json') ?? '')).toMatchObject({
      refunds: [{ settlePending: { hash: 'pending-settle', expires: 100 } }],
    });
    const second = await run();
    expect(second.out).toContain('not known yet');
    expect(c.settleRefund).toHaveBeenCalledTimes(1);
  });

  it('reports a recorded approval, burns nothing and keeps no record that would block the next approval', async () => {
    const c = client({ settleRefund: vi.fn().mockResolvedValue({ hash: 'w'.repeat(64), settled: false }) });
    const { run, files } = desk(approval(), c);
    const result = await run();
    expect(result.code).toBe(0);
    expect(result.out).toContain('Approval recorded. A second approver must make the same choice.');
    expect(result.out).toContain(`https://stellar.expert/explorer/testnet/tx/${'w'.repeat(64)}`);
    expect(result.out).not.toMatch(/refunded/i);
    expect(c.attest).not.toHaveBeenCalled();
    expect(JSON.parse(files.get('refunds.json') ?? '')).toEqual({ refunds: [] });
  });

  it('reports a pending settle that only recorded the approval', async () => {
    const c = unanswered('recorded');
    const { run } = desk(approval(), c);
    await run();
    const result = await run();
    expect(result).toMatchObject({ code: 0 });
    expect(result.out).toContain('Approval recorded. A second approver must make the same choice.');
    expect(c.attest).not.toHaveBeenCalled();
  });

  it('carries on with a pending settle that did succeed', async () => {
    const c = unanswered('success');
    const { run } = desk(approval(), c);
    await run();
    expect((await run()).code).toBe(0);
    expect(c.attest).toHaveBeenCalledWith('pending-settle');
    expect(c.settleRefund).toHaveBeenCalledTimes(1);
  });
});

describe('readRefunds', () => {
  it('reads a missing record file as no refunds, also when the reader wraps the error in a plain sentence', () => {
    const wrapped = (): string => {
      throw new Error('There is no file named refunds.json.', {
        cause: Object.assign(new Error('ENOENT'), { code: 'ENOENT' }),
      });
    };
    expect(readRefunds(wrapped, 'refunds.json')).toEqual([]);
  });
});
