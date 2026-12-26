import { parseDestination } from './address.ts';
import { formatUsdc } from './format.ts';
import { REASONS } from './types.ts';
import type { Customer, Deposit, Exception, Memo, Reason, Treasury } from './types.ts';

const HOOK_BYTES = 8;

export type Classification =
  { status: 'attributed'; customerId: bigint; via: 'hook' | 'muxed' | 'memo' } | ({ status: 'exception' } & Exception);

function attribute(
  customerId: bigint | undefined,
  via: 'hook' | 'muxed' | 'memo',
  otherwise: Reason,
): Classification | Reason {
  return customerId === undefined ? otherwise : { status: 'attributed', customerId, via };
}

export const memoIsId = (memo: string, id: bigint): boolean => /^[0-9]+$/.test(memo) && BigInt(memo) === id;

function fromMemo(memo: Memo, customers: readonly Customer[]): Classification | Reason {
  if (memo.type === 'id') {
    return attribute(customers.find((c) => String(c.id) === memo.value)?.id, 'memo', 'UNKNOWN_MEMO');
  }
  if (memo.type !== 'text') return 'MEMO_WRONG_TYPE';
  const invoiced = customers.find((c) => c.openInvoices.some((i) => i.reference === memo.value));
  if (invoiced) return attribute(invoiced.id, 'memo', 'UNKNOWN_MEMO');
  return customers.some((c) => memoIsId(memo.value, c.id)) ? 'MEMO_WRONG_TYPE' : 'UNKNOWN_MEMO';
}

function route(deposit: Deposit, customers: readonly Customer[]): Classification | Reason {
  const known = (id: bigint | null) => customers.find((c) => c.id === id)?.id;
  if (deposit.hookCustomerId !== null)
    return attribute(known(deposit.hookCustomerId), 'hook', 'HOOK_RECIPIENT_INVALID');
  const destination = parseDestination(deposit.destination);
  if (destination && 'id' in destination) return attribute(known(destination.id), 'muxed', 'UNKNOWN_MUXED_ID');
  if (deposit.memo) return fromMemo(deposit.memo, customers);
  const hookLength = hookBytes(deposit);
  if (hookLength > 0 && hookLength !== HOOK_BYTES) return 'HOOK_MALFORMED';
  return destination?.kind === 'C' ? 'PLAIN_TREASURY_ADDRESS' : 'NO_MEMO';
}

const NAMED_ID_TEXT: Partial<Record<Reason, (id: bigint) => string>> = {
  HOOK_RECIPIENT_INVALID: (id) => `The payment named customer ID ${String(id)}, which does not exist.`,
  UNKNOWN_MUXED_ID: (id) => `The deposit went to a muxed address carrying unknown customer ID ${String(id)}.`,
  UNKNOWN_MEMO: (id) => `The memo named unknown customer ID ${String(id)}.`,
};

export function namedId(deposit: Deposit): bigint | null {
  if (deposit.hookCustomerId !== null) return deposit.hookCustomerId;
  const destination = parseDestination(deposit.destination);
  if (destination && 'id' in destination) return destination.id;
  return deposit.memo?.type === 'id' && /^\d+$/u.test(deposit.memo.value) ? BigInt(deposit.memo.value) : null;
}

const hookBytes = (deposit: Deposit): number => deposit.hookLength ?? deposit.chain?.cctp?.hookLength ?? 0;

function dustExplanation(routed: Classification | Reason, deposit: Deposit, treasury: Treasury): string {
  if (typeof routed !== 'object' || routed.status !== 'attributed') return withNamedId('AMOUNT_DUST', deposit, routed);
  return `The deposit reached customer ${String(routed.customerId)}, but ${formatUsdc(deposit.amount)} USDC is below the ${formatUsdc(treasury.minAmount)} USDC minimum we attribute, so it is held for review.`;
}

function withNamedId(reason: Reason, deposit: Deposit, routed: Classification | Reason): string {
  const id = namedId(deposit);
  if (id === null) return REASONS[reason];
  const text = NAMED_ID_TEXT[reason]?.(id);
  if (text) return text;
  return typeof routed === 'string'
    ? `${REASONS[reason]} It named unknown customer ID ${String(id)}.`
    : REASONS[reason];
}

export function classify(deposit: Deposit, customers: readonly Customer[], treasury: Treasury): Classification {
  const routed = route(deposit, customers);
  const verdict = !treasury.assets.includes(deposit.asset)
    ? 'WRONG_ASSET'
    : deposit.amount < treasury.minAmount && routed !== 'PLAIN_TREASURY_ADDRESS'
      ? 'AMOUNT_DUST'
      : routed;
  if (typeof verdict === 'object') return verdict;
  const explanation =
    verdict === 'AMOUNT_DUST'
      ? dustExplanation(routed, deposit, treasury)
      : verdict === 'HOOK_MALFORMED'
        ? `${REASONS[verdict]} It was ${String(hookBytes(deposit))} bytes, not ${String(HOOK_BYTES)}.`
        : withNamedId(verdict, deposit, routed);
  return {
    status: 'exception',
    deposit,
    reason: verdict,
    explanation,
    ...(deposit.amount < treasury.minAmount && { belowMinimum: true }),
  };
}
