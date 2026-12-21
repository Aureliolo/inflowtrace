import { ml_dsa44 } from '@noble/post-quantum/ml-dsa.js';
import { Keypair, Networks, nativeToScVal, type xdr } from '@stellar/stellar-sdk';
import { STELLAR_DOMAIN } from '../burn/chains.ts';
import type { Deployments } from '../deploy/record.ts';
import { MIN_ATTRIBUTABLE } from '../minimum.ts';
import { signApproval, type ApprovalFields } from '../refund/pq.ts';
import type { Deposit } from '../recovery/types.ts';

export interface Call {
  contract: string;
  method: string;
  args: xdr.ScVal[];
  enforceAuth?: boolean;
}

export type Simulate = (call: Call) => Promise<{ error: string | undefined }>;

export interface Attack {
  name: string;
  invariant: string;
  call: Call;
  expect: string | null;
}

export interface Skipped {
  name: string;
  invariant: string;
  why: string;
  blocking: boolean;
}

export interface Held {
  domain: number;
  nonce: string;
  amount: bigint;
  sender: string;
}

export interface Pair {
  treasury: string;
  receiver: string;
  approver: string;
  strays: Held[];
  paid: Held[];
  refunded: Held[];
  credited: Held[];
}

export interface PqKey {
  publicKey: string;
  secret?: string;
}

type Outcome = 'refused' | 'accepted' | 'unexpected' | 'control ok' | 'control failed';

export interface Result {
  name: string;
  invariant: string;
  outcome: Outcome;
  detail: string;
}

const NEVER_ARRIVED = '0x' + 'ff'.repeat(32);
const NEVER_ISSUED = 999_999_999n;
const HUGE = 10n ** 18n;

export function pairOf(deposits: readonly Deposit[], contracts: Pick<Deployments, 'treasury' | 'receiver' | 'customerIds'>, approver: string): Pair {
  const issued = new Set(contracts.customerIds ?? []);
  const pair: Pair = { treasury: contracts.treasury.id, receiver: contracts.receiver.id, approver, strays: [], paid: [], refunded: [], credited: [] };
  for (const { amount, hookCustomerId, chain } of deposits) {
    const cctp = chain?.cctp;
    if (cctp === undefined) continue;
    const held = { domain: cctp.sourceDomain, nonce: cctp.nonce, amount, sender: cctp.sender };
    const kind = chain?.settled?.kind;
    if (kind === 'refund') pair.refunded.push(held);
    else if (kind === 'credit') pair.credited.push(held);
    else if (kind !== undefined) continue;
    else if (hookCustomerId !== null && issued.has(String(hookCustomerId)) && amount >= MIN_ATTRIBUTABLE) pair.paid.push(held);
    else if (cctp.sourceDomain !== STELLAR_DOMAIN) pair.strays.push(held);
  }
  return pair;
}

const bytes = (hex: string) => nativeToScVal(Buffer.from(hex.replace(/^0x/, ''), 'hex'), { type: 'bytes' });
const address = (value: string) => nativeToScVal(value, { type: 'address' });
const u32 = (value: number) => nativeToScVal(value, { type: 'u32' });
const u64 = (value: bigint) => nativeToScVal(value, { type: 'u64' });
const i128 = (value: bigint) => nativeToScVal(value, { type: 'i128' });

const only = (what: string, list: Held[], where: string): Held => {
  const [first] = list;
  if (first === undefined) throw new Error(`The ${where} has no ${what} on chain, so the attacks that need one cannot run.`);
  return first;
};

