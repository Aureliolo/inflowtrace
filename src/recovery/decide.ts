import { Keypair } from '@stellar/stellar-sdk/base';
import { isValidSender } from './address.ts';
import type { Candidate } from './rank.ts';
import type { Customer, Exception, Reason, SourceChain } from './types.ts';

/** Hold keeps the deposit where it is. Review leaves the choice to a person. */
export type Choice = { kind: 'credit'; customerId: bigint } | { kind: 'refund' } | { kind: 'hold' } | { kind: 'review' };

/** Its fields are exactly the exported CSV columns, so a row can be checked against its signature. */
export interface Decision {
  readonly kind: Choice['kind'];
  readonly txHash: string;
  readonly customerId: bigint | null;
  readonly refundTo: string | null;
  readonly sourceChain: SourceChain;
  readonly asset: string;
  readonly amount: bigint;
  readonly reason: Reason;
  readonly candidates: readonly bigint[];
  readonly decidedBy: string;
  readonly decidedAt: string;
  readonly signature: string;
}

export interface DecideContext {
  readonly customers: readonly Customer[];
  readonly candidates: readonly Candidate[];
  readonly decidedBy: string;
  readonly decidedAt: Date;
  readonly signer: Keypair;
}

export class DecisionRefused extends Error {}

/** What a decision says about one stray, before anyone has put their name and signature to it. */
export type Payload = Omit<Decision, 'decidedBy' | 'decidedAt' | 'signature'>;

export interface Stray {
  readonly txHash: string;
  readonly sender: string;
  readonly sourceChain: SourceChain;
  readonly asset: string;
  readonly amount: bigint;
  readonly reason: Reason;
  readonly candidates: readonly bigint[];
}

/** Sorted keys and bigints as strings, so the same decision always signs the same bytes. */
function canonical(value: unknown): string {
  if (typeof value === 'bigint') return JSON.stringify(value.toString());
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (typeof value === 'object' && value !== null) {
    const fields = Object.entries(value).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return `{${fields.map(([k, v]) => `${JSON.stringify(k)}:${canonical(v)}`).join(',')}}`;
  }
  return JSON.stringify(value);
}

export function propose(stray: Stray, choice: Choice, customerIds: readonly bigint[]): Payload {
  if (choice.kind === 'credit' && !customerIds.includes(choice.customerId)) {
    throw new DecisionRefused(`Customer ${String(choice.customerId)} does not exist, so it cannot be credited.`);
  }
  if (choice.kind === 'refund' && !isValidSender(stray.sourceChain, stray.sender)) {
    throw new DecisionRefused(`Sender "${stray.sender}" is not a valid address on its source chain, so it cannot be refunded.`);
  }
  return {
    kind: choice.kind,
    txHash: stray.txHash,
    customerId: choice.kind === 'credit' ? choice.customerId : null,
    refundTo: choice.kind === 'refund' ? stray.sender : null,
    sourceChain: stray.sourceChain,
    asset: stray.asset,
    amount: stray.amount,
    reason: stray.reason,
    candidates: stray.candidates,
  };
}

export function sign(proposal: Payload, by: Pick<DecideContext, 'decidedBy' | 'decidedAt' | 'signer'>): Decision {
  const payload = { ...proposal, decidedBy: by.decidedBy, decidedAt: by.decidedAt.toISOString() };
  return { ...payload, signature: Buffer.from(by.signer.sign(Buffer.from(canonical(payload)))).toString('base64') };
}

export function decide(exception: Exception, choice: Choice, context: DecideContext): Decision {
  const { deposit, reason } = exception;
  const stray: Stray = { ...deposit, reason, candidates: context.candidates.map((c) => c.customerId) };
  return sign(propose(stray, choice, context.customers.map((c) => c.id)), context);
}

export function verify(decision: Decision, publicKey: string): boolean {
  const { signature, ...payload } = decision;
  try {
    return Keypair.fromPublicKey(publicKey).verify(Buffer.from(canonical(payload)), Buffer.from(signature, 'base64'));
  } catch {
    return false;
  }
}
