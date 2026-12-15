import { Keypair, xdr } from '@stellar/stellar-sdk';
import { CHAINS } from '../burn/chains.ts';
import { decide, verify, type Choice } from '../recovery/decide.ts';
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

// The demo desk credits a top candidate with at least this score, otherwise it refunds the sender.
const CREDIT_AT = 50;

const short = (text: string): string => `${text.slice(0, 10)}...${text.slice(-6)}`;

function chainLabel(domain: Deposit['sourceChain']): string {
  const name = Object.entries(CHAINS).find(([, chain]) => chain.domain === domain)?.[0];
  return name === undefined ? String(domain) : name.replace(/(^|-)(\w)/g, (_, gap: string, letter: string) => `${gap && ' '}${letter.toUpperCase()}`);
}

export interface StoryInput {
  deposits: readonly Deposit[];
  customers: readonly Customer[];
  treasury: Treasury;
  signer: Keypair;
  now: Date;
}

/** Who paid, which customer it reached, and for each stray its reason, likely owners and signed decision. */
export function tell({ deposits, customers, treasury, signer, now }: StoryInput): string {
  const label = (id: bigint): string => customers.find((c) => c.id === id)?.label ?? 'unknown';
  const lines = analyse(deposits, customers, treasury).flatMap((item) => {
    if (item.status === 'attributed') {
      const { deposit: d } = item;
      return [
        `PAID  ${short(d.sender)} on ${chainLabel(d.sourceChain)} sent ${formatAmount(d.amount)} USDC.`,
        `  It reached ${label(item.customerId)} (customer ${String(item.customerId)}) at ${d.destination}, attributed by its ${item.via}.`,
      ];
    }
    const { exception: e, candidates } = item;
    const d = e.deposit;
    const choice: Choice = candidates[0] && candidates[0].score >= CREDIT_AT ? { kind: 'credit', customerId: candidates[0].customerId } : { kind: 'refund' };
    const decision = decide(e, choice, { customers, candidates, decidedBy: 'demo desk', decidedAt: now, signer });
    const verdict =
      decision.kind === 'credit' ? `credit customer ${String(decision.customerId)} (${label(decision.customerId ?? 0n)})` : `refund to ${short(decision.refundTo ?? '')} on ${chainLabel(d.sourceChain)}`;
    return [
      `STRAY ${short(d.sender)} on ${chainLabel(d.sourceChain)} sent ${formatAmount(d.amount)} USDC (tx ${short(d.txHash)}).`,
      `  Reason ${e.reason}: ${e.explanation}`,
      ...(candidates.length ? candidates.map(candidateLine) : ['  No likely owner.']),
      `  Decision: ${verdict}. Signed by ${short(signer.publicKey())}, signature ${verify(decision, signer.publicKey()) ? 'valid' : 'INVALID'}.`,
    ];
  });
  return lines.join('\n');
}
