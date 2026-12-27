import { Keypair, xdr, type Transaction } from '@stellar/stellar-sdk/base';
import { NETWORKS } from '../memos/horizon.ts';
import { balanceIdOf, claimOffer, refundOffer, strayPayment } from '../memos/offer.ts';

const FRIENDBOT = 'https://friendbot.stellar.org/?addr=';
const LOOK_EVERY_MS = 2000;
const LATE_MS = 10_000;
const GIVE_UP_MS = 30_000;

export interface TrialIo {
  fetch: (
    url: string,
    init?: { method: 'POST'; headers: Record<string, string>; body: string },
  ) => Promise<{ ok: boolean; status: number; json(): Promise<unknown> }>;
  now: () => Date;
  sleep: (ms: number) => Promise<void>;
}

export type Step = 'setUp' | 'offer' | 'accept' | 'takeBack';

/** An unreached result with a hash may still have gone through. */
export type LedgerResult =
  | { readonly outcome: 'ok'; readonly hash: string }
  | { readonly outcome: 'refused'; readonly hash: string; readonly code: string }
  | { readonly outcome: 'unreached'; readonly hash?: string };

export type StepResult = LedgerResult | { readonly outcome: 'not-run'; readonly why: 'busy' | 'not-yet' | 'done' };

export type Holder = 'sender' | 'business' | 'offer';

export interface TrialState {
  readonly sender: string;
  readonly business: string;
  readonly holder: Holder;
  readonly running?: Step;
  readonly results: Readonly<Partial<Record<Step, LedgerResult>>>;
  readonly balanceId?: string;
}

interface Sent {
  hash: string;
  until: number;
}

const AFTER: Record<Step, Holder> = { setUp: 'business', offer: 'offer', accept: 'sender', takeBack: 'business' };
const BEATEN: Partial<Record<Step, Holder>> = { accept: 'business', takeBack: 'sender' };

const hexOf = (bytes: Uint8Array): string => Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');

function codeOf(resultXdr: string): string {
  const { result } = xdr.TransactionResult.fromXdr(resultXdr, 'base64').toJson() as {
    result: { tx_failed?: { op_inner?: Record<string, string> }[] };
  };
  const [code] = Object.values(result.tx_failed?.[0]?.op_inner ?? {});
  return code === undefined ? 'tx_failed' : `op_${code}`;
}

