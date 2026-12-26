import { CHAINS, chainOfDomain } from '../burn/chains.ts';
import type { DeskItem, Approver } from '../desk/items.ts';
import type { StrayItem } from '../desk/html.ts';
import type { Deployments } from '../deploy/record.ts';
import { namedId } from '../recovery/classify.ts';
import type { Customer, Treasury } from '../recovery/types.ts';
import type { Settler } from '../refund/stellar.ts';
import type { RemoteSigner } from '../relayer/stellar.ts';
import { perform, type Outcome, type StrayAction } from './actions.ts';
import { approvalsOf, type ruleOf } from './approvals.ts';
import type { ClaimRead } from './claim-reader.ts';
import { decisionView, type DecisionView, type Progress } from './decision-card.ts';
import type { Wallet } from './freighter.ts';
import type { RefundLeg } from './sandbox-model.ts';
import { refundState } from './badges.ts';
import { shortId } from './shared.ts';
import { PQ_LABEL, approvalOf, approverName, customerName, depositHash, pastDeposits } from './stray-rows.ts';

export function issuedBy(deployments: Deployments, treasury: string): readonly string[] {
  const record = [deployments, ...(deployments.history ?? [])].find((r) => r.treasury.id === treasury);
  return record?.customerIds ?? deployments.customerIds ?? [];
}

export const approverLabel = (name: string, address: string): string => `${name} ${shortId(address)}`;

export interface Flight {
  readonly choice: StrayAction;
  readonly by: string;
  readonly at: number;
  readonly tx: string;
  readonly first?: true;
  doneAt?: number;
}

const arrivalOf = ({ deposit }: StrayItem, leg: RefundLeg | undefined): Pick<Progress, 'arrival'> => {
  const chain = chainOfDomain(deposit.sourceChain);
  const hash = leg?.answer?.kind === 'received' ? leg.answer.tx : undefined;
  return chain && hash !== undefined ? { arrival: { hash, url: CHAINS[chain].explorer + hash } } : {};
};

export function progressOf(
  item: StrayItem,
  flight: Flight | undefined,
  leg: RefundLeg | undefined,
  { customers, approvers, now = 0 }: { customers: readonly Customer[]; approvers: readonly Approver[]; now?: number },
): Progress | undefined {
  const received = leg?.answer?.kind === 'received';
  if (flight) {
    const arrived = flight.choice.kind === 'refund' ? received : flight.doneAt !== undefined;
    return {
      ...flight,
      state: arrived ? 'arrived' : 'sending',
      ...(flight.choice.kind === 'refund' && { refund: refundState(leg, flight.at, now) }),
      ...arrivalOf(item, leg),
    };
  }
  const settled = item.deposit.chain?.settled;
  if (!settled) return undefined;
  const approval = approvalOf(item, approvers);
  const signedAt = item.approval?.signature === 'valid' ? Date.parse(item.approval.at) / 1000 : undefined;
  const at = settled.at ?? signedAt;
  const booked = settled.customerId ?? namedId(item.deposit);
  const to = settled.to === undefined ? '' : ` to ${shortId(settled.to)}`;
  const first = settled.firstApprover;
  const before = first === undefined ? '' : `${approverName(first, approvers)} and `;
  let said: string | undefined;
  if (item.state === 'alert') said = 'Refunded on chain without an approval.';
  else if (settled.kind === 'payout') said = `Paid out${to}`;
  else if (settled.kind === 'release')
    said = `Released${to}${booked === null ? '' : `, credited to ${customerName(BigInt(booked), customers)}`}`;
  return {
    state: 'resolved',
    choice:
      settled.kind === 'credit' && booked !== null
        ? { kind: 'credit', customerId: BigInt(booked) }
        : { kind: 'refund' },
    ...(settled.kind === 'release' && { badge: 'Released' as const }),
    ...(settled.kind === 'payout' && { badge: 'Paid out' as const }),
    ...(approval &&
      settled.creditTx === undefined && {
        by: `${before}${settled.postQuantum === true ? `${PQ_LABEL} ` : ''}${approval.name === undefined ? '' : `${approval.name} `}${approval.short}`,
      }),
    ...(at !== undefined && { at }),
    ...(said !== undefined && { said }),
    ...((settled.kind === 'refund' || settled.kind === 'credit') && { tx: settled.txHash }),
    ...(settled.kind === 'refund' && { refund: refundState(leg, settled.at, now) }),
    ...(settled.kind === 'refund' && !received && { unconfirmed: true }),
    ...arrivalOf(item, leg),
  };
}

