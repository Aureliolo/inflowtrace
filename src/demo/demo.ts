import { Keypair, xdr } from '@stellar/stellar-sdk';
import { CHAINS } from '../burn/chains.ts';
import { displayAddress, isValidSender } from '../recovery/address.ts';
import { decide, verify } from '../recovery/decide.ts';
import { suggest } from '../recovery/policy.ts';
import { analyse, candidateLine } from '../recovery/cli.ts';
import { formatAmount } from '../recovery/format.ts';
import type { Decision } from '../recovery/decide.ts';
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

const short = (text: string): string => `${text.slice(0, 10)}...${text.slice(-6)}`;
const STELLAR_EXPLORER = 'https://stellar.expert/explorer/testnet/tx/';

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

export interface StoryInput {
  deposits: readonly Deposit[];
  /** The recorded arrivals the deposits came from. A deposit with no record is hand-written. */
  records: readonly RecordedArrival[];
  customers: readonly Customer[];
  treasury: Treasury;
  /** Without it the desk only suggests, and nothing is signed. */
  signer?: Keypair;
  /** The committed public key of the demo approver. Decisions are checked against it. */
  approver?: string;
  now: Date;
}

interface ItemBase {
  readonly deposit: Deposit;
  /** Shortened sender with its chain. */
  readonly sender: string;
  readonly links: readonly ChainLink[];
}

export type DeskItem =
  | (ItemBase & { status: 'paid'; customerId: bigint; customer: string; via: string })
  | (ItemBase & {
      status: 'stray';
      exception: Exception;
      candidates: readonly Candidate[];
      kind: Decision['kind'];
      verdict: string;
      signature: 'valid' | 'INVALID' | 'unsigned';
    });

/** Every deposit as the desk sees it: paid, or a stray with its reason, likely owners and decision. */
export function deskItems({ deposits, records, customers, treasury, signer, approver, now }: StoryInput): DeskItem[] {
  const label = (id: bigint): string => customers.find((c) => c.id === id)?.label ?? 'unknown';
  return analyse(deposits, customers, treasury).map((item): DeskItem => {
    const d = item.status === 'attributed' ? item.deposit : item.exception.deposit;
    const base = { deposit: d, sender: `${short(displayAddress(d.sender))} on ${chainLabel(d.sourceChain)}`, links: chainLinks(records.find((r) => r.receiveTx === d.txHash)) };
    if (item.status === 'attributed') return { ...base, status: 'paid', customerId: item.customerId, customer: label(item.customerId), via: item.via };
    const { exception: e, candidates } = item;
    const choice = suggest(e, candidates);
    const decision = signer && decide(e, choice, { customers, candidates, decidedBy: 'demo desk', decidedAt: now, signer });
    const unrefundable = !decision && choice.kind === 'refund' && !isValidSender(d.sourceChain, d.sender);
    const target = decision ?? (unrefundable ? { kind: 'review' as const, customerId: null, refundTo: null } : { kind: choice.kind, customerId: choice.kind === 'credit' ? choice.customerId : null, refundTo: choice.kind === 'refund' ? d.sender : null });
    const verdicts = {
      credit: `credit customer ${String(target.customerId)} (${label(target.customerId ?? 0n)})`,
      refund: `refund to ${short(displayAddress(target.refundTo ?? ''))} on ${chainLabel(d.sourceChain)}`,
      hold: 'hold, not credited',
      review: 'needs review, nothing is credited yet',
    };
    const signature = decision && approver !== undefined ? (verify(decision, approver) ? 'valid' : 'INVALID') : 'unsigned';
    return { ...base, status: 'stray', exception: e, candidates, kind: target.kind, verdict: verdicts[target.kind], signature };
  });
}

const chainRecord = (links: readonly ChainLink[]): string[] =>
  links.length ? links.map((l) => `  ${l.label}: ${l.hash} ${l.url}`) : ['  Chain record: hand-written, no chain record.'];

/** Who paid, which customer it reached, and for each stray its reason, likely owners and signed decision. */
export function tell(input: StoryInput): string {
  const lines = deskItems(input).flatMap((item) => {
    const d = item.deposit;
    if (item.status === 'paid') {
      return [
        `PAID  ${item.sender} sent ${formatAmount(d.amount)} USDC.`,
        `  It reached ${item.customer} (customer ${String(item.customerId)}) at ${d.destination}, attributed by its ${item.via}.`,
        ...chainRecord(item.links),
      ];
    }
    return [
      `STRAY${item.links.length ? '' : ' (hand-written)'} ${item.sender} sent ${formatAmount(d.amount)} USDC.`,
      ...chainRecord(item.links),
      `  Reason ${item.exception.reason}: ${item.exception.explanation}`,
      ...(item.candidates.length ? item.candidates.map(candidateLine) : ['  No likely owner.']),
      `  Decision: ${item.verdict}. Signed by the demo approver, signature ${item.signature}.`,
    ];
  });
  return lines.join('\n');
}
