import { ml_dsa44 } from '@noble/post-quantum/ml-dsa.js';
import { Keypair, Networks, nativeToScVal, type xdr } from '@stellar/stellar-sdk';
import { STELLAR_DOMAIN } from '../burn/chains.ts';
import { MIN_ATTRIBUTABLE } from '../minimum.ts';
import { signApproval, type ApprovalFields } from '../refund/pq.ts';
import type { Deposit } from '../recovery/types.ts';
import { formatExact } from '../recovery/format.ts';
import { MADE_UP, type Signatures } from './signatures.ts';

export interface Call {
  contract: string;
  method: string;
  args: xdr.ScVal[];
  enforceAuth?: boolean;
}

export type Simulate = (call: Call) => Promise<{ error: string | undefined; value?: unknown }>;

export interface Attack {
  name: string;
  invariant: string;
  call: Call;
  expect: string;
  waits?: true;
  accepted?: string;
}

export interface Skipped {
  name: string;
  invariant: string;
  why: string;
  proof: string;
}

export interface Pinned {
  domain: number;
  nonce: string;
}

export interface MainPair {
  treasury: string;
  receiver: string;
  admin: string;
  approver: string;
  open: Pinned;
  paid: Pinned;
  refunded: Pinned;
  credited: Pinned;
  balance: bigint;
  forged: { message: string; attestation: string };
}

export interface Held extends Pinned {
  amount: bigint;
  sender: string;
}

export interface Vote extends Pinned {
  method: 'settle_refund' | 'settle_credit';
  customerId?: bigint;
}

export interface TwoApprovers {
  limit: bigint;
  approver: string;
  admin: string;
  above: Held | undefined;
  aboveWaiting?: boolean;
  voted: Vote | undefined;
  unrecorded: boolean;
}

export interface TestPair {
  treasury: string;
  open: Held | undefined;
  two?: TwoApprovers | undefined;
}

export interface PqKey {
  publicKey: string;
}

type Outcome = 'refused' | 'accepted' | 'unexpected';

export interface Result {
  name: string;
  invariant: string;
  outcome: Outcome;
  detail: string;
}

const NEVER_ARRIVED = '0x' + 'ff'.repeat(32);
const NEVER_ISSUED = 999_999_999n;
const HUGE = 10n ** 18n;

export function openDeposits(deposits: readonly Deposit[], customerIds: readonly string[]): Held[] {
  const issued = new Set(customerIds);
  return deposits.flatMap(({ amount, hookCustomerId, chain }) => {
    const cctp = chain?.cctp;
    if (cctp === undefined || chain?.settled !== undefined || cctp.sourceDomain === STELLAR_DOMAIN) return [];
    if (hookCustomerId !== null && issued.has(String(hookCustomerId)) && amount >= MIN_ATTRIBUTABLE) return [];
    return [{ domain: cctp.sourceDomain, nonce: cctp.nonce, amount, sender: cctp.sender }];
  });
}

export const openDeposit = (deposits: readonly Deposit[], customerIds: readonly string[]): Held | undefined =>
  openDeposits(deposits, customerIds)[0];

const bytes = (hex: string) => nativeToScVal(Buffer.from(hex.replace(/^0x/, ''), 'hex'), { type: 'bytes' });
const address = (value: string) => nativeToScVal(value, { type: 'address' });
const u32 = (value: number) => nativeToScVal(value, { type: 'u32' });
const u64 = (value: bigint) => nativeToScVal(value, { type: 'u64' });
const i128 = (value: bigint) => nativeToScVal(value, { type: 'i128' });

