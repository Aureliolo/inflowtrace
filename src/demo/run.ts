import { Keypair } from '@stellar/stellar-sdk';
import { CHAINS } from '../burn/chains.ts';
import { planBurn } from '../burn/plan.ts';
import { checkBurn } from '../guard/check.ts';
import { receiveAttested } from '../live/commands.ts';
import { parse, usageError } from '../live/args.ts';
import type { Live } from '../live/live.ts';
import { POLICY_NOTE } from '../recovery/policy.ts';
import { parseApprovals, parseApprovers } from '../recovery/approve.ts';
import { depositFactoriesOf, parseDeployments, treasuriesOf } from '../deploy/record.ts';
import type { Decision } from '../recovery/decide.ts';
import { readRefunds, type RefundRecord } from '../refund/refund.ts';
import { parseCustomers, parseDeposits } from '../recovery/load.ts';
import type { CliResult } from '../result.ts';
import { renderPage } from './page.ts';
import { demoApprovals, depositOf, deskItems, historyNote, parseArrivals, recording, summaryLine, tell, type DeskItem, type RecordedArrival } from './demo.ts';

const plural = (n: number, one: string, many = `${one}s`): string => `${String(n)} ${n === 1 ? one : many}`;

/** What ran on testnet, counted from the settled deposits and the refund records the scan has not yet seen as settled. */
function executed(items: readonly DeskItem[], refunds: readonly RefundRecord[]): string {
  const settled = items.flatMap((i) => (i.deposit.chain?.settled ? [i.deposit.chain.settled.kind] : []));
  const of = (kind: string): number => settled.filter((k) => k === kind).length;
  const parts = [
    [of('refund') + refunds.filter((r) => !items.some((i) => i.deposit.txHash === r.stray && i.deposit.chain?.settled?.kind === 'refund')).length, 'refund', 'refunds'],
    [of('credit'), 'credit', 'credits'],
    [of('release'), 'credit release', 'credit releases'],
    [of('payout'), 'unrecorded payout', 'unrecorded payouts'],
  ] as const;
  const named = parts.filter(([n]) => n > 0).map(([n, one, many]) => plural(n, one, many));
  return named.length ? `${named.join(', ').replace(/, ([^,]*)$/, ' and $1')} were executed on testnet and are listed with their hashes.` : 'No refund or credit was executed on testnet.';
}

// The key is a fixed testnet demo key, so the signer is the same every run.
function note(approvals: readonly Decision[], demoKey: string, ran: string): string {
  const byDemo = approvals.filter((a) => a.decidedBy === demoKey).length;
  return `The desk only suggests decisions. A named approver signs one with their own key. This run shows ${plural(approvals.length, 'approval')}: ${String(byDemo)} made with the demo approver key ${demoKey}, a demo key for testnet only, and ${String(approvals.length - byDemo)} by other approvers. Each is checked against the committed approvers list. ${ran}`;
}

// A fixed time keeps the replay, and the signature over it, the same every run.
const REPLAY_APPROVED_AT = new Date('2026-12-15T12:00:00Z');

export const DEMO_USAGE = 'inflowtrace demo [--live] [--record <arrivals.json>] [--html <out.html>]';

const DEMO_CUSTOMER = 43n;
const CHAIN = 'ethereum-sepolia';
// Four bytes, not the 8-byte customer id the receiver reads, so it sweeps to the plain treasury.
const STRAY_HOOK = '0xdeadbeef';
const bytes = (hex: string): Uint8Array => Uint8Array.from(Buffer.from(hex.replace(/^0x/, ''), 'hex'));

export interface DemoIo {
  read: (path: string) => string;
  write: (path: string, text: string) => void;
  live: () => Live;
  /** The folder holding customers.json, arrivals.json, strays.json, approvals.json, refunds.json and the demo approver secret. */
  fixtures: string;
  /** The approvers list that an approval is checked against. */
  approvers: string;
  /** The contract record, whose history names the older deployments. */
  deployments: string;
  now: () => Date;
  say: (line: string) => void;
}