export function offerTrial(io: TrialIo) {
  const sender = Keypair.random();
  const business = Keypair.random();
  const results: Partial<Record<Step, LedgerResult>> = {};
  const sent = new Map<Step, Sent>();
  let holder: Holder = 'sender';
  let running: Step | undefined;
  let balanceId = '';

  const horizon = (path: string) => io.fetch(NETWORKS.testnet.url + path);

  async function sequenceOf(key: Keypair): Promise<string> {
    const response = await horizon(`/accounts/${key.publicKey()}`);
    if (!response.ok) throw new Error('The account was not read.');
    return ((await response.json()) as { sequence: string }).sequence;
  }

  async function lookUp({ hash, until }: Sent): Promise<LedgerResult> {
    for (;;) {
      try {
        const response = await horizon(`/transactions/${hash}`);
        if (response.ok) {
          const found = (await response.json()) as { successful: boolean; result_xdr: string };
          return found.successful
            ? { outcome: 'ok', hash }
            : { outcome: 'refused', hash, code: codeOf(found.result_xdr) };
        }
        // Past its time limit, a transaction the ledger does not hold can never get in.
        if (response.status === 404 && io.now().getTime() > until + LATE_MS) return { outcome: 'unreached' };
      } catch {
        // A failed lookup says nothing, so it is asked again.
      }
      if (io.now().getTime() > until + GIVE_UP_MS) return { outcome: 'unreached', hash };
      await io.sleep(LOOK_EVERY_MS);
    }
  }

  async function submit(step: Step, tx: Transaction): Promise<LedgerResult> {
    const hash = hexOf(tx.hash());
    const pending = { hash, until: Number(tx.timeBounds?.maxTime) * 1000 };
    sent.set(step, pending);
    try {
      const response = await io.fetch(`${NETWORKS.testnet.url}/transactions`, {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ tx: tx.toXdr() }).toString(),
      });
      if (response.ok) return { outcome: 'ok', hash };
      if (response.status === 400) {
        const { extras } = (await response.json()) as {
          extras: { result_codes: { transaction: string; operations?: string[] } };
        };
        const { transaction, operations = [] } = extras.result_codes;
        return transaction === 'tx_failed'
          ? { outcome: 'refused', hash, code: operations[0] ?? transaction }
          : { outcome: 'unreached' };
      }
    } catch {
      // The reply was lost, so only the ledger knows what happened.
    }
    return lookUp(pending);
  }

  async function send(step: Step, key: Keypair, build: (sequence: string) => Transaction): Promise<LedgerResult> {
    const before = sent.get(step);
    let result: LedgerResult | undefined = before && (await lookUp(before));
    if (result === undefined || (result.outcome === 'unreached' && result.hash === undefined)) {
      const tx = build(await sequenceOf(key));
      tx.sign(key);
      result = await submit(step, tx);
    }
    if (result.outcome !== 'unreached' || result.hash === undefined) sent.delete(step);
    return result;
  }

  async function fund(key: Keypair): Promise<void> {
    try {
      if ((await io.fetch(FRIENDBOT + key.publicKey())).ok) return;
    } catch {
      // The money may have arrived all the same.
    }
    await sequenceOf(key);
  }

  async function run(step: Step, ready: boolean, work: () => Promise<LedgerResult>): Promise<StepResult> {
    if (running) return { outcome: 'not-run', why: 'busy' };
    if (!ready) return { outcome: 'not-run', why: 'not-yet' };
    if ((step === 'setUp' || step === 'offer') && results[step]?.outcome === 'ok')
      return { outcome: 'not-run', why: 'done' };
    running = step;
    let result: LedgerResult;
    try {
      result = await work();
    } catch {
      result = { outcome: 'unreached' };
    }
    running = undefined;
    if (results[step]?.outcome !== 'ok') results[step] = result;
    if (result.outcome === 'ok') holder = AFTER[step];
    else if (result.outcome === 'refused' && result.code === 'op_does_not_exist' && holder === 'offer')
      holder = BEATEN[step] ?? holder;
    return result;
  }

  const claim = (step: 'accept' | 'takeBack', key: Keypair): Promise<StepResult> =>
    run(step, results.offer?.outcome === 'ok', () =>
      send(step, key, (sequence) => claimOffer(key.publicKey(), sequence, balanceId, io.now())),
    );

  return {
    state: (): TrialState => ({
      sender: sender.publicKey(),
      business: business.publicKey(),
      holder,
      results: { ...results },
      ...(running && { running }),
      ...(results.offer?.outcome === 'ok' && { balanceId }),
    }),
    setUp: (): Promise<StepResult> =>
      run('setUp', true, async () => {
        await Promise.all([fund(sender), fund(business)]);
        return send('setUp', sender, (sequence) =>
          strayPayment(sender.publicKey(), sequence, business.publicKey(), io.now()),
        );
      }),
    offer: (): Promise<StepResult> => {
      const deposit = results.setUp;
      return run('offer', deposit?.outcome === 'ok', () =>
        send('offer', business, (sequence) => {
          const to = { sender: sender.publicKey(), hash: deposit?.outcome === 'ok' ? deposit.hash : '' };
          const tx = refundOffer(business.publicKey(), sequence, to, io.now());
          balanceId = balanceIdOf(tx);
          return tx;
        }),
      );
    },
    accept: (): Promise<StepResult> => claim('accept', sender),
    takeBack: (): Promise<StepResult> => claim('takeBack', business),
  };
}