function treasuryAttacks(pair: Pair, outsider: string): Attack[] {
  const stray = only('open unmatched deposit', pair.strays, 'treasury');
  const paid = only('paid arrival', pair.paid, 'treasury');
  const settle = (method: string, who: string, at: { domain: number; nonce: string }, ...more: xdr.ScVal[]): Call => ({ contract: pair.treasury, method, args: [address(who), u32(at.domain), bytes(at.nonce), ...more] });
  const refused = (name: string, invariant: string, call: Call, code: number): Attack => ({ name, invariant, call, expect: `Error(Contract, #${String(code)})` });
  const never = { domain: stray.domain, nonce: NEVER_ARRIVED };
  return [
    refused('settle_refund signed by a key that is not a listed approver', 'T3', settle('settle_refund', outsider, stray), 1),
    refused('settle_credit signed by a key that is not a listed approver', 'T3', settle('settle_credit', outsider, stray, u64(7n)), 1),
    refused('settle_refund of a deposit that never arrived', 'T4', settle('settle_refund', pair.approver, never), 2),
    refused('settle_refund of a paid arrival', 'T6', settle('settle_refund', pair.approver, paid), 4),
    refused('settle_credit to a customer id nobody issued', 'T8', settle('settle_credit', pair.approver, stray, u64(NEVER_ISSUED)), 5),
    refused('release_paid of an unmatched deposit nobody credited', 'T1', { contract: pair.treasury, method: 'release_paid', args: [u32(stray.domain), bytes(stray.nonce), address(pair.approver)] }, 8),
    refused('payout above the unrecorded balance, so an unrecorded payout cannot exceed what the treasury holds', 'T10', { contract: pair.treasury, method: 'release_unrecorded', args: [address(pair.approver), i128(HUGE), address(pair.approver), bytes(NEVER_ARRIVED)] }, 10),
    refused('payout of an amount below zero', 'T10', { contract: pair.treasury, method: 'release_unrecorded', args: [address(pair.approver), i128(-1n), address(pair.approver), bytes(NEVER_ARRIVED)] }, 9),
    { name: 'record_arrival called by someone other than the receiver', invariant: 'T10', call: { contract: pair.treasury, method: 'record_arrival', args: [i128(HUGE)], enforceAuth: true }, expect: 'Error(Auth' },
    refused('pay to a customer id nobody issued', 'I12', { contract: pair.receiver, method: 'pay', args: [address(outsider), u64(NEVER_ISSUED), i128(MIN_ATTRIBUTABLE)] }, 8),
    { name: 'receive with a message and attestation the CCTP transmitter never signed', invariant: 'I7', call: { contract: pair.receiver, method: 'receive', args: [bytes('00'.repeat(148)), bytes('00'.repeat(65))] }, expect: 'Error(Contract, #6000)' },
  ];
}

function replayAttacks(pair: Pair): Attack[] {
  const refunded = only('refunded deposit', pair.refunded, 'Test mode treasury');
  const credited = only('credited deposit', pair.credited, 'Test mode treasury');
  const call = (method: string, at: Held, ...more: xdr.ScVal[]): Call => ({ contract: pair.treasury, method, args: [address(pair.approver), u32(at.domain), bytes(at.nonce), ...more] });
  const already = (name: string, c: Call): Attack => ({ name, invariant: 'T5', call: c, expect: 'Error(Contract, #3)' });
  return [
    already('settle_refund replayed on a deposit already refunded', call('settle_refund', refunded)),
    already('settle_credit replayed on a deposit already credited', call('settle_credit', credited, u64(7n))),
    already('settle_credit on a deposit already refunded', call('settle_credit', refunded, u64(7n))),
    already('settle_refund on a deposit already credited', call('settle_refund', credited)),
  ];
}

const refundFields = (pair: Pair, at: Held): ApprovalFields => ({ networkPassphrase: Networks.TESTNET, treasury: pair.treasury, action: 'refund', domain: at.domain, nonce: at.nonce, amount: at.amount, target: Buffer.concat([Buffer.alloc(12), Buffer.from(at.sender.replace(/^0x/, ''), 'hex')]) });

const pqRefund = (pair: Pair, key: Required<PqKey>, at: Held, fields: ApprovalFields): Call => ({
  contract: pair.treasury,
  method: 'settle_refund_pq',
  args: [bytes(key.publicKey), nativeToScVal(signApproval(key.secret, fields), { type: 'bytes' }), u32(at.domain), bytes(at.nonce)],
});

const BAD_SIGNATURE = 'Error(Context, InvalidAction)';

function strangerKey(): Required<PqKey> {
  const seed = Buffer.from(crypto.getRandomValues(new Uint8Array(32)));
  return { secret: seed.toString('hex'), publicKey: Buffer.from(ml_dsa44.keygen(seed).publicKey).toString('hex') };
}