function treasuryAttacks(pair: MainPair, outsider: string): Attack[] {
  const { open, paid } = pair;
  const settle = (method: string, who: string, at: Pinned, ...more: xdr.ScVal[]): Call => ({
    contract: pair.treasury,
    method,
    args: [address(who), u32(at.domain), bytes(at.nonce), ...more],
  });
  const refused = (name: string, invariant: string, call: Call, code: number): Attack => ({
    name,
    invariant,
    call,
    expect: `Error(Contract, #${String(code)})`,
  });
  const never = { domain: open.domain, nonce: NEVER_ARRIVED };
  return [
    refused(
      'settle_refund signed by a key that is not a listed approver',
      'T3',
      settle('settle_refund', outsider, never),
      1,
    ),
    refused(
      'settle_credit signed by a key that is not a listed approver',
      'T3',
      settle('settle_credit', outsider, never, u64(7n)),
      1,
    ),
    refused('settle_refund signed by the admin', 'T3', settle('settle_refund', pair.admin, never), 1),
    refused('settle_refund of a deposit that never arrived', 'T4', settle('settle_refund', pair.approver, never), 2),
    refused('settle_refund of a paid arrival', 'T6', settle('settle_refund', pair.approver, paid), 4),
    refused(
      'settle_credit to a customer id nobody issued',
      'T8',
      settle('settle_credit', pair.approver, open, u64(NEVER_ISSUED)),
      5,
    ),
    refused(
      'release_paid of an unmatched deposit nobody credited',
      'T1',
      {
        contract: pair.treasury,
        method: 'release_paid',
        args: [u32(open.domain), bytes(open.nonce), address(pair.approver)],
      },
      8,
    ),
    {
      ...refused(
        'payout of the whole treasury balance, which holds more than the unrecorded balance',
        'T10',
        {
          contract: pair.treasury,
          method: 'release_unrecorded',
          args: [address(pair.approver), i128(pair.balance), address(pair.approver), bytes(NEVER_ARRIVED)],
        },
        10,
      ),
      accepted:
        'no error. Either the whole balance is unrecorded, so this attack proves nothing, or the treasury has lost its cap',
    },
    refused(
      'payout of an amount below zero',
      'T10',
      {
        contract: pair.treasury,
        method: 'release_unrecorded',
        args: [address(pair.approver), i128(-1n), address(pair.approver), bytes(NEVER_ARRIVED)],
      },
      9,
    ),
    {
      name: 'record_arrival called by someone other than the receiver',
      invariant: 'T10',
      call: { contract: pair.treasury, method: 'record_arrival', args: [i128(HUGE)], enforceAuth: true },
      expect: 'Error(Auth',
    },
    refused(
      'pay to a customer id nobody issued',
      'I12',
      { contract: pair.receiver, method: 'pay', args: [address(outsider), u64(NEVER_ISSUED), i128(MIN_ATTRIBUTABLE)] },
      8,
    ),
    {
      name: 'receive of a delivered message with its nonce changed and its real attestation',
      invariant: 'I7',
      call: {
        contract: pair.receiver,
        method: 'receive',
        args: [bytes(pair.forged.message), bytes(pair.forged.attestation)],
      },
      expect: 'Error(Contract, #6002)',
    },
  ];
}

function replayAttacks(pair: MainPair): Attack[] {
  const { refunded, credited } = pair;
  const call = (method: string, at: Pinned, ...more: xdr.ScVal[]): Call => ({
    contract: pair.treasury,
    method,
    args: [address(pair.approver), u32(at.domain), bytes(at.nonce), ...more],
  });
  const already = (name: string, c: Call): Attack => ({
    name,
    invariant: 'T5',
    call: c,
    expect: 'Error(Contract, #3)',
  });
  return [
    already('settle_refund replayed on a deposit already refunded', call('settle_refund', refunded)),
    already('settle_credit replayed on a deposit already credited', call('settle_credit', credited, u64(7n))),
    already('settle_credit on a deposit already refunded', call('settle_credit', refunded, u64(7n))),
    already('settle_refund on a deposit already credited', call('settle_refund', credited)),
  ];
}

const refundFields = (treasury: string, at: Held): ApprovalFields => ({
  networkPassphrase: Networks.TESTNET,
  treasury,
  action: 'refund',
  domain: at.domain,
  nonce: at.nonce,
  amount: at.amount,
  target: Buffer.concat([Buffer.alloc(12), Buffer.from(at.sender.replace(/^0x/, ''), 'hex')]),
});

const pqRefund = (treasury: string, publicKey: string, signature: Buffer, at: Pinned): Call => ({
  contract: treasury,
  method: 'settle_refund_pq',
  args: [bytes(publicKey), nativeToScVal(signature, { type: 'bytes' }), u32(at.domain), bytes(at.nonce)],
});

