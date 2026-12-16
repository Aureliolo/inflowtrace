import { type Keypair, xdr } from '@stellar/stellar-sdk';
import { CHAINS, STELLAR_EXPLORER, USDC_ASSET, chainOfDomain } from '../burn/chains.ts';
import { displayAddress, isValidSender } from '../recovery/address.ts';
import { decide, verify, type Choice, type Decision } from '../recovery/decide.ts';
import { suggest } from '../recovery/policy.ts';
import { analyse, candidateLine } from '../recovery/analyse.ts';
import { formatAmount } from '../recovery/format.ts';
import type { Candidate } from '../recovery/rank.ts';
import type { Customer, Deposit, Exception, Treasury } from '../recovery/types.ts';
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

const short = (text: string): string => `${text.slice(0, 10)}...${text.slice(-6)}`;

function chainLabel(domain: Deposit['sourceChain']): string {
  if (domain === 'stellar') return 'Stellar';
  const name = Object.entries(CHAINS).find(([, chain]) => chain.domain === domain)?.[0];
  return name === undefined ? String(domain) : name.replace(/(^|-)(\w)/g, (_, gap: string, letter: string) => `${gap && ' '}${letter.toUpperCase()}`);
}

interface ChainLink {
  readonly label: string;
  readonly hash: string;
  readonly url: string;
}

/** The burn and receive hashes with their explorer links. Empty for a hand-written deposit. */
function chainLinks(arrival: RecordedArrival | undefined): ChainLink[] {
  if (!arrival) return [];
  const { domain, explorer } = CHAINS[arrival.chain];
  return [
    { label: `Burn on ${chainLabel(domain)}`, hash: arrival.burnTx, url: explorer + arrival.burnTx },
    { label: 'Receive on Stellar', hash: arrival.receiveTx, url: STELLAR_EXPLORER + arrival.receiveTx },
  ];
}

/** The burn, withdrawal and receive hashes of an executed refund. */
function refundLinks(refund: RefundRecord | undefined): ChainLink[] {
  const chain = chainOfDomain(refund?.approval.sourceChain);
  if (!refund || chain === undefined) return [];
  const stellar = (label: string, hash: string | undefined): ChainLink[] => (hash === undefined ? [] : [{ label, hash, url: STELLAR_EXPLORER + hash }]);
  const { explorer, domain } = CHAINS[chain];
  return [
    ...stellar('Refund withdrawn from the treasury', refund.withdrawTx),
    ...stellar('Refund burn on Stellar', refund.burnTx),
    ...(refund.receiveTx === undefined ? [] : [{ label: `Refund receive on ${chainLabel(domain)}`, hash: refund.receiveTx, url: explorer + refund.receiveTx }]),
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
  /** With it, the first suggested credit is approved by this key. Without it nothing is approved. */
  signer?: Keypair;
  /** The committed list of keys whose approvals count. */
  approvers?: readonly Approver[];
  /** Refunds that ran. A stray with a record shows its approval and the hashes of the refund. */
  refunds?: readonly RefundRecord[];
  now: Date;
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
}

function approvalOf(decision: Decision, approvers: readonly Approver[]): Approval {
  const listed = approvers.find((a) => a.publicKey === decision.decidedBy);
  const by = short(decision.decidedBy);
  return { by: listed ? `${listed.name} (${by})` : `unknown signer (${by})`, at: decision.decidedAt, signature: listed && verify(decision, listed.publicKey) ? 'valid' : 'INVALID' };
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
export function deskItems({ deposits, records, customers, treasury, signer, approvers = [], refunds = [], now }: StoryInput): DeskItem[] {
  const label = (id: bigint): string => customers.find((c) => c.id === id)?.label ?? 'unknown';
  let approved = false;
  return analyse(deposits, customers, treasury).map((item): DeskItem => {
    const d = item.status === 'attributed' ? item.deposit : item.exception.deposit;
    const refund = refunds.find((r) => r.stray === d.txHash);
    const base = { deposit: d, sender: `${short(displayAddress(d.sender))} on ${chainLabel(d.sourceChain)}`, links: [...chainLinks(records.find((r) => r.receiveTx === d.txHash)), ...refundLinks(refund)] };
    if (item.status === 'attributed') return { ...base, status: 'paid', customerId: item.customerId, customer: label(item.customerId), via: item.via };
    const { exception: e, candidates } = item;
    const suggested = suggest(e, candidates);
    const choice: Choice = refund ? { kind: 'refund' } : suggested.kind === 'refund' && !isValidSender(d.sourceChain, d.sender) ? { kind: 'review' } : suggested;
    const verdict =
      refund
        ? `refunded to ${short(displayAddress(d.sender))} on ${chainLabel(d.sourceChain)}, executed`
        : choice.kind === 'credit'
          ? `credit customer ${String(choice.customerId)} (${label(choice.customerId)})`
          : choice.kind === 'refund'
            ? `refund to ${short(displayAddress(d.sender))} on ${chainLabel(d.sourceChain)}`
            : choice.kind === 'hold'
              ? 'hold, not credited'
              : 'needs review, nothing is credited yet';
    let approval: Approval | null = refund ? approvalOf(refund.approval, approvers) : null;
    if (signer && !approved && choice.kind === 'credit') {
      approved = true;
      approval = approvalOf(decide(e, choice, { customers, candidates, decidedBy: signer.publicKey(), decidedAt: now, signer }), approvers);
    }
    return { ...base, status: 'stray', exception: e, candidates, choice, verdict, approval };
  });
}

export const HAND_WRITTEN = 'Hand-written deposit, no chain record.';

const recordLines = (item: DeskItem, noRecord: string): string[] =>
  item.links.length ? item.links.map((l) => `  ${l.label}: ${l.hash} ${l.url}`) : [`  ${noRecord} Hash ${item.deposit.txHash}`];

/** The same lines for a stray in the demo and in recover. */
export function strayLines(item: DeskItem & { status: 'stray' }, noRecord: string): string[] {
  const d = item.deposit;
  const { approval } = item;
  return [
    `STRAY ${item.sender} sent ${formatAmount(d.amount)} USDC.`,
    ...recordLines(item, noRecord),
    `  Reason ${item.exception.reason}: ${item.exception.explanation}`,
    ...(item.candidates.length ? item.candidates.map(candidateLine) : ['  No likely owner.']),
    `  Suggested decision: ${item.verdict}.`,
    approval ? `  Approved by ${approval.by} at ${approval.at}. Signature ${approval.signature}.` : '  Not approved yet.',
  ];
}

/** Who paid, which customer it reached, and for each stray its reason, likely owners and suggested decision. */
export function tell(input: StoryInput): string {
  const lines = deskItems(input).flatMap((item) => {
    if (item.status === 'stray') return strayLines(item, HAND_WRITTEN);
    const d = item.deposit;
    return [
      `PAID  ${item.sender} sent ${formatAmount(d.amount)} USDC.`,
      `  It reached ${item.customer} (customer ${String(item.customerId)}) at ${d.destination}, attributed by its ${item.via}.`,
      ...recordLines(item, HAND_WRITTEN),
    ];
  });
  return lines.join('\n');
}
