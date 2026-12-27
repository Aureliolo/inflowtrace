import { ml_dsa44 } from '@noble/post-quantum/ml-dsa.js';
import { Address, scValToNative } from '@stellar/stellar-sdk';
import { describe, expect, it } from 'vitest';
import type { Deposit } from '../recovery/types.ts';
import { pqKeyId } from '../refund/pq.ts';
import type { Call, Simulate } from './attack.ts';
import { runAttack, type AttackIo } from './cli.ts';
import { MADE_UP, signatureFile } from './signatures.ts';

const id = (n: number): string => Address.contract(Buffer.alloc(32, n)).toString();
const nonce = (n: number): string => '0x' + n.toString(16).padStart(2, '0').repeat(32);
const sender = '0x9a1462A5d83306881beDd4ef96329d53fbdbEAa3';
const contract = (n: number) => ({ id: id(n), wasmHash: 'a', deployTx: 'b' });
const pair = (n: number, extra: object = {}) => ({
  usdc: id(8),
  transmitter: id(7),
  treasury: contract(n),
  receiver: contract(n + 1),
  customerIds: ['7'],
  ...extra,
});
const seed = Buffer.alloc(32, 5).toString('hex');
const publicKey = Buffer.from(ml_dsa44.keygen(Buffer.from(seed, 'hex')).publicKey).toString('hex');
const deployments = {
  network: 'testnet',
  deployedAt: 'now',
  deployer: 'GBP5TNABPM56T6YJ4JMH4VDNC4GYE2PUGPWDOVQS4GIFFFNZVWD4ACPY',
  ...pair(1),
  sandbox: { network: 'testnet', deployedAt: 'now', deployer: 'x', ...pair(3), pqApprover: pqKeyId(publicKey) },
};

const deposit = (n: number, customer: bigint): Deposit => ({
  txHash: '',
  ledgerTime: 0,
  sourceChain: 0,
  sender,
  amount: 10_000_200n,
  asset: '',
  destination: '',
  memo: null,
  hookCustomerId: customer,
  chain: { network: 'testnet', ledger: 1, eventId: '', cctp: { sourceDomain: 0, nonce: nonce(n), sender } },
});

const pinned = {
  open: { domain: 0, nonce: nonce(1) },
  paid: { domain: 0, nonce: nonce(2) },
  refunded: { domain: 2, nonce: nonce(3) },
  credited: { domain: 0, nonce: nonce(4) },
};
const forged = { message: '0xabcd', attestation: '0x1234' };
const files: Record<string, string> = {
  'deployments.json': JSON.stringify(deployments),
  'data/sandbox-pq-approver.json': JSON.stringify({ publicKey }),
  'data/attack-deposits.json': JSON.stringify({ ...pinned, forged }),
  'data/attack-signatures.json': signatureFile(seed, id(3), id(1)),
};

const sandboxApprover = 'GCKLSF7PQXYISQCO22FXMW3QLZRRDXQRIJHZNT2QYVEFIRSM4TWTCILM';
const arrivals = Object.values(pinned).map((at) => at.nonce);
const settlements: Record<string, unknown> = { [nonce(3)]: ['Refunded'], [nonce(4)]: ['Credited', 7n] };

interface World {
  answer?: (call: Call, index: number) => string | undefined;
  open?: Deposit[];
  onChain?: string[];
  settled?: Record<string, unknown>;
  balance?: unknown;
  change?: Record<string, string>;
}

const expected = [
  '#1',
  '#1',
  '#1',
  '#2',
  '#4',
  '#5',
  '#8',
  '#10',
  '#9',
  'Auth',
  '#8',
  '#6002',
  '#3',
  '#3',
  '#3',
  '#3',
  '#12',
].map((code) => (code === 'Auth' ? 'Error(Auth, InvalidAction)' : `Error(Contract, ${code})`));
const refusals = [...expected, 'Error(Crypto, InvalidInput)', 'Error(Crypto, InvalidInput)'];