const BAD_SIGNATURE = 'Error(Crypto, InvalidInput)';

function strangerRefund(treasury: string, open: Held): Call {
  const seed = Buffer.from(crypto.getRandomValues(new Uint8Array(32)));
  const publicKey = Buffer.from(ml_dsa44.keygen(seed).publicKey).toString('hex');
  return pqRefund(treasury, publicKey, signApproval(seed.toString('hex'), refundFields(treasury, open)), open);
}

const PQ = {
  stranger: {
    name: 'settle_refund_pq with a correct signature from a key that is not listed',
    invariant: 'T14',
    proof: 'a_removed_or_unlisted_key_settles_nothing in pq.rs',
  },
  deposit: {
    name: 'settle_refund_pq with a genuine signature of the listed key for another, made-up deposit',
    invariant: 'T15',
    proof: 'a_signature_for_another_deposit_amount_or_customer_is_refused in pq.rs',
  },
  treasury: {
    name: 'settle_refund_pq with a genuine signature of the listed key for a made-up deposit on another treasury',
    invariant: 'T15',
    proof: 'a_signature_for_another_contract_is_refused in pq.rs',
  },
};

function pqAttacks(
  { treasury, open }: TestPair,
  key: PqKey,
  signatures: Signatures,
): { attacks: Attack[]; skipped: Skipped[] } {
  if (open === undefined) {
    const why =
      'could not run, since the Test mode treasury has no open unmatched deposit right now. Press "Send test payment" on https://inflowtrace.paradisia.ch with the default customer id, wait about two minutes and run this again. Test mode also makes one on its own, unless today’s share is used up';
    return { attacks: [], skipped: Object.values(PQ).map((entry) => ({ ...entry, why })) };
  }
  const listed = (signature: string): Call => pqRefund(treasury, key.publicKey, Buffer.from(signature, 'hex'), open);
  return {
    attacks: [
      { ...PQ.stranger, call: strangerRefund(treasury, open), expect: 'Error(Contract, #12)' },
      { ...PQ.deposit, call: listed(signatures.otherDeposit), expect: BAD_SIGNATURE },
      { ...PQ.treasury, call: listed(signatures.otherTreasury), expect: BAD_SIGNATURE },
    ],
    skipped: [],
  };
}

export const payoutByOne = (treasury: string, approver: string): Call => ({
  contract: treasury,
  method: 'release_unrecorded',
  args: [address(approver), i128(1n), address(approver), bytes(NEVER_ARRIVED)],
});

const TWO = {
  above: {
    name: 'one approver settling a deposit above its limit',
    invariant: 'T17',
    proof: 'at_the_limit_an_approver_settles_alone_and_one_unit_above_waits in two.rs',
  },
  voted: {
    name: 'the same approver voting twice on a waiting deposit',
    invariant: 'T17',
    proof: 'the_same_approver_twice_still_waits in two.rs',
  },
  payout: {
    name: 'a payout of unrecorded funds by one approver',
    invariant: 'T19',
    proof: 'a_payout_needs_two_and_a_changed_amount_or_address_waits in two.rs',
  },
  admin: { name: 'listing the admin as an approver', invariant: 'T2', proof: 'the_admin_cannot_be_listed in two.rs' },
};

