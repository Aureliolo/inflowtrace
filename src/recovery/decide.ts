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

export function decide(exception: Exception, choice: Choice, context: DecideContext): Decision {
  const { deposit } = exception;
  if (choice.kind === 'credit' && !context.customers.some((c) => c.id === choice.customerId)) {
    throw new DecisionRefused(`Customer ${String(choice.customerId)} does not exist, so it cannot be credited.`);
  }
  if (choice.kind === 'refund' && !isValidSender(deposit.sourceChain, deposit.sender)) {
    throw new DecisionRefused(`Sender "${deposit.sender}" is not a valid address on its source chain, so it cannot be refunded.`);
  }
  const payload = {
    kind: choice.kind,
    txHash: deposit.txHash,
    customerId: choice.kind === 'credit' ? choice.customerId : null,
    refundTo: choice.kind === 'refund' ? deposit.sender : null,
    sourceChain: deposit.sourceChain,
    asset: deposit.asset,
    amount: deposit.amount,
    reason: exception.reason,
    candidates: context.candidates.map((c) => c.customerId),
    decidedBy: context.decidedBy,
    decidedAt: context.decidedAt.toISOString(),
  };
  return { ...payload, signature: Buffer.from(context.signer.sign(Buffer.from(canonical(payload)))).toString('base64') };
}

export function verify(decision: Decision, publicKey: string): boolean {
  const { signature, ...payload } = decision;
  try {
    return Keypair.fromPublicKey(publicKey).verify(Buffer.from(canonical(payload)), Buffer.from(signature, 'base64'));
  } catch {
    return false;
  }
}
