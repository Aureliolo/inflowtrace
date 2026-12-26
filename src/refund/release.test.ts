import { Keypair } from '@stellar/stellar-sdk';
import { describe, expect, it, vi } from 'vitest';
import { fakeLive } from '../live/fake.ts';
import { PAYOUT_USAGE, RELEASE_USAGE, runPayout, runRelease } from './release.ts';
import { NONCE, STRAY, deskFiles, signedApproval } from './testing.ts';

const TO = Keypair.random().publicKey();
const DEPOSIT = 'ab'.repeat(32);
const SECOND = 'cd'.repeat(32);
const BOTH = ['--tx', STRAY, '--tx', SECOND, '--deposits', 'deposits.json', '--to', TO];
const PLAIN = {
  txHash: DEPOSIT,
  ledgerTime: 1797333998,
  sourceChain: 'stellar',
  sender: 'S',
  amount: '5000000',
  asset: 'A',
  destination: 'D',
  memo: null,
  hookCustomerId: null,
  chain: { network: 'testnet', ledger: 1, eventId: 'e' },
};
const plainFile = (over: object = {}) => new Map([['deposits.json', JSON.stringify([{ ...PLAIN, ...over }])]]);
const missingKey = {
  preflight: () => {
    throw new Error('The program "stellar" was not found.');
  },
};

function releasing(
  overrides: Parameters<typeof fakeLive>[0] = {},
  releasePaid = vi.fn(() => Promise.resolve('d'.repeat(64))),
  releasePaidBatch = vi.fn(() => Promise.resolve('9'.repeat(64))),
) {
  const files = deskFiles(signedApproval('credit'));
  const [first] = JSON.parse(files.get('deposits.json') ?? '[]') as object[];
  files.set('deposits.json', JSON.stringify([first, { ...first, txHash: SECOND }]));
  const live = fakeLive({
    releaseClient: () => ({ releasePaid, releasePaidBatch, releaseUnrecorded: vi.fn() }),
    ...overrides,
  });
  const run = (args = ['--tx', STRAY, '--deposits', 'deposits.json', '--to', TO]) =>
    runRelease(args, (p) => files.get(p) ?? '', live);
  return { run, releasePaid, releasePaidBatch };
}

function paying(
  overrides: Parameters<typeof fakeLive>[0] = {},
  releaseUnrecorded = vi.fn(() => Promise.resolve({ hash: 'e'.repeat(64), settled: true })),
  fileOver: object = {},
) {
  const live = fakeLive({
    releaseClient: () => ({ releasePaid: vi.fn(), releasePaidBatch: vi.fn(), releaseUnrecorded }),
    ...overrides,
  });
  const files = plainFile(fileOver);
  const run = (
    args = [
      '--deposit',
      DEPOSIT,
      '--deposits',
      'deposits.json',
      '--deposits',
      'deposits.json',
      '--amount',
      '0.5',
      '--to',
      TO,
    ],
  ) => runPayout(args, (p) => files.get(p) ?? '[]', live);
  return { run, releaseUnrecorded };
}

