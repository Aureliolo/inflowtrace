import { type Keypair, xdr } from '@stellar/stellar-sdk';
import { CHAINS, STELLAR_EXPLORER, USDC_ASSET, chainOfDomain } from '../burn/chains.ts';
import { newestApproval } from '../recovery/approve.ts';
import { depositAddress, type DepositFactory } from '../deposit/address.ts';
import { contractOf, displayAddress, isValidSender, sameAddress } from '../recovery/address.ts';
import { decide, verify, type Choice, type Decision } from '../recovery/decide.ts';
import { suggest } from '../recovery/policy.ts';
import { analyse, candidateLine } from '../recovery/analyse.ts';
import { chainLabel, formatAmount, hash6, short } from '../recovery/format.ts';
import type { Candidate } from '../recovery/rank.ts';
import { SETTLED_DONE, type Customer, type Deposit, type Exception, type Settled, type Treasury } from '../recovery/types.ts';
import { hookLengthOf } from '../scan/message.ts';
import { decodeArrival } from '../relayer/arrival.ts';
import type { ReceiveClient } from '../relayer/deliver.ts';
import type { RefundRecord } from '../refund/refund.ts';

/** One relayed burn as it happened: enough to decode the arrival again without any network. */
export interface RecordedArrival {
  chain: keyof typeof CHAINS;
  sender: string;
  burnTx: string;
  message: string;
  attestation: string;
  receiveTx: string;
  ledgerTime: number;
  /** Base64 contract event XDR of the receive transaction. */
  events: string[];
}

export function parseArrivals(json: string): RecordedArrival[] {
  const list = JSON.parse(json) as RecordedArrival[];
  if (!Array.isArray(list)) throw new Error('The arrivals file must be a list.');
  return list;
}

/** Remembers what the real receive call returned, so a live run can be saved and replayed. */
export function recording(inner: ReceiveClient): ReceiveClient & { last(): { hash: string; events: string[] } | undefined } {
  let last: { hash: string; events: string[] } | undefined;
  return {
    async receive(message, attestation) {
      const done = await inner.receive(message, attestation);
      last = { hash: done.hash, events: done.events.map((e) => e.toXdr('base64')) };
      return done;
    },
    last: () => last,
  };
}

// The testnet USDC issuer. The receiver only ever forwards this asset.

/** Decodes the receive events into the deposit the recovery code reads. */
export function depositOf(arrival: RecordedArrival): Deposit {
  const decoded = decodeArrival(arrival.events.map((e) => xdr.ContractEvent.fromXdr(e, 'base64')));
  if (!decoded) throw new Error(`No USDC transfer in the receive events of ${arrival.receiveTx}.`);
  return {
    txHash: arrival.receiveTx,
    ledgerTime: arrival.ledgerTime,
    sourceChain: CHAINS[arrival.chain].domain,
    sender: arrival.sender,
    amount: decoded.amount,
    asset: USDC_ASSET,
    destination: decoded.to,
    memo: null,
    hookCustomerId: decoded.toMuxedId ?? null,
    hookLength: hookLengthOf(Uint8Array.from(Buffer.from(arrival.message.replace(/^0x/, ''), 'hex'))),
  };
}

export interface ChainLink {
  readonly label: string;
  readonly value: string;
  readonly url?: string;
}