const io = ({
  answer = (_call, i) => refusals[i],
  open = [deposit(5, 99n)],
  onChain = arrivals,
  settled = settlements,
  balance = 154_997_400n,
  change = {},
}: World = {}): AttackIo & { calls: Call[]; reads: Call[] } => {
  const calls: Call[] = [];
  const reads: Call[] = [];
  const simulate: Simulate = (call) => {
    if (call.method === 'balance') {
      reads.push(call);
      return Promise.resolve({ error: undefined, value: balance });
    }
    if (call.method === 'arrival' || call.method === 'settlement') {
      reads.push(call);
      const [, arg] = call.args;
      if (arg === undefined) throw new Error(call.method);
      const key = '0x' + Buffer.from(scValToNative(arg) as Uint8Array).toString('hex');
      const value =
        call.method === 'arrival' ? (onChain.includes(key) ? { amount: 1n } : null) : (settled[key] ?? null);
      return Promise.resolve({ error: undefined, value });
    }
    calls.push(call);
    return Promise.resolve({ error: answer(call, calls.length - 1) });
  };
  return {
    calls,
    reads,
    read: (path) => ({ ...files, ...change })[path] ?? '',
    root: (path) => path,
    deploymentsPath: 'deployments.json',
    rpcUrl: 'http://rpc.invalid',
    deposits: () => Promise.resolve(open),
    simulate: () => simulate,
  };
};

const limited = (
  decisions: unknown,
  override: (call: Call) => ReturnType<Simulate> | undefined,
  answer?: World['answer'],
) => {
  const run = io({
    change: {
      'deployments.json': JSON.stringify({
        ...deployments,
        sandbox: { ...deployments.sandbox, deployer: deployments.deployer, approverLimit: '10000000' },
      }),
      'data/sandbox-approver.json': JSON.stringify({ publicKey: sandboxApprover }),
    },
    ...(answer && { answer }),
  });
  const simulate = run.simulate('', '');
  const held: Simulate = (call) =>
    call.method === 'decisions'
      ? Promise.resolve({ error: undefined, value: decisions })
      : (override(call) ?? simulate(call));
  return { ...run, simulate: () => held };
};