export interface UnmatchedFacts {
  readonly treasury: Treasury;
  readonly customers: readonly Customer[];
  readonly issued: readonly string[];
  readonly earlier: readonly DeskItem[];
  readonly others?: readonly StrayItem[];
  readonly wallet?: Wallet | undefined;
  readonly approver: string;
  readonly saved?: boolean;
  readonly claim?: ClaimRead | undefined;
  readonly approval?: DecisionView['approval'];
  readonly failure?: string | undefined;
  readonly busy?: boolean;
  readonly looking?: boolean;
  readonly progress?: Progress | undefined;
  readonly rule?: ReturnType<typeof ruleOf>;
  readonly approvers?: readonly Approver[];
}

function walletOf(wallet: Wallet | undefined, accepted: string, looking: boolean): DecisionView['wallet'] {
  if (looking) return { kind: 'none', looking };
  if (wallet?.status === 'approver') return wallet.address === accepted ? undefined : { kind: 'wrong-key', accepted };
  if (wallet?.status === 'outsider') return { kind: 'outsider', address: wallet.address };
  return { kind: 'none', ...(wallet?.status === 'missing' && { missing: true }) };
}

export function unmatchedView(item: StrayItem, facts: UnmatchedFacts): DecisionView {
  const { treasury, customers, issued, claim, approval, failure, progress } = facts;
  const history = pastDeposits(item, facts.earlier);
  const claimed = claim?.claim;
  const known = claimed !== undefined && issued.includes(claimed);
  const reason = claim?.fault ?? (claimed === undefined || known ? undefined : 'unknown-customer');
  const me = facts.wallet?.status === 'approver' ? facts.wallet.address : undefined;
  const approvals = progress
    ? undefined
    : approvalsOf(item.deposit.decisions, me, (a) => (a.id === me ? 'You' : approverName(a.id, facts.approvers ?? [])));
  const shared = approvals !== undefined || facts.rule?.needsSecond === true;
  const wallet = progress
    ? undefined
    : walletOf(facts.wallet, shared && me !== undefined ? me : facts.approver, facts.looking === true);
  return {
    ...decisionView(item, { customers, treasury, issued, history, open: facts.others ?? [] }),
    link: depositHash(item.deposit.txHash),
    ...(!progress && { files: true }),
    ...(wallet && { wallet }),
    ...(!progress && facts.rule),
    ...(approvals && { approvals }),
    ...(!progress && item.disagreement !== undefined && { disagreement: item.disagreement }),
    ...(facts.saved === true && { saved: true }),
    ...(known && { claim: claimed }),
    ...(reason !== undefined && { claimFault: { reason, ...(claimed !== undefined && { customerId: claimed }) } }),
    ...(approval !== undefined && { approval }),
    ...(failure !== undefined && { failure }),
    ...(facts.busy === true && { busy: true }),
    ...(progress && { progress }),
  };
}

export async function approveChoice(
  action: StrayAction,
  item: StrayItem,
  signer: RemoteSigner,
  settlerFor: (signer: RemoteSigner) => Pick<Settler, 'settleRefund' | 'settleCredit'>,
  sending: (hash: string) => void,
): Promise<{ outcome: Outcome; declined: boolean }> {
  let declined = false;
  const watched: RemoteSigner = {
    publicKey: () => signer.publicKey(),
    async signTransaction(tx) {
      try {
        return await signer.signTransaction(tx);
      } catch (error) {
        declined = true;
        throw error;
      }
    },
  };
  const outcome = await perform(action, item, settlerFor(watched), sending);
  return { outcome, declined };
}
