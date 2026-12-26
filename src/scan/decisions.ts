import { Address, xdr } from '@stellar/stellar-sdk';
import type { ApproverKey, Deposit, RecordedChoice, RecordedDecision } from '../recovery/types.ts';
import { readPersistent } from './entries.ts';
import type { RpcFetch } from './rpc.ts';

type Enum = [string, ...unknown[]];

const hex = (bytes: unknown): string => Buffer.from(bytes as Uint8Array).toString('hex');

function approverOf([variant, value]: Enum): ApproverKey {
  return variant === 'Pq' ? { kind: 'pq', id: hex(value) } : { kind: 'stellar', id: value as string };
}

function choiceOf([variant, first, second]: Enum): RecordedChoice {
  if (variant === 'Refund') return { kind: 'refund', burner: `0x${hex(first)}` };
  if (variant === 'Credit') return { kind: 'credit', customerId: String(first) };
  return { kind: 'payout', amount: first as bigint, to: second as string };
}

const sameChoice = (a: RecordedChoice, b: RecordedChoice): boolean => {
  const other: Record<string, unknown> = { ...b };
  return Object.entries(a).every(([field, value]) => other[field] === value);
};

export const depositKey = ({ txHash, chain }: Pick<Deposit, 'txHash' | 'chain'>): string =>
  chain?.cctp ? `${String(chain.cctp.sourceDomain)}:${chain.cctp.nonce}` : txHash;

export type Tally = Map<string, Map<string, RecordedDecision>>;

// Takes the treasury's events oldest first. Adding or removing an approver ends what they decided before it.
export function tallyEvent(tally: Tally, name: unknown, data: unknown, ledger: number, at: number): void {
  if (name === 'approver_added' || name === 'approver_removed') {
    const { id } = approverOf((data as { approver: Enum }).approver);
    for (const decisions of tally.values()) decisions.delete(id);
    return;
  }
  if (name !== 'proposed' && name !== 'payout_proposed') return;
  const event = data as {
    source_domain: number;
    nonce: Uint8Array;
    deposit: Uint8Array;
    amount: bigint;
    to: string;
    choice: Enum;
    approver: Enum | string;
  };
  const key = name === 'proposed' ? `${String(event.source_domain)}:0x${hex(event.nonce)}` : hex(event.deposit);
  const approver: ApproverKey =
    typeof event.approver === 'string' ? { kind: 'stellar', id: event.approver } : approverOf(event.approver);
  const choice: RecordedChoice =
    name === 'proposed' ? choiceOf(event.choice) : { kind: 'payout', amount: event.amount, to: event.to };
  const decisions = tally.get(key) ?? new Map<string, RecordedDecision>();
  const was = decisions.get(approver.id);
  const began = was && sameChoice(was.choice, choice) ? (was.began ?? was.ledger) : undefined;
  decisions.delete(approver.id);
  decisions.set(approver.id, {
    approver,
    choice,
    ledger,
    ...(Number.isFinite(at) && { at }),
    ...(began !== undefined && { began }),
  });
  tally.set(key, decisions);
}

const symbol = (name: string): xdr.ScVal => xdr.ScVal.scvSymbol(name);
const bytes = (value: string): xdr.ScVal => xdr.ScVal.scvBytes(Buffer.from(value.replace(/^0x/, ''), 'hex'));

function keysOf({ txHash, chain }: Deposit): [decisions: xdr.ScVal, settled: xdr.ScVal] {
  if (!chain?.cctp)
    return [
      xdr.ScVal.scvVec([symbol('PayoutDecisions'), bytes(txHash)]),
      xdr.ScVal.scvVec([symbol('PaidOut'), bytes(txHash)]),
    ];
  const { sourceDomain, nonce } = chain.cctp;
  const id = [xdr.ScVal.scvU32(sourceDomain), bytes(nonce)];
  return [xdr.ScVal.scvVec([symbol('Decisions'), ...id]), xdr.ScVal.scvVec([symbol('Settled'), ...id])];
}

const listingKey = ({ kind, id }: ApproverKey): xdr.ScVal =>
  xdr.ScVal.scvVec(kind === 'pq' ? [symbol('PqApprover'), bytes(id)] : [symbol('Approver'), new Address(id).toScVal()]);

const sameDecision = (a: RecordedDecision, b: RecordedDecision): boolean =>
  a.approver.id === b.approver.id && a.ledger === b.ledger;

function unmarked<T extends Deposit>(deposit: T): T {
  const copy: { decisions?: unknown; approvalsUnread?: unknown } = { ...deposit };
  delete copy.approvalsUnread;
  if (deposit.chain?.settled) delete copy.decisions;
  return copy as T;
}

export async function withDecisions<T extends Deposit>(
  fetchFn: RpcFetch,
  rpcUrl: string,
  treasury: string,
  deposits: readonly T[],
): Promise<T[]> {
  const given = deposits.map(unmarked);
  const open = given.filter((d) => d.chain && !d.chain.settled && /^[0-9a-f]{64}$/.test(d.txHash));
  try {
    return await counted(fetchFn, rpcUrl, treasury, given, open);
  } catch {
    return given.map((d) => (open.includes(d) ? { ...d, approvalsUnread: true as const } : d));
  }
}

async function counted<T extends Deposit>(
  fetchFn: RpcFetch,
  rpcUrl: string,
  treasury: string,
  deposits: readonly T[],
  open: readonly T[],
): Promise<T[]> {
  const read = await readPersistent(fetchFn, rpcUrl, treasury, open.flatMap(keysOf));
  const held = new Map(
    open.flatMap((deposit, i) => {
      // A settled deposit keeps its list, so one that is settled waits for nobody.
      const decisions = (read[i * 2 + 1] === undefined ? read[i * 2] : []) as
        { approver: Enum; choice: Enum; ledger: number }[] | undefined;
      if (!decisions) return [];
      return [
        [
          deposit,
          decisions.map((d) => ({ approver: approverOf(d.approver), choice: choiceOf(d.choice), ledger: d.ledger })),
        ] as const,
      ];
    }),
  );
  const approvers = [...new Map([...held.values()].flat().map((d) => [d.approver.id, d.approver])).values()];
  const listings = await readPersistent(fetchFn, rpcUrl, treasury, approvers.map(listingKey));
  const since = new Map(
    approvers.map((a, i) => [a.id, (listings[i] as { since: number } | undefined)?.since ?? Infinity]),
  );
  return deposits.map((deposit) => {
    const list = held.get(deposit);
    if (!list) return deposit;
    const { decisions: known = [], ...rest } = deposit;
    const listed: RecordedDecision[] = list
      .filter((d) => (since.get(d.approver.id) ?? Infinity) < d.ledger)
      .map((d) => ({ ...d, ...known.find((k) => sameDecision(k, d)) }));
    return (listed.length ? { ...rest, decisions: listed } : rest) as T;
  });
}