/** A recorded arrival gives its burn and receive hashes. A scanned deposit gives its receive hash, ledger, event and CCTP nonce. Empty for a hand-written deposit. */
function chainLinks(arrival: RecordedArrival | undefined, deposit: Deposit): ChainLink[] {
  if (arrival) {
    const { domain, explorer } = CHAINS[arrival.chain];
    return [
      { label: `Burn on ${chainLabel(domain)}`, value: arrival.burnTx, url: explorer + arrival.burnTx },
      { label: 'Receive on Stellar', value: arrival.receiveTx, url: STELLAR_EXPLORER + arrival.receiveTx },
    ];
  }
  const { chain } = deposit;
  if (!chain) return [];
  const source = chainOfDomain(chain.cctp?.sourceDomain);
  const burnTx = chain.cctp?.burnTx;
  return [
    ...(source === undefined || burnTx === undefined ? [] : [{ label: `Burn on ${chainLabel(CHAINS[source].domain)}`, value: burnTx, url: CHAINS[source].explorer + burnTx }]),
    { label: 'Receive on Stellar', value: deposit.txHash, url: STELLAR_EXPLORER + deposit.txHash },
    { label: 'Ledger', value: String(chain.ledger) },
    { label: 'Event', value: chain.eventId },
    ...(chain.cctp ? [{ label: 'CCTP nonce', value: chain.cctp.nonce }] : []),
    ...(chain.settled?.creditTx ? [{ label: SETTLED_LABEL.credit, value: chain.settled.creditTx, url: STELLAR_EXPLORER + chain.settled.creditTx }] : []),
    ...(chain.settled ? [{ label: SETTLED_LABEL[chain.settled.kind], value: chain.settled.txHash, url: STELLAR_EXPLORER + chain.settled.txHash }] : []),
  ];
}

/** The burn, withdrawal and receive hashes of an executed refund. */
function refundLinks(refund: RefundRecord | undefined): ChainLink[] {
  const chain = chainOfDomain(refund?.approval.sourceChain);
  if (!refund || chain === undefined) return [];
  const stellar = (label: string, value: string | undefined): ChainLink[] => (value === undefined ? [] : [{ label, value, url: STELLAR_EXPLORER + value }]);
  const { explorer, domain } = CHAINS[chain];
  return [
    ...stellar('Refund burned by the treasury', refund.settleTx),
    ...stellar('Refund withdrawn from the treasury', refund.withdrawTx),
    ...stellar('Refund burn on Stellar', refund.burnTx),
    ...(refund.receiveTx === undefined ? [] : [{ label: `Refund receive on ${chainLabel(domain)}`, value: refund.receiveTx, url: explorer + refund.receiveTx }]),
  ];
}

/** A person who may approve decisions, as listed in the approvers file. */
export interface Approver {
  readonly name: string;
  readonly publicKey: string;
}

export interface StoryInput {
  deposits: readonly Deposit[];
  /** The recorded arrivals the deposits came from. A deposit with no record is hand-written. */
  records: readonly RecordedArrival[];
  customers: readonly Customer[];
  treasury: Treasury;
  /** The approval records, oldest first. The newest for a stray is the one shown. */
  approvals?: readonly Decision[];
  /** The committed list of keys whose approvals count. */
  approvers?: readonly Approver[];
  /** Refunds that ran. A stray with a record lists the hashes of the refund. */
  refunds?: readonly RefundRecord[];
  /** Every treasury deployment, newest first. Cards name their deployment only when the deposits span more than one. */
  deployments?: readonly DeploymentRef[];
  /** Every deposit factory, so a deposit from one of its addresses is known as such. */
  depositFactories?: readonly Pick<DepositFactory, 'address' | 'initCodeHash'>[];
}

export interface DeploymentRef {
  readonly treasury: string;
  readonly deployedAt: string;
}

interface ItemBase {
  readonly deposit: Deposit;
  /** Shortened sender with its chain. */
  readonly sender: string;
  readonly links: readonly ChainLink[];
  readonly deployment?: string;
}

interface Approval {
  readonly by: string;
  readonly at: string;
  /** unlisted: the signer is not an approver. mismatch: the signature does not fit the record or the deposit. */
  readonly signature: 'valid' | 'unlisted' | 'mismatch';
  readonly decision: Decision;
  readonly choice: Choice;
  readonly verdict: string;
}

/** Where a stray stands: suggested by the desk, signed by an approver, or finished by a refund that ran. An alert is a refund that ran with no valid approval. */
export type DeskState = 'suggested' | 'approved' | 'done' | 'alert';