/** Burns twice on Ethereum Sepolia, one guarded for a customer and one with the guard bypassed, then relays both. */
async function liveArrivals(live: Live, say: (line: string) => void, now: Date): Promise<RecordedArrival[]> {
  const sender = live.sender();
  const { receiver } = live.deployments();
  const paid = planBurn({ chain: CHAIN, amount: '1', receiver: receiver.id, customerId: DEMO_CUSTOMER });
  if (!paid.ok) throw new Error('The guard refused the demo burn.');
  say(`Guard: the burn of 1 USDC for customer ${String(DEMO_CUSTOMER)} is safe to send.`);
  const paidTx = await live.sendBurn(paid.call);
  say(`Burn sent on ${CHAIN}: ${paidTx}`);

  const stray = { ...paid.call, hookData: STRAY_HOOK } as const;
  const refused = checkBurn(
    {
      sourceDomain: CHAINS[CHAIN].domain,
      destinationDomain: stray.destinationDomain,
      mintRecipient: bytes(stray.mintRecipient),
      destinationCaller: bytes(stray.destinationCaller),
      amount: '1',
      sourceDecimals: 6,
      hookData: bytes(stray.hookData),
      network: 'testnet',
    },
    { kind: 'inflowtrace', receiver: receiver.id },
  );
  say(`!!! GUARD BYPASSED FOR THIS DEMO STEP ONLY. The guard says: ${refused.refusals.map((r) => r.code).join(', ') || 'nothing'}.`);
  say('!!! This burn is a deliberate stray, made so the recovery desk has a real one to explain.');
  const strayTx = await live.sendBurn(stray);
  say(`Stray burn sent on ${CHAIN}: ${strayTx}`);

  say('Waiting for Circle to attest both burns, about 15 minutes.');
  const burns = [paidTx, strayTx];
  const attestations = await Promise.all(burns.map((tx) => live.attest(CHAIN, tx)));
  const arrivals: RecordedArrival[] = [];
  for (const [i, attestation] of attestations.entries()) {
    const client = recording(live.receiveClient());
    const delivery = await receiveAttested(client, attestation);
    const received = client.last();
    if (delivery.status !== 'delivered' || !received) throw new Error(`Delivery of burn ${burns[i] ?? ''} did not complete.`);
    say(`Delivered on Stellar: ${received.hash}`);
    arrivals.push({ chain: CHAIN, sender, burnTx: burns[i] ?? '', ...attestation, receiveTx: received.hash, ledgerTime: Math.floor(now.getTime() / 1000), events: received.events });
  }
  return arrivals;
}

export async function runDemo(args: string[], io: DemoIo): Promise<CliResult> {
  let options: { live?: boolean; record?: string; html?: string };
  try {
    options = parse({ args, options: { live: { type: 'boolean' }, record: { type: 'string' }, html: { type: 'string' } } }).values;
  } catch (error) {
    return usageError(error, DEMO_USAGE);
  }
  try {
    const { customers, treasury } = parseCustomers(io.read(`${io.fixtures}/customers.json`));
    const live = options.live === true;
    const arrivals = live ? await liveArrivals(io.live(), io.say, io.now()) : parseArrivals(io.read(`${io.fixtures}/arrivals.json`));
    if (options.record !== undefined) io.write(options.record, JSON.stringify(arrivals, null, 2) + '\n');
    const strays = live ? [] : parseDeposits(io.read(`${io.fixtures}/strays.json`));
    const head = live ? 'Live testnet run.' : 'Replay of a recorded testnet run. The arrivals with a burn and receive hash are real testnet transactions, the deposits marked hand-written are not.';
    const signer = Keypair.fromSecret((JSON.parse(io.read(`${io.fixtures}/demo-approver.secret.json`)) as { secret: string }).secret);
    const approvers = parseApprovers(io.read(io.approvers));
    const refunds = live ? [] : readRefunds(io.read, `${io.fixtures}/refunds.json`);
    const record = parseDeployments(io.read(io.deployments));
    const base = { deposits: [...arrivals.map(depositOf), ...strays], records: arrivals, customers, treasury, approvers, refunds, deployments: treasuriesOf(record), depositFactories: depositFactoriesOf(record) };
    const signed = live ? [] : parseApprovals(io.read(`${io.fixtures}/approvals.json`));
    const approvals = [...demoApprovals(deskItems(base), customers, signer, live ? io.now() : REPLAY_APPROVED_AT), ...refunds.map((r) => r.approval), ...signed];
    const input = { ...base, approvals };
    const items = deskItems(input);
    const intro = [head, note(approvals, signer.publicKey(), executed(items, refunds)), ...POLICY_NOTE.split('\n')];
    if (options.html !== undefined) io.write(options.html, renderPage(items, treasury, intro));
    return { code: 0, out: `${intro[0] ?? ''}\n\n${intro[1] ?? ''}\n\n${POLICY_NOTE}\n\n${tell(input)}\n\n${historyNote(items)}\n${summaryLine(items)}` };
  } catch (error) {
    return { code: 1, out: `demo failed: ${error instanceof Error ? error.message : String(error)}` };
  }
}