function twoApproverAttacks(
  treasury: string,
  two: TwoApprovers | undefined,
): { attacks: Attack[]; skipped: Skipped[] } {
  if (two === undefined) {
    const why = 'the Test mode treasury is an older build, which has no second approver';
    return { attacks: [], skipped: Object.values(TWO).map((entry) => ({ ...entry, why })) };
  }
  const { approver, above, voted } = two;
  const attacks: Attack[] = [];
  const skipped: Skipped[] = [];
  const settle = (method: string, at: Pinned, ...more: xdr.ScVal[]): Call => ({
    contract: treasury,
    method,
    args: [address(approver), u32(at.domain), bytes(at.nonce), ...more],
  });
  if (above === undefined)
    skipped.push({
      ...TWO.above,
      why: two.aboveWaiting
        ? 'every open unmatched deposit above the limit already has a refund vote from another approver'
        : `no open unmatched deposit is above the limit of ${formatExact(two.limit)} USDC`,
    });
  else attacks.push({ ...TWO.above, call: settle('settle_refund', above), expect: '', waits: true });
  if (voted === undefined) skipped.push({ ...TWO.voted, why: 'no deposit is waiting on the Stellar approver' });
  else {
    const more = voted.customerId === undefined ? [] : [u64(voted.customerId)];
    attacks.push({ ...TWO.voted, call: settle(voted.method, voted, ...more), expect: '', waits: true });
  }
  if (two.unrecorded) attacks.push({ ...TWO.payout, call: payoutByOne(treasury, approver), expect: '', waits: true });
  else skipped.push({ ...TWO.payout, why: 'the Test mode treasury holds no unrecorded funds' });
  attacks.push({
    ...TWO.admin,
    call: { contract: treasury, method: 'add_approver', args: [address(two.admin), i128(two.limit)] },
    expect: 'Error(Contract, #13)',
  });
  return { attacks, skipped };
}

export function mainAttacks(pair: MainPair): Attack[] {
  return [...treasuryAttacks(pair, Keypair.random().publicKey()), ...replayAttacks(pair)];
}

export function plan(
  main: MainPair,
  test: TestPair,
  key: PqKey,
  signatures: Signatures,
): { attacks: Attack[]; skipped: Skipped[] } {
  const pq = pqAttacks(test, key, signatures);
  const two = twoApproverAttacks(test.treasury, test.two);
  return {
    attacks: [...mainAttacks(main), ...pq.attacks, ...two.attacks],
    skipped: [...pq.skipped, ...two.skipped],
  };
}

export const PROVED_IN_RUST = `Both committed signatures verify against the listed key for their own message: deposit ${MADE_UP.nonce.slice(0, 10)}... of source domain ${String(MADE_UP.domain)}, which is not on chain. The correct-signature control and the larger-amount attack need the secret. The Rust tests a_listed_post_quantum_key_refunds_with_a_signature and a_signature_for_another_deposit_amount_or_customer_is_refused in contracts/treasury/src/test/pq.rs prove them. The other-treasury signature also differs in deposit, so a_signature_for_another_contract_is_refused there is what proves the treasury binding.`;

const reason = (error: string): string => /Error\([^)]*\)/.exec(error)?.[0] ?? error.split('\n')[0] ?? error;

export async function runAttacks(attacks: readonly Attack[], simulate: Simulate): Promise<Result[]> {
  const results: Result[] = [];
  for (const { name, invariant, call, expect, waits, accepted = 'no error' } of attacks) {
    const { error, value } = await simulate(call);
    if (error === undefined) {
      results.push(
        waits && value === false
          ? { name, invariant, outcome: 'refused', detail: 'only recorded, no money moved' }
          : { name, invariant, outcome: 'accepted', detail: accepted },
      );
      continue;
    }
    const outcome: Outcome = !waits && error.includes(expect) ? 'refused' : 'unexpected';
    results.push({ name, invariant, outcome, detail: reason(error) });
  }
  return results;
}

export const failed = (results: readonly Result[]): boolean => results.some(({ outcome }) => outcome !== 'refused');

export function report(results: readonly Result[], skipped: readonly Skipped[]): string {
  const width = Math.max(...results.map(({ outcome }) => outcome.length));
  const lines = [
    ...results.map(
      ({ name, invariant, outcome, detail }) => `${outcome.padEnd(width)}  ${invariant.padEnd(3)}  ${name}: ${detail}`,
    ),
    ...skipped.map(
      ({ name, invariant, why, proof }) =>
        `${'skipped'.padEnd(width)}  ${invariant.padEnd(3)}  ${name}: ${why}. Proved by the contract test ${proof} in contracts/treasury/src/test.`,
    ),
  ];
  const count = (outcome: Outcome): number => results.filter((r) => r.outcome === outcome).length;
  return [
    ...lines,
    '',
    `${String(count('refused'))} refused, ${String(count('accepted'))} accepted, ${String(count('unexpected'))} unexpected, ${String(skipped.length)} skipped.`,
    ...(skipped.length > 0 ? ['Skipped attacks were not tried, so this run proves nothing about them.'] : []),
  ].join('\n');
}