export type DeskItem =
  | (ItemBase & { status: 'paid'; customerId: bigint; customer: string; via: string })
  | (ItemBase & { status: 'own' })
  | (ItemBase & {
      status: 'stray';
      exception: Exception;
      candidates: readonly Candidate[];
      choice: Choice;
      verdict: string;
      approval: Approval | null;
      state: DeskState;
      /** The sender is the deposit contract of the customer id in the hook, so a refund would only loop back. */
      viaDepositAddress: boolean;
    });

const DEPOSIT_ADDRESS_STRAY = 'It came through a deposit address, so a refund would go back to the deposit contract and be swept again to the same customer id. Credit it to its owner or hold it.';

/** True when the sender is the deposit contract of the customer id in the hook, under any known factory. */
export function viaDepositAddress(d: Deposit, factories: readonly Pick<DepositFactory, 'address' | 'initCodeHash'>[]): boolean {
  const id = d.hookCustomerId;
  return id !== null && typeof d.sourceChain === 'number' && factories.some((f) => sameAddress(depositAddress(f, id), d.sender));
}

/** Every deposit as the desk sees it: paid, or a stray with its reason, likely owners and suggested decision. */
export function deskItems({ deposits, records, customers, treasury, approvals = [], approvers = [], refunds = [], deployments = [], depositFactories = [] }: StoryInput): DeskItem[] {
  // One signed record approves one deposit, even when a transaction carries several.
  const claimed = new Set<Decision>();
  const label = (id: bigint): string => customers.find((c) => c.id === id)?.label ?? 'unknown';
  const treasuryOf = (d: Deposit): number => deployments.findIndex((x) => x.treasury === contractOf(d.destination));
  const several = new Set(deposits.map(treasuryOf).filter((i) => i >= 0)).size > 1;
  const deploymentOf = (d: Deposit): string | undefined => {
    const at = treasuryOf(d);
    const found = deployments[at];
    if (!several || !found) return undefined;
    return at === 0 ? `Current deployment, treasury ${hash6(found.treasury)}` : `Older deployment, treasury ${hash6(found.treasury)}, deployed ${found.deployedAt.slice(0, 10)}`;
  };
  return analyse(deposits, customers, treasury).map((item): DeskItem => {
    const d = item.status === 'exception' ? item.exception.deposit : item.deposit;
    const deployment = deploymentOf(d);
    const fromDepositAddress = viaDepositAddress(d, depositFactories);
    const base = { deposit: d, ...(deployment !== undefined && { deployment }), sender: `${short(displayAddress(d.sender))} on ${chainLabel(d.sourceChain)}`, links: [...chainLinks(records.find((r) => r.receiveTx === d.txHash), d), ...refundLinks(refunds.find((r) => r.stray === d.txHash))].filter((l, i, all) => all.findIndex((o) => o.value === l.value) === i) };
    if (item.status === 'own') return { ...base, status: 'own' };
    if (item.status === 'attributed') return { ...base, status: 'paid', customerId: item.customerId, customer: label(item.customerId), via: fromDepositAddress ? `${item.via}, via deposit address` : item.via };
    const { candidates } = item;
    const e = fromDepositAddress ? { ...item.exception, explanation: `${item.exception.explanation} ${DEPOSIT_ADDRESS_STRAY}` } : item.exception;
    const suggested = suggest(e, candidates);
    const choice: Choice = suggested.kind === 'refund' && (fromDepositAddress || !isValidSender(d.sourceChain, d.sender)) ? { kind: 'review' } : suggested;
    const verdictOf = (c: Choice, refundTo: string = d.sender): string =>
      c.kind === 'credit'
        ? `credit customer ${String(c.customerId)} (${label(c.customerId)})`
        : c.kind === 'refund'
          ? `refund to ${short(displayAddress(refundTo))} on ${chainLabel(d.sourceChain)}`
          : c.kind === 'hold'
            ? 'hold, not credited'
            : 'needs review, nothing is credited yet';
    const decision = newestApproval(approvals, d.txHash);
    const taken = decision !== undefined && claimed.has(decision);
    if (decision && !taken) claimed.add(decision);
    let approval: Approval | null = null;
    if (decision && !taken) {
      const listed = approvers.find((a) => a.publicKey === decision.decidedBy);
      const matches = decision.amount === d.amount && decision.asset === d.asset && decision.sourceChain === d.sourceChain && decision.reason === e.reason && decision.refundTo === (decision.kind === 'refund' ? d.sender : null);
      const approved = choiceOf(decision);
      approval = {
        by: listed ? `${listed.name} (${short(decision.decidedBy)})` : `unknown signer (${short(decision.decidedBy)})`,
        at: decision.decidedAt,
        signature: !listed ? 'unlisted' : matches && verify(decision, listed.publicKey) ? 'valid' : 'mismatch',
        decision,
        choice: approved,
        verdict: verdictOf(approved, decision.refundTo ?? d.sender),
      };
    }
    const settledOnChain = d.chain?.settled !== undefined;
    const done = settledOnChain || refunds.some((r) => r.stray === d.txHash && r.receiveTx !== undefined);
    const state: DeskState = done ? (settledOnChain || approval?.signature === 'valid' ? 'done' : 'alert') : approval?.signature === 'valid' ? 'approved' : 'suggested';
    return { ...base, status: 'stray', exception: e, candidates, choice, verdict: verdictOf(choice), approval, state, viaDepositAddress: fromDepositAddress };
  });
}

