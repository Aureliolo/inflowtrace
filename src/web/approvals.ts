import type { Deployments } from '../deploy/record.ts';
import type { ApproverKey, Deposit, RecordedChoice, RecordedDecision } from '../recovery/types.ts';
import type { StrayAction } from './actions.ts';
import { settlingTreasury } from './payments.ts';
import { keyOf } from './stray-rows.ts';

interface Held {
  readonly by: string;
  readonly choice: StrayAction;
}

export interface Approvals extends Held {
  readonly at?: number;
  readonly second: 'you' | 'other' | 'postQuantum' | 'stellar' | 'open';
  readonly against?: Held;
  readonly only?: true;
  readonly tx?: string;
}

export const withVoteTx = <V extends { readonly approvals?: Approvals }>(view: V, tx: string | undefined): V =>
  view.approvals && !view.approvals.against && tx !== undefined
    ? { ...view, approvals: { ...view.approvals, tx } }
    : view;

const actionFor = (choice: RecordedChoice): StrayAction | undefined => {
  if (choice.kind === 'refund') return { kind: 'refund' };
  return choice.kind === 'credit' ? { kind: 'credit', customerId: BigInt(choice.customerId) } : undefined;
};

export function approvalsOf(
  decisions: readonly RecordedDecision[] = [],
  signer: string | undefined,
  name: (approver: ApproverKey) => string,
  next: 'you' | 'postQuantum' | 'stellar' = 'you',
): Approvals | undefined {
  const held = decisions.flatMap((d) => {
    const choice = actionFor(d.choice);
    return choice ? [{ ...d, choice }] : [];
  });
  const mine = held.find((d) => d.approver.id === signer);
  const others = held.filter((d) => d !== mine && (!mine || keyOf(d.choice) !== keyOf(mine.choice)));
  const newest = others.at(-1);
  const shown = newest ?? mine;
  if (!shown) return undefined;
  const said = (d: (typeof held)[number]): Held => ({ by: name(d.approver), choice: d.choice });
  const first = { ...said(shown), ...(shown.at !== undefined && { at: shown.at }) };
  if (mine) return newest ? { ...first, second: next, against: said(mine), only: true } : { ...first, second: 'other' };
  const older = others.findLast((d) => keyOf(d.choice) !== keyOf(shown.choice));
  return { ...first, second: signer === undefined ? 'open' : next, ...(older && { against: said(older) }) };
}

export function limitOf(
  record: Pick<Deployments, 'approverLimit' | 'pqApproverLimit'> | undefined,
  postQuantum = false,
): string | undefined {
  return postQuantum
    ? (record?.pqApproverLimit ?? record?.approverLimit)
    : (record?.approverLimit ?? record?.pqApproverLimit);
}

export function ruleOf(
  deposit: Deposit,
  deployments: Deployments,
  postQuantum = false,
): { needsSecond?: boolean; unread?: true } {
  const treasury = settlingTreasury(deposit, deployments);
  const record = [deployments, ...(deployments.history ?? [])].find((r) => r.treasury.id === treasury);
  const limit = limitOf(record, postQuantum);
  if (limit === undefined) return {};
  return {
    needsSecond: deposit.amount > BigInt(limit),
    ...(deposit.approvalsUnread === true && !deposit.chain?.settled && { unread: true as const }),
  };
}

export function withApproval<T extends { readonly deposit: Deposit }>(
  item: T,
  approver: ApproverKey,
  action: StrayAction,
  at: number,
): T {
  const choice: RecordedChoice =
    action.kind === 'refund'
      ? { kind: 'refund', burner: '' }
      : { kind: 'credit', customerId: String(action.customerId) };
  const others = (item.deposit.decisions ?? []).filter((d) => d.approver.id !== approver.id);
  return { ...item, deposit: { ...item.deposit, decisions: [...others, { approver, choice, ledger: 0, at }] } };
}

export function holdsVote(deposit: Deposit, action: StrayAction, signer: string): boolean {
  return (deposit.decisions ?? []).some((d) => {
    const choice = actionFor(d.choice);
    return d.approver.id === signer && choice !== undefined && keyOf(choice) === keyOf(action);
  });
}

export function approvedBefore(deposit: Deposit, action: StrayAction, signer: string): ApproverKey | undefined {
  return (deposit.decisions ?? []).findLast((d) => {
    const choice = actionFor(d.choice);
    return d.approver.id !== signer && choice !== undefined && keyOf(choice) === keyOf(action);
  })?.approver;
}
