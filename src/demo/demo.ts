import { Keypair, xdr } from '@stellar/stellar-sdk';
import { CHAINS } from '../burn/chains.ts';
import { displayAddress } from '../recovery/address.ts';
import { decide, verify } from '../recovery/decide.ts';
import { suggest } from '../recovery/policy.ts';
import { analyse, candidateLine } from '../recovery/cli.ts';
import { formatAmount } from '../recovery/format.ts';
import type { Customer, Deposit, Treasury } from '../recovery/types.ts';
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

/** The full burn and receive hashes with their explorer links, or a note that there is no chain record. */
function chainRecord(arrival: RecordedArrival | undefined): string[] {
  if (!arrival) return ['  Chain record: hand-written, no chain record.'];
  return [`  Burn on ${chainLabel(CHAINS[arrival.chain].domain)}: ${arrival.burnTx} ${CHAINS[arrival.chain].explorer}${arrival.burnTx}`, `  Receive on Stellar: ${arrival.receiveTx} ${STELLAR_EXPLORER}${arrival.receiveTx}`];
}

export interface StoryInput {
  deposits: readonly Deposit[];
  /** The recorded arrivals the deposits came from. A deposit with no record is hand-written. */
  records: readonly RecordedArrival[];
  customers: readonly Customer[];
  treasury: Treasury;
  signer: Keypair;
  /** The committed public key of the demo approver. Decisions are checked against it. */
  approver: string;
  now: Date;
}

/** Who paid, which customer it reached, and for each stray its reason, likely owners and signed decision. */
export function tell({ deposits, records, customers, treasury, signer, approver, now }: StoryInput): string {
  const label = (id: bigint): string => customers.find((c) => c.id === id)?.label ?? 'unknown';
  const lines = analyse(deposits, customers, treasury).flatMap((item) => {
    const d = item.status === 'attributed' ? item.deposit : item.exception.deposit;
    const record = records.find((r) => r.receiveTx === d.txHash);
    const sender = `${short(displayAddress(d.sender))} on ${chainLabel(d.sourceChain)}`;
    if (item.status === 'attributed') {
      return [
        `PAID  ${sender} sent ${formatAmount(d.amount)} USDC.`,
        `  It reached ${label(item.customerId)} (customer ${String(item.customerId)}) at ${d.destination}, attributed by its ${item.via}.`,
        ...chainRecord(record),
      ];
    }
    const { exception: e, candidates } = item;
    const decision = decide(e, suggest(e, candidates), { customers, candidates, decidedBy: 'demo desk', decidedAt: now, signer });
    const verdicts = {
      credit: `credit customer ${String(decision.customerId)} (${label(decision.customerId ?? 0n)})`,
      refund: `refund to ${short(displayAddress(decision.refundTo ?? ''))} on ${chainLabel(d.sourceChain)}`,
      hold: 'hold, not credited',
      review: 'needs review, nothing is credited yet',
    };
    return [
      `STRAY${record ? '' : ' (hand-written)'} ${sender} sent ${formatAmount(d.amount)} USDC.`,
      ...chainRecord(record),
      `  Reason ${e.reason}: ${e.explanation}`,
      ...(candidates.length ? candidates.map(candidateLine) : ['  No likely owner.']),
      `  Decision: ${verdicts[decision.kind]}. Signed by the demo approver, signature ${verify(decision, approver) ? 'valid' : 'INVALID'}.`,
    ];
  });
  return lines.join('\n');
}