function choiceOf(d: Decision): Choice {
  if (d.kind === 'credit' && d.customerId !== null) return { kind: 'credit', customerId: d.customerId };
  return d.kind === 'refund' || d.kind === 'hold' ? { kind: d.kind } : { kind: 'review' };
}

/** The demo approver signs the first suggested credit. */
export function demoApprovals(items: readonly DeskItem[], customers: readonly Customer[], signer: Keypair, at: Date): Decision[] {
  const first = items.find((i) => i.status === 'stray' && i.choice.kind === 'credit');
  if (first?.status !== 'stray') return [];
  return [decide(first.exception, first.choice, { customers, candidates: first.candidates, decidedBy: signer.publicKey(), decidedAt: at, signer })];
}

export const HAND_WRITTEN = 'Hand-written deposit, no chain record.';

const recordLines = (item: DeskItem): string[] => [
  ...(item.deployment === undefined ? [] : [`  ${item.deployment}.`]),
  ...(item.links.length ? item.links.map((l) => `  ${l.label}: ${hash6(l.value)}${l.url === undefined ? '' : ` ${l.url}`}`) : [`  ${HAND_WRITTEN} Hash ${item.deposit.txHash}`]),
];

const SETTLED_LABEL = { refund: 'Refund burned by the treasury on Stellar', credit: 'Credit settled by the treasury on Stellar', release: 'Credited funds released by the treasury on Stellar', payout: 'Unrecorded funds paid out by the treasury on Stellar' } as const;

const doneLine = (settled: Settled | undefined): string => (settled ? `Done: ${SETTLED_DONE[settled.kind]}.` : 'Done: the refund has run.');

function settledLine(settled: Settled): string {
  const customer = settled.customerId ?? '';
  const tx = hash6(settled.txHash);
  const lines = {
    refund: `Refunded on chain: the treasury burned it back to the payer in ${tx}.`,
    credit: `Credited on chain to customer ${customer} in ${tx}.`,
    release: `Credited to customer ${customer} and released on chain in ${tx}.`,
    payout: `Paid out on chain by an approver, since no arrival record held it, in ${tx}.`,
  };
  return `  ${lines[settled.kind]}`;
}