describe('inflowtrace release', () => {
  it('releases the arrival of the deposit to the address named', async () => {
    const { run, releasePaid } = releasing();
    const result = await run();
    expect(result.code).toBe(0);
    expect(releasePaid).toHaveBeenCalledExactlyOnceWith(0, NONCE, TO, expect.any(Function));
    expect(result.out).toContain(`Released 0.1000000 USDC of deposit ${STRAY} to ${TO}.`);
    expect(result.out).toContain('d'.repeat(64));
  });

  it('releases several deposits in one batch', async () => {
    const { run, releasePaid, releasePaidBatch } = releasing();
    const result = await run(BOTH);
    expect(result.code).toBe(0);
    expect(releasePaidBatch).toHaveBeenCalledExactlyOnceWith(
      [expect.objectContaining({ domain: 0, nonce: NONCE }), expect.objectContaining({ domain: 0, nonce: NONCE })],
      TO,
      expect.any(Function),
    );
    expect(releasePaid).not.toHaveBeenCalled();
    expect(result.out).toContain(`Released 0.2000000 USDC of 2 deposits to ${TO}.`);
    expect(result.out).toContain('9'.repeat(64));
  });

  it('releases one at a time on an older build without the batch call', async () => {
    const { run, releasePaid } = releasing(
      {},
      undefined,
      vi.fn(() => Promise.reject(new Error('HostError: Error(WasmVm, MissingValue)'))),
    );
    const result = await run(BOTH);
    expect(result.code).toBe(0);
    expect(releasePaid).toHaveBeenCalledTimes(2);
    expect(result.out).toContain(`of deposit ${SECOND} to ${TO}.`);
  });

  it('keeps what was already released when a later single release fails', async () => {
    const { run } = releasing(
      {},
      vi.fn().mockResolvedValueOnce('d'.repeat(64)).mockRejectedValueOnce(new Error('Error(Contract, #8)')),
      vi.fn(() => Promise.reject(new Error('Error(WasmVm, MissingValue)'))),
    );
    const result = await run(BOTH);
    expect(result.code).toBe(1);
    expect(result.out).toContain(`of deposit ${STRAY}`);
    expect(result.out).toContain('Release failed:');
  });

  it('falls back to no single release when the batch is refused', async () => {
    const { run, releasePaid } = releasing(
      {},
      undefined,
      vi.fn(() => Promise.reject(new Error('Error(Contract, #8)'))),
    );
    expect((await run(BOTH)).code).toBe(1);
    expect(releasePaid).not.toHaveBeenCalled();
  });

  it('refuses more than 50 deposits and a deposit named twice', async () => {
    const { run, releasePaid, releasePaidBatch } = releasing();
    const many = Array.from({ length: 51 }, (_, n) => ['--tx', String(n)]).flat();
    expect((await run([...many, '--deposits', 'deposits.json', '--to', TO])).out).toBe(
      'Refused: at most 50 deposits can be released at once.',
    );
    expect((await run(['--tx', STRAY, ...BOTH])).out).toBe('Refused: a deposit is named twice.');
    expect(releasePaid).not.toHaveBeenCalled();
    expect(releasePaidBatch).not.toHaveBeenCalled();
  });

  it('shows a refusal of the contract as a plain sentence', async () => {
    const { run } = releasing(
      {},
      vi.fn(() => Promise.reject(new Error('Error(Contract, #8)'))),
    );
    expect(await run()).toEqual({
      code: 1,
      out: 'Release failed: The treasury refused: the arrival is neither a paid arrival nor a credited deposit.\nNothing else was sent.',
    });
  });

  it('stops with a plain message when the stellar CLI or key is missing', async () => {
    const { run, releasePaid } = releasing(missingKey);
    expect(await run()).toEqual({
      code: 1,
      out: 'Cannot start: The program "stellar" was not found.\nNothing was run.',
    });
    expect(releasePaid).not.toHaveBeenCalled();
  });

  it('refuses a deposit that is not in the file and an address that is not one', async () => {
    const { run, releasePaid } = releasing();
    expect((await run(['--tx', 'f'.repeat(64), '--deposits', 'deposits.json', '--to', TO])).out).toBe(
      `Refused: no deposit ${'f'.repeat(64)} in deposits.json.`,
    );
    expect((await run(['--tx', STRAY, '--deposits', 'deposits.json', '--to', 'nowhere'])).out).toBe(
      'Refused: nowhere is not a Stellar address.',
    );
    expect(releasePaid).not.toHaveBeenCalled();
  });

  it('exits 2 with the usage when an option is missing', async () => {
    expect(await releasing().run(['--tx', STRAY])).toEqual({ code: 2, out: `Usage: ${RELEASE_USAGE}` });
  });
});