describe('runAttack', () => {
  it('runs every attack with no secret and exits 0 when all are refused as planned', async () => {
    const run = io();
    const { code, out } = await runAttack([], run);
    expect(out).toContain('simulated only');
    expect(out).toContain('19 refused, 0 accepted, 0 unexpected, 4 skipped.');
    expect(out).toContain('a_signature_for_another_deposit_amount_or_customer_is_refused');
    expect(run.calls.filter((c) => c.method === 'settle_refund_pq')).toHaveLength(3);
    expect(code).toBe(0);
  });

  it('reads the Test mode decisions and attacks the two-approver rule when the record has a limit', async () => {
    const decisions = [{ approver: ['Stellar', sandboxApprover], choice: ['Credit', 7n] }];
    const run = limited(
      decisions,
      (call) => {
        if (call.contract === id(3) && ['settle_refund', 'settle_credit'].includes(call.method))
          return Promise.resolve({ error: undefined, value: false });
        if (call.method === 'add_approver') return Promise.resolve({ error: 'Error(Contract, #13)' });
        return undefined;
      },
      (_call, i) => (i === 0 ? 'Error(Contract, #10)' : refusals[i - 1]),
    );
    const { out } = await runAttack([], run);
    expect(out).toContain('the same approver voting twice on a waiting deposit');
    expect(out).toContain('22 refused, 0 accepted, 0 unexpected, 1 skipped.');
  });

  it('does not cast the second refund vote when another approver already chose refund', async () => {
    const decisions = [{ approver: ['PostQuantum', Buffer.alloc(32)], choice: ['Refund'] }];
    const sent: Call[] = [];
    const { out } = await runAttack(
      [],
      limited(decisions, (call) => {
        if (call.contract === id(3) && call.method === 'settle_refund') sent.push(call);
        return undefined;
      }),
    );
    expect(out).toContain('already has a refund vote from another approver');
    expect(sent).toHaveLength(0);
  });

  it('signs as the approver the record names, and as the deployer when it names none', async () => {
    const approver = 'GCKLSF7PQXYISQCO22FXMW3QLZRRDXQRIJHZNT2QYVEFIRSM4TWTCILM';
    for (const [change, signer] of [
      [{}, deployments.deployer],
      [{ 'deployments.json': JSON.stringify({ ...deployments, approver }) }, approver],
    ] as const) {
      const run = io({ change });
      await runAttack([], run);
      const call = run.calls.find((c) => c.method === 'release_unrecorded');
      expect(call?.args[0] && scValToNative(call.args[0])).toBe(signer);
    }
  });

  it('reads the pinned deposits from the main contracts and checks the made-up one is absent', async () => {
    const run = io();
    await runAttack([], run);
    expect(run.reads.filter((c) => c.method === 'settlement').map((c) => c.contract)).toEqual([
      id(1),
      id(1),
      id(1),
      id(1),
    ]);
    expect(run.reads.filter((c) => c.method === 'arrival').map((c) => c.contract)).toEqual([
      id(2),
      id(2),
      id(2),
      id(2),
      id(4),
      id(2),
    ]);
  });

  it('says the payout attack proves nothing when the whole balance is paid out', async () => {
    const { code, out } = await runAttack(
      [],
      io({ answer: (call, i) => (call.method === 'release_unrecorded' && i === 7 ? undefined : refusals[i]) }),
    );
    expect(out).toContain('Either the whole balance is unrecorded');
    expect(code).toBe(1);
  });

  it('needs no scan of the main pair', async () => {
    const seen: string[] = [];
    const run = io();
    await runAttack([], {
      ...run,
      deposits: (_url, record) => {
        seen.push(record.treasury.id);
        return Promise.resolve([deposit(5, 99n)]);
      },
    });
    expect(seen).toEqual([id(3)]);
  });

  it('exits 1 and names the attack when one is accepted', async () => {
    const { code, out } = await runAttack([], io({ answer: () => undefined }));
    expect(out).toContain('accepted');
    expect(code).toBe(1);
  });

  it('exits 0, counts no skip as refused and says to try again when no Test mode deposit is open', async () => {
    const { code, out } = await runAttack([], io({ open: [] }));
    expect(out).toContain('Press "Send test payment"');
    expect(out).toContain('16 refused, 0 accepted, 0 unexpected, 7 skipped.');
    expect(out).toContain('proves nothing about them');
    expect(code).toBe(0);
  });

  it.each([
    [
      'a pinned deposit is not on chain',
      { onChain: arrivals.slice(1) },
      'open deposit in data/attack-deposits.json is not recorded',
    ],
    ['a pinned deposit changed state', { settled: {} }, 'no longer refunded'],
    ['the made-up deposit exists', { onChain: [...arrivals, MADE_UP.nonce] }, 'made-up deposit'],
    [
      'the signatures do not verify',
      { change: { 'data/attack-signatures.json': signatureFile('06'.repeat(32), id(3), id(1)) } },
      'does not verify against the listed post-quantum key',
    ],
    [
      'the public key is not the listed one',
      { change: { 'data/sandbox-pq-approver.json': JSON.stringify({ publicKey: 'ab' }) } },
      'is not the post-quantum key the record lists',
    ],
    ['the treasury balance cannot be read', { balance: null }, 'balance of the main treasury cannot be read'],
    [
      'there is no Test mode pair',
      { change: { 'deployments.json': JSON.stringify({ ...deployments, sandbox: undefined }) } },
      'no Test mode pair',
    ],
  ] as [string, World, string][])('exits 1 when %s', async (_name, world, message) => {
    const { code, out } = await runAttack([], io(world));
    expect(out).toContain(message);
    expect(code).toBe(1);
  });

  const flaky = (failures: number, failure: unknown) => {
    const run = io();
    const simulate = run.simulate('', '');
    let left = failures;
    const asked: Simulate = async (call) => {
      if (left > 0) {
        left -= 1;
        await Promise.reject(failure as Error);
      }
      return simulate(call);
    };
    return { ...run, simulate: () => asked };
  };

  it('asks a failed network read once more', async () => {
    const { code, out } = await runAttack([], flaky(1, { code: -32000, message: 'busy' }));
    expect(out).toContain('19 refused, 0 accepted, 0 unexpected, 4 skipped.');
    expect(code).toBe(0);
  });

  it('prints the message and code of a thrown value that is not an Error', async () => {
    const { code, out } = await runAttack([], flaky(2, { code: -32000, message: 'busy' }));
    expect(out).toBe('Attack check failed: busy (code -32000)');
    expect(code).toBe(1);
  });

  it('does not ask again when an attack is accepted', async () => {
    const run = io({ answer: () => undefined });
    await runAttack([], run);
    const once = io();
    await runAttack([], once);
    expect(run.calls).toHaveLength(once.calls.length);
  });

  it('exits 2 for an unknown option', async () => {
    expect((await runAttack(['--wat'], io())).code).toBe(2);
  });
});