/** The same lines for a stray in the demo and in recover. */
export function strayLines(item: DeskItem & { status: 'stray' }): string[] {
  const d = item.deposit;
  const { approval } = item;
  const settled = d.chain?.settled;
  return [
    `STRAY ${item.sender} sent ${formatAmount(d.amount)} USDC.`,
    ...recordLines(item),
    `  Reason ${item.exception.reason}: ${item.exception.explanation}`,
    ...(item.candidates.length ? item.candidates.map(candidateLine) : ['  No likely owner.']),
    `  Suggested decision: ${item.verdict}.`,
    ...(settled
      ? [settledLine(settled)]
      : approval?.signature === 'valid'
      ? [`  Approved by ${approval.by} at ${approval.at}. Signature valid.`, `  Approved decision: ${approval.verdict}.`]
      : approval
        ? [`  Not approved. The record signed by ${approval.by} at ${approval.at}: ${approval.signature === 'unlisted' ? 'signed by a key not on the approvers list' : 'signature does not match'}.`]
        : ['  Not approved yet.']),
    ...(item.state === 'done' ? [`  ${doneLine(settled)}`] : []),
    ...(item.state === 'alert' ? ['  WARNING: the refund has run without a valid approval.'] : []),
  ];
}

/** A transfer from one of the treasury's own accounts. It needs no decision. */
export const ownLines = (item: DeskItem & { status: 'own' }): string[] => [
  `OWN   ${item.sender} sent ${formatAmount(item.deposit.amount)} USDC. It is the treasury's own transfer, not a deposit.`,
  ...recordLines(item),
];

/** One line counting the paid arrivals and the strays by state. */
export function summaryLine(items: readonly DeskItem[]): string {
  const strays = items.flatMap((i) => (i.status === 'stray' ? [i] : []));
  const count = (state: DeskState): number => strays.filter((i) => i.state === state).length;
  const alert = count('alert');
  return `Summary: ${String(items.filter((i) => i.status === 'paid').length)} paid arrivals. ${String(strays.length)} strays: ${String(count('suggested'))} suggested, ${String(count('approved'))} approved, ${String(count('done'))} done${alert ? `, ${String(alert)} refunded without a valid approval` : ''}.`;
}

/** Owners are ranked from the paid arrivals the file holds, so a file with fewer of them can rank the same stray lower. Empty when there is no stray. */
export function historyNote(items: readonly DeskItem[]): string {
  if (!items.some((i) => i.status === 'stray')) return '';
  const paid = items.filter((i) => i.status === 'paid').length;
  return `Owners are ranked using the ${String(paid)} paid arrivals read here as sender history. The same stray can rank lower, and need review, when fewer paid arrivals are read.`;
}

/** Who paid, which customer it reached, and for each stray its reason, likely owners and suggested decision. */
export function tell(input: StoryInput): string {
  // Real strays come first, then the hand-written examples.
  const order = (i: DeskItem): number => (i.status === 'stray' ? (i.deposit.chain ? 0 : 1) : i.status === 'paid' ? 2 : 3);
  // Only scanned deposits carry these, so a terminal story drops them for every row to keep the rows alike.
  const scanned = new Set(['Ledger', 'Event', 'CCTP nonce']);
  const items = deskItems(input).map((item) => ({ ...item, links: item.links.filter((l) => !scanned.has(l.label)) }));
  const lines = items.toSorted((a, b) => order(a) - order(b)).flatMap((item) => {
    if (item.status === 'stray') return strayLines(item);
    const d = item.deposit;
    if (item.status === 'own') return ownLines(item);
    return [
      `PAID  ${item.sender} sent ${formatAmount(d.amount)} USDC.`,
      `  It reached ${item.customer} (customer ${String(item.customerId)}) at ${d.destination}, attributed by its ${item.via}.`,
      ...recordLines(item),
    ];
  });
  return lines.join('\n');
}