const PQ = {
  control: { name: 'settle_refund_pq with a correct signature, as a control', invariant: 'T14' },
  stranger: { name: 'settle_refund_pq with a correct signature from a key that is not listed', invariant: 'T14' },
  deposit: { name: 'settle_refund_pq with a signature for another deposit', invariant: 'T15' },
  amount: { name: 'settle_refund_pq with a signature for a larger amount than the arrival', invariant: 'T15' },
  treasury: { name: 'settle_refund_pq with a signature for another treasury', invariant: 'T15' },
};

function pqAttacks(elsewhere: string, sandbox: Pair, key: PqKey, listed: boolean): { attacks: Attack[]; skipped: Skipped[] } {
  const [open] = sandbox.strays;
  const cannot = !listed ? 'the Test mode post-quantum key is not the one the Test mode treasury lists' : key.secret === undefined ? 'the Test mode post-quantum secret is not on this machine' : undefined;
  const why = cannot ?? (open === undefined ? 'the Test mode treasury has no open unmatched deposit right now' : undefined);
  if (why !== undefined || open === undefined || key.secret === undefined) return { attacks: [], skipped: Object.values(PQ).map((entry) => ({ ...entry, why: why ?? '', blocking: cannot === undefined })) };
  const fields = refundFields(sandbox, open);
  const otherNonce = open.nonce.slice(0, -2) + (open.nonce.endsWith('00') ? '01' : '00');
  const signer = { publicKey: key.publicKey, secret: key.secret };
  const sign = (who: Required<PqKey>, changed: Partial<ApprovalFields>): Call => pqRefund(sandbox, who, open, { ...fields, ...changed });
  return {
    attacks: [
      { ...PQ.control, call: sign(signer, {}), expect: null },
      { ...PQ.stranger, call: sign(strangerKey(), {}), expect: 'Error(Contract, #12)' },
      { ...PQ.deposit, call: sign(signer, { nonce: otherNonce }), expect: BAD_SIGNATURE },
      { ...PQ.amount, call: sign(signer, { amount: open.amount + 1n }), expect: BAD_SIGNATURE },
      { ...PQ.treasury, call: sign(signer, { treasury: elsewhere }), expect: BAD_SIGNATURE },
    ],
    skipped: [],
  };
}

export function plan(main: Pair, sandbox: Pair, key: PqKey, listed: boolean): { attacks: Attack[]; skipped: Skipped[] } {
  const outsider = Keypair.random().publicKey();
  const pq = pqAttacks(main.treasury, sandbox, key, listed);
  return { attacks: [...treasuryAttacks(main, outsider), ...replayAttacks(sandbox), ...pq.attacks], skipped: pq.skipped };
}

const reason = (error: string): string => /Error\([^)]*\)/.exec(error)?.[0] ?? error.split('\n')[0] ?? error;

export async function runAttacks(attacks: readonly Attack[], simulate: Simulate): Promise<Result[]> {
  const results: Result[] = [];
  for (const { name, invariant, call, expect } of attacks) {
    const { error } = await simulate(call);
    const control = expect === null;
    const outcome: Outcome = error === undefined ? (control ? 'control ok' : 'accepted') : control ? 'control failed' : error.includes(expect) ? 'refused' : 'unexpected';
    results.push({ name, invariant, outcome, detail: error === undefined ? 'no error' : reason(error) });
  }
  return results;
}

export const failed = (results: readonly Result[], skipped: readonly Skipped[] = []): boolean => results.some(({ outcome }) => outcome !== 'refused' && outcome !== 'control ok') || skipped.some(({ blocking }) => blocking);

export function report(results: readonly Result[], skipped: readonly Skipped[]): string {
  const width = Math.max(...results.map(({ outcome }) => outcome.length));
  const lines = [
    ...results.map(({ name, invariant, outcome, detail }) => `${outcome.padEnd(width)}  ${invariant.padEnd(3)}  ${name}: ${detail}`),
    ...skipped.map(({ name, invariant, why }) => `${'skipped'.padEnd(width)}  ${invariant.padEnd(3)}  ${name}: ${why}`),
  ];
  const count = (outcome: Outcome): number => results.filter((r) => r.outcome === outcome).length;
  return [...lines, '', `${String(count('refused'))} refused, ${String(count('accepted'))} accepted, ${String(results.length - count('refused') - count('accepted') - count('control ok'))} unexpected, ${String(skipped.length)} skipped.`].join('\n');
}
