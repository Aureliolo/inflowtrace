import { Networks, StrKey, TransactionBuilder, xdr, type Transaction } from '@stellar/stellar-sdk/base';
import { describe, expect, it } from 'vitest';
import { offerTrial, type TrialIo } from './offer-run.ts';

type Fault = 'landed' | 'dropped';

const hex = (bytes: Uint8Array): string => Buffer.from(bytes).toString('hex');
const reply = (status: number, body: object = {}) =>
  Promise.resolve({ ok: status === 200, status, json: () => Promise.resolve(body) });

const failed = xdr.TransactionResult.fromXdr('AAAAAAAAAGT/////AAAAAQAAAAAAAAAP/////wAAAAA=', 'base64').toXdr('base64');

function ledger() {
  let time = Date.parse('2026-12-22T15:00:00Z');
  const funded = new Set<string>();
  const open = new Set<string>();
  const kept = new Map<string, boolean>();
  const submitted: string[] = [];
  const seen: string[] = [];
  const faults: { next?: Fault; lookups?: 'down'; friendbot?: 'down' } = {};

  function apply(tx: Transaction): boolean {
    const [op] = tx.operations;
    if (op?.type === 'createClaimableBalance') open.add(tx.getClaimableBalanceId(0));
    if (op?.type !== 'claimClaimableBalance') return true;
    return open.delete(op.balanceId);
  }

  const io: TrialIo = {
    now: () => new Date(time),
    sleep: (ms) => {
      time += ms;
      return Promise.resolve();
    },
    fetch: (url, init) => {
      seen.push(url, init?.body ?? '');
      const { hostname, pathname, searchParams } = new URL(url);
      if (hostname === 'friendbot.stellar.org') {
        if (faults.friendbot) return Promise.reject(new TypeError('Failed to fetch'));
        funded.add(searchParams.get('addr') ?? '');
        return reply(200);
      }
      const [, root, id = ''] = pathname.split('/');
      if (root === 'accounts') return funded.has(id) ? reply(200, { sequence: '100' }) : reply(404);
      if (init === undefined) {
        if (faults.lookups) return reply(503);
        const successful = kept.get(id);
        return successful === undefined ? reply(404) : reply(200, { successful, result_xdr: failed });
      }
      const envelope = new URLSearchParams(init.body).get('tx') ?? '';
      const tx = TransactionBuilder.fromXdr(envelope, Networks.TESTNET) as Transaction;
      const hash = hex(tx.hash());
      submitted.push(hash);
      const fault = faults.next;
      delete faults.next;
      if (fault === 'dropped') return reply(504);
      const successful = apply(tx);
      kept.set(hash, successful);
      if (fault === 'landed') return Promise.reject(new TypeError('Failed to fetch'));
      return successful
        ? reply(200)
        : reply(400, { extras: { result_codes: { transaction: 'tx_failed', operations: ['op_does_not_exist'] } } });
    },
  };
  return { io, faults, submitted, seen, open };
}

async function offered() {
  const fake = ledger();
  const trial = offerTrial(fake.io);
  await trial.setUp();
  await trial.offer();
  return { ...fake, trial };
}

