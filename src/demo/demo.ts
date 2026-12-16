import { type Keypair, xdr } from '@stellar/stellar-sdk';
import { CHAINS } from '../burn/chains.ts';
import { displayAddress, isValidSender } from '../recovery/address.ts';
import { decide, verify, type Choice, type Decision } from '../recovery/decide.ts';
import { suggest } from '../recovery/policy.ts';
import { analyse, candidateLine } from '../recovery/analyse.ts';
import { formatAmount, short } from '../recovery/format.ts';
import type { Candidate } from '../recovery/rank.ts';
import type { Customer, Deposit, Exception, Treasury } from '../recovery/types.ts';
import { decodeArrival } from '../relayer/arrival.ts';
import type { ReceiveClient } from '../relayer/deliver.ts';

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
const USDC_ASSET = 'USDC:GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5';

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
  };
}

const STELLAR_EXPLORER = 'https://stellar.expert/explorer/testnet/tx/';

function chainLabel(domain: Deposit['sourceChain']): string {
  if (domain === 'stellar') return 'Stellar';
  const name = Object.entries(CHAINS).find(([, chain]) => chain.domain === domain)?.[0];
  return name === undefined ? String(domain) : name.replace(/(^|-)(\w)/g, (_, gap: string, letter: string) => `${gap && ' '}${letter.toUpperCase()}`);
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
  return [
    { label: 'Receive on Stellar', value: deposit.txHash, url: STELLAR_EXPLORER + deposit.txHash },
    { label: 'Ledger', value: String(chain.ledger) },
    { label: 'Event', value: chain.eventId },
    ...(chain.cctp ? [{ label: 'CCTP nonce', value: chain.cctp.nonce }] : []),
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
}

interface ItemBase {
  readonly deposit: Deposit;
  /** Shortened sender with its chain. */
  readonly sender: string;
  readonly links: readonly ChainLink[];
}

interface Approval {
  readonly by: string;
  readonly at: string;
  readonly signature: 'valid' | 'INVALID';
  readonly decision: Decision;
  readonly choice: Choice;
  readonly verdict: string;
}

export type DeskItem =
  | (ItemBase & { status: 'paid'; customerId: bigint; customer: string; via: string })
  | (ItemBase & {
      status: 'stray';
      exception: Exception;
      candidates: readonly Candidate[];
      choice: Choice;
      verdict: string;
      approval: Approval | null;
    });

/** Every deposit as the desk sees it: paid, or a stray with its reason, likely owners and suggested decision. */
export function deskItems({ deposits, records, customers, treasury, approvals = [], approvers = [] }: StoryInput): DeskItem[] {
  // One signed record approves one deposit, even when a transaction carries several.
  const claimed = new Set<Decision>();
  const label = (id: bigint): string => customers.find((c) => c.id === id)?.label ?? 'unknown';
  return analyse(deposits, customers, treasury).map((item): DeskItem => {
    const d = item.status === 'attributed' ? item.deposit : item.exception.deposit;
    const base = { deposit: d, sender: `${short(displayAddress(d.sender))} on ${chainLabel(d.sourceChain)}`, links: chainLinks(records.find((r) => r.receiveTx === d.txHash), d) };
    if (item.status === 'attributed') return { ...base, status: 'paid', customerId: item.customerId, customer: label(item.customerId), via: item.via };
    const { exception: e, candidates } = item;
    const suggested = suggest(e, candidates);
    const choice: Choice = suggested.kind === 'refund' && !isValidSender(d.sourceChain, d.sender) ? { kind: 'review' } : suggested;
    const verdictOf = (c: Choice, refundTo: string = d.sender): string =>
      c.kind === 'credit'
        ? `credit customer ${String(c.customerId)} (${label(c.customerId)})`
        : c.kind === 'refund'
          ? `refund to ${short(displayAddress(refundTo))} on ${chainLabel(d.sourceChain)}`
          : c.kind === 'hold'
            ? 'hold, not credited'
            : 'needs review, nothing is credited yet';
    const decision = approvals.findLast((a) => a.txHash === d.txHash);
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
        signature: listed && matches && verify(decision, listed.publicKey) ? 'valid' : 'INVALID',
        decision,
        choice: approved,
        verdict: verdictOf(approved, decision.refundTo ?? d.sender),
      };
    }
    return { ...base, status: 'stray', exception: e, candidates, choice, verdict: verdictOf(choice), approval };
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

const recordLines = (item: DeskItem): string[] =>
  item.links.length ? item.links.map((l) => `  ${l.label}: ${l.value}${l.url === undefined ? '' : ` ${l.url}`}`) : [`  ${HAND_WRITTEN} Hash ${item.deposit.txHash}`];

/** The same lines for a stray in the demo and in recover. */
export function strayLines(item: DeskItem & { status: 'stray' }): string[] {
  const d = item.deposit;
  const { approval } = item;
  return [
    `STRAY ${item.sender} sent ${formatAmount(d.amount)} USDC.`,
    ...recordLines(item),
    `  Reason ${item.exception.reason}: ${item.exception.explanation}`,
    ...(item.candidates.length ? item.candidates.map(candidateLine) : ['  No likely owner.']),
    `  Suggested decision: ${item.verdict}.`,
    ...(approval?.signature === 'valid'
      ? [`  Approved by ${approval.by} at ${approval.at}. Signature valid.`, `  Approved decision: ${approval.verdict}.`]
      : approval
        ? [`  Not approved. The record signed by ${approval.by} at ${approval.at} has Signature INVALID.`]
        : ['  Not approved yet.']),
  ];
}

/** Who paid, which customer it reached, and for each stray its reason, likely owners and suggested decision. */
export function tell(input: StoryInput): string {
  const lines = deskItems(input).flatMap((item) => {
    if (item.status === 'stray') return strayLines(item);
    const d = item.deposit;
    return [
      `PAID  ${item.sender} sent ${formatAmount(d.amount)} USDC.`,
      `  It reached ${item.customer} (customer ${String(item.customerId)}) at ${d.destination}, attributed by its ${item.via}.`,
      ...recordLines(item),
    ];
  });
  return lines.join('\n');
}