describe('inflowtrace payout', () => {
  it('pays out the amount for the deposit to the address named', async () => {
    const { run, releaseUnrecorded } = paying();
    const result = await run();
    expect(result.code).toBe(0);
    expect(releaseUnrecorded).toHaveBeenCalledExactlyOnceWith(5_000_000n, TO, DEPOSIT, expect.any(Function));
    expect(result.out).toContain(`Paid out 0.5 USDC for deposit ${DEPOSIT} to ${TO}.`);
    expect(result.out).toContain('e'.repeat(64));
  });

  it('reports a payout by one approver as recorded, not paid out', async () => {
    const { run } = paying(
      {},
      vi.fn(() => Promise.resolve({ hash: 'e'.repeat(64), settled: false })),
    );
    const result = await run();
    expect(result.code).toBe(0);
    expect(result.out).toContain('Approval recorded. A second approver must make the same choice.');
    expect(result.out).toContain('The second approver runs this same command with their own STELLAR_SECRET_KEY.');
    expect(result.out).toContain('e'.repeat(64));
    expect(result.out).not.toContain('Paid out');
  });

  it('shows a deposit that was already paid out as a plain sentence', async () => {
    const { run } = paying(
      {},
      vi.fn(() => Promise.reject(new Error('Error(Contract, #11)'))),
    );
    expect(await run()).toEqual({
      code: 1,
      out: 'Payout failed: The treasury refused: that deposit was already paid out.\nNothing else was sent.',
    });
  });

  it('stops with a plain message when the stellar CLI or key is missing', async () => {
    const { run, releaseUnrecorded } = paying(missingKey);
    expect(await run()).toEqual({
      code: 1,
      out: 'Cannot start: The program "stellar" was not found.\nNothing was run.',
    });
    expect(releaseUnrecorded).not.toHaveBeenCalled();
  });

  it.each([
    [
      ['--deposit', 'abc', '--deposits', 'deposits.json', '--amount', '1', '--to', TO],
      'Refused: the deposit must be a transaction hash of 64 hex digits.',
    ],
    [
      ['--deposit', DEPOSIT, '--deposits', 'deposits.json', '--amount', '0', '--to', TO],
      'Refused: the amount must be more than zero, in whole USDC with up to 7 decimals.',
    ],
    [
      ['--deposit', DEPOSIT, '--deposits', 'deposits.json', '--amount', '-1', '--to', TO],
      'Refused: the amount must be more than zero, in whole USDC with up to 7 decimals.',
    ],
    [
      ['--deposit', DEPOSIT, '--deposits', 'deposits.json', '--amount', '1', '--to', 'nowhere'],
      'Refused: nowhere is not a Stellar address.',
    ],
  ])('refuses %j before sending anything', async (args, out) => {
    const { run, releaseUnrecorded } = paying();
    expect(await run(args)).toEqual({ code: 1, out });
    expect(releaseUnrecorded).not.toHaveBeenCalled();
  });

  it.each([
    [
      'one that is in no file',
      '0.5',
      { txHash: 'cd'.repeat(32) },
      'Refused: no deposit ' + DEPOSIT + ' in deposits.json.',
    ],
    [
      'a CCTP arrival',
      '0.5',
      { chain: { ...PLAIN.chain, cctp: { sourceDomain: 0, nonce: NONCE, sender: 'x' } } },
      'Refused: the deposit has a CCTP arrival, so release or refund it instead.',
    ],
    [
      'one already settled',
      '0.5',
      { chain: { ...PLAIN.chain, settled: { kind: 'payout', txHash: 'f'.repeat(64) } } },
      'Refused: the deposit was already settled (payout).',
    ],
    [
      'more than the deposit',
      '5',
      { amount: '4000000' },
      'Refused: the amount is more than the deposit of 0.4000000 USDC.',
    ],
  ])('refuses a payout for %s', async (_name, amountArg, fileOver, out) => {
    const { run, releaseUnrecorded } = paying({}, undefined, fileOver);
    const args = ['--deposit', DEPOSIT, '--deposits', 'deposits.json', '--amount', amountArg, '--to', TO];
    expect(await run(args)).toEqual({ code: 1, out });
    expect(releaseUnrecorded).not.toHaveBeenCalled();
  });

  it('exits 2 with the usage when an option is missing', async () => {
    expect(await paying().run(['--deposit', DEPOSIT, '--deposits', 'deposits.json'])).toEqual({
      code: 2,
      out: `Usage: ${PAYOUT_USAGE}`,
    });
  });
});

describe('a lost answer', () => {
  const hash = '9'.repeat(64);
  const lost = (onSigned: unknown) => {
    (onSigned as (h: string) => void)(hash);
    return Promise.reject(new Error('fetch failed'));
  };

  it.each([
    [
      'release',
      () =>
        releasing(
          {},
          vi.fn((...args: unknown[]) => lost(args[3])),
        ).run(),
    ],
    [
      'payout',
      () =>
        paying(
          {},
          vi.fn((...args: unknown[]) => lost(args[3])),
        ).run(),
    ],
  ])('%s names the sent transaction', async (_name, run) => {
    const { out } = await run();
    expect(out).toContain('its result is unknown');
    expect(out).toContain(hash);
    expect(out).not.toContain('Nothing else was sent');
  });
});