describe('the offer trial', () => {
  it('sets up, offers and shows where the money is', async () => {
    const fake = ledger();
    const trial = offerTrial(fake.io);
    expect(await trial.offer()).toEqual({ outcome: 'not-run', why: 'not-yet' });
    expect(await trial.accept()).toEqual({ outcome: 'not-run', why: 'not-yet' });
    expect(await trial.setUp()).toEqual({ outcome: 'ok', hash: fake.submitted[0] });
    expect(trial.state().holder).toBe('business');
    expect(await trial.offer()).toEqual({ outcome: 'ok', hash: fake.submitted[1] });
    expect(trial.state()).toMatchObject({ holder: 'offer', balanceId: [...fake.open][0] });
  });

  it.each([
    ['accept', 'takeBack', 'sender'],
    ['takeBack', 'accept', 'business'],
  ] as const)('refuses %s then %s, with the failed hash', async (first, second, holder) => {
    const { trial, submitted } = await offered();
    expect(await trial[first]()).toEqual({ outcome: 'ok', hash: submitted[2] });
    expect(await trial[second]()).toEqual({ outcome: 'refused', hash: submitted[3], code: 'op_does_not_exist' });
    expect(trial.state().holder).toBe(holder);
    expect(trial.state().results[first]?.outcome).toBe('ok');
  });

  it('refuses a second offer, also after it was taken back', async () => {
    const { trial, submitted } = await offered();
    expect(await trial.offer()).toEqual({ outcome: 'not-run', why: 'done' });
    await trial.takeBack();
    expect(await trial.offer()).toEqual({ outcome: 'not-run', why: 'done' });
    expect(await trial.setUp()).toEqual({ outcome: 'not-run', why: 'done' });
    expect(submitted).toHaveLength(3);
  });

  it('runs one step at a time', async () => {
    const { trial, submitted } = await offered();
    const [first, second] = await Promise.all([trial.accept(), trial.takeBack()]);
    expect(first.outcome).toBe('ok');
    expect(second).toEqual({ outcome: 'not-run', why: 'busy' });
    expect(submitted).toHaveLength(3);
  });

  it('finds a lost reply that had landed, and sends once', async () => {
    const { trial, submitted, faults } = await offered();
    faults.next = 'landed';
    expect(await trial.accept()).toEqual({ outcome: 'ok', hash: submitted[2] });
    expect(submitted).toHaveLength(3);
  });

  it('reads the code of a lost reply that had failed', async () => {
    const { trial, submitted, faults } = await offered();
    await trial.accept();
    faults.next = 'landed';
    expect(await trial.takeBack()).toMatchObject({ outcome: 'refused', hash: submitted[3] });
    expect(trial.state().results.takeBack).toHaveProperty('code', 'op_does_not_exist');
  });

  it('says unreached only once a lost submit can no longer land', async () => {
    const { trial, submitted, faults, io } = await offered();
    const from = io.now().getTime();
    faults.next = 'dropped';
    expect(await trial.accept()).toEqual({ outcome: 'unreached' });
    expect(io.now().getTime() - from).toBeGreaterThan(60_000);
    expect(submitted).toHaveLength(3);
    expect(trial.state().holder).toBe('offer');
    expect((await trial.accept()).outcome).toBe('ok');
  });

  it('looks an unresolved offer up again and never makes another', async () => {
    const fake = ledger();
    const trial = offerTrial(fake.io);
    await trial.setUp();
    fake.faults.next = 'landed';
    fake.faults.lookups = 'down';
    const lost = await trial.offer();
    expect(lost).toEqual({ outcome: 'unreached', hash: fake.submitted[1] });
    delete fake.faults.lookups;
    expect(await trial.offer()).toEqual({ outcome: 'ok', hash: fake.submitted[1] });
    expect(fake.submitted).toHaveLength(2);
    expect(trial.state().balanceId).toBe([...fake.open][0]);
  });

  it('says unreached when friendbot gives no money', async () => {
    const fake = ledger();
    fake.faults.friendbot = 'down';
    const trial = offerTrial(fake.io);
    expect(await trial.setUp()).toEqual({ outcome: 'unreached' });
    delete fake.faults.friendbot;
    expect((await trial.setUp()).outcome).toBe('ok');
  });

  it('calls testnet Horizon and friendbot and nothing else', async () => {
    const { trial, seen } = await offered();
    await trial.accept();
    await trial.takeBack();
    const hosts = seen.filter((_, index) => index % 2 === 0).map((url) => new URL(url).hostname);
    expect(new Set(hosts)).toEqual(new Set(['friendbot.stellar.org', 'horizon-testnet.stellar.org']));
  });

  it('never hands out a secret key', async () => {
    const { trial, seen } = await offered();
    const results = [await trial.accept(), await trial.takeBack()];
    const out = JSON.stringify([results, trial.state(), seen.map((text) => decodeURIComponent(text))]);
    const keys = out.match(/S[A-Z2-7]{55}/g) ?? [];
    expect(keys.filter((key) => StrKey.isValidEd25519SecretSeed(key))).toEqual([]);
  });
});
