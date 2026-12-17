import { CHAINS, STELLAR_EXPLORER, type ChainName } from '../burn/chains.ts';
import { planBurn, type BurnCall } from '../burn/plan.ts';
import { chainLabel as domainLabel } from '../recovery/format.ts';
import { attestationUrl, type Clock, realClock } from '../relayer/attestation.ts';
import type { ScannedDeposit } from '../scan/scan.ts';
import type { WebConfig } from './config.ts';

export interface PaymentInput {
  chain: string;
  amount: string;
  customerId: string;
}

export type PaymentPlan = { ok: true; call: BurnCall } | { ok: false; reasons: string[]; hint?: string };

const U64_MAX = 2n ** 64n - 1n;

/** The customer ids the treasury issued, as the pay page lists them. */
export const issuedIds = ({ customerIds = [] }: WebConfig['deployments']): string[] => customerIds;

/** The same burn and the same guard as the burn command. A refused plan carries every reason, and nothing is sent. */
export function planPayment({ chain, amount, customerId }: PaymentInput, { deployments }: WebConfig): PaymentPlan {
  const refused = (...reasons: string[]): PaymentPlan => ({ ok: false, reasons });
  const hinted = (hint: string, ...reasons: string[]): PaymentPlan => ({ ok: false, reasons, hint });
  if (!(chain in CHAINS)) return refused('Pick Ethereum Sepolia or Base Sepolia.');
  if (!/^[0-9]{1,20}$/.test(customerId) || BigInt(customerId) > U64_MAX) return refused('The customer id must be a whole number that fits in 64 bits.');
  const plan = planBurn({
    chain: chain as ChainName,
    amount,
    receiver: deployments.receiver.id,
    customerId: BigInt(customerId),
    issuedCustomerIds: deployments.customerIds?.map(BigInt) ?? [],
  });
  if (plan.ok) return plan;
  const unissued = plan.result.refusals.some((r) => r.code === 'UNKNOWN_CUSTOMER_ID');
  const reasons = plan.result.refusals.map((r) => `${r.message} ${r.fix}`);
  return unissued ? hinted(`Issued ids: ${issuedIds(deployments).join(', ')}.`, ...reasons) : refused(...reasons);
}

/** The chain's name as the desk and README write it. */
export const chainLabel = (name: ChainName): string => domainLabel(CHAINS[name].domain);

type StepId = 'network' | 'approve' | 'burn' | 'attestation' | 'arrival';

export const NO_WALLET = "No wallet found. Install a browser wallet such as MetaMask or Rabby (any EIP-1193 wallet), then reload. On a phone, open this page in a wallet app's built-in browser.";

export const PAY_NOTE = `<p class="note">Get test USDC from <a href="https://faucet.circle.com" target="_blank" rel="noreferrer">Circle's faucet</a>. This page does not deliver the attested burn itself. The hosted relayer does, within about 5 minutes on testnet. The progress list shows each step. The burn is not lost.</p>
<p class="note muted">From a terminal, <code>inflowtrace relay</code> delivers an older burn by hand.</p>`;

const asRecord = (value: unknown): { code?: unknown; name?: unknown; cause?: unknown } => (typeof value === 'object' && value !== null ? value : {});

/** The wallet's refusal or fault as one short sentence, followed by the button that tries again. */
export function walletAdvice(error: unknown, retry: 'Pay' | 'Connect wallet'): string {
  const seen = new Set<unknown>();
  for (let e: unknown = error; typeof e === 'object' && e !== null && !seen.has(e); e = asRecord(e).cause) {
    seen.add(e);
    if (asRecord(e).code === 4001 || asRecord(e).name === 'UserRejectedRequestError') return `The wallet refused the request. Press ${retry} to try again.`;
  }
  const { shortMessage } = error as { shortMessage?: unknown };
  const text = typeof shortMessage === 'string' ? shortMessage : error instanceof Error ? error.message : String(error);
  const first = (text.split('\n')[0] ?? '').trim().replace(/\.+$/, '');
  return `${first || 'The wallet reported an error'}. Press ${retry} to try again.`;
}

/** The advice for a failed payment. Once the burn is sent, pressing Pay again would burn twice. */
export function payAdvice(error: unknown, t: Tracking): string {
  if (!t.burnTx) return walletAdvice(error, 'Pay');
  const first = walletAdvice(error, 'Pay').replace(/ Press Pay to try again\.$/, '');
  return `${first} The burn was already sent and may still confirm, so do not press Pay again. Open the burn link and watch the arrival step.`;
}

/** The step a failure belongs to: the network switch before it succeeds, then the approval until a transaction went out. */
export const failureStep = (t: Tracking): StepId => (!t.networkReady ? 'network' : t.approveTx || t.burnTx ? 'burn' : 'approve');

/** What the page has seen of one payment so far. */
export interface Tracking {
  chain: ChainName;
  /** The wallet is on the source chain. */
  networkReady?: true;
  approveTx?: string;
  burnTx?: string;
  attested?: boolean;
  /** Why the attestation step cannot be shown, for example when Circle's service does not answer the browser. */
  attestationNote?: string;
  arrivalTx?: string;
  /** The hour ended with no arrival: the page does not relay, so the hosted relayer or a relay command must deliver the burn. */
  undelivered?: boolean;
  failed?: { step: StepId; message: string };
}

type StepState = 'waiting' | 'active' | 'done' | 'skipped' | 'failed';

export interface StepView {
  id: StepId;
  label: string;
  state: StepState;
  detail?: string;
  url?: string;
}

/** The four steps in order. The first one not yet finished is the active one, unless a step failed. */
export function stepsOf(t: Tracking): StepView[] {
  const { explorer, domain } = CHAINS[t.chain];
  const chainName = chainLabel(t.chain);
  const steps: StepView[] = [
    ...(t.failed?.step === 'network' ? [{ id: 'network' as const, label: `Switch the wallet to ${chainName}`, state: 'waiting' as const }] : []),
    { id: 'approve', label: `Approve USDC on ${chainName}`, state: t.approveTx ? 'done' : t.burnTx ? 'skipped' : 'waiting', ...(t.approveTx && { url: explorer + t.approveTx }), ...(!t.approveTx && t.burnTx && { detail: 'The allowance already covered this payment.' }) },
    { id: 'burn', label: `Burn on ${chainName}`, state: t.burnTx ? 'done' : 'waiting', ...(t.burnTx && { url: explorer + t.burnTx }) },
    {
      id: 'attestation',
      label: 'Circle attests the burn',
      state: t.attested || t.arrivalTx ? 'done' : t.attestationNote ? 'failed' : 'waiting',
      ...(t.attestationNote && !t.arrivalTx && { detail: t.attestationNote }),
      ...(t.burnTx && { url: attestationUrl(domain, t.burnTx) }),
    },
    {
      id: 'arrival',
      label: 'Arrival on Stellar',
      state: t.arrivalTx ? 'done' : t.undelivered ? 'skipped' : 'waiting',
      ...(t.arrivalTx && { url: STELLAR_EXPLORER + t.arrivalTx }),
      ...(!t.arrivalTx && t.burnTx && { detail: t.undelivered ? `Not delivered yet. The burn is safe on its own, but it is now too old for the hosted relayer. Deliver it by hand: inflowtrace relay --chain ${t.chain} ${t.burnTx}` : `Waiting for the receiver. The hosted relayer delivers it within about 5 minutes on testnet. To deliver an older one by hand, run: inflowtrace relay --chain ${t.chain} ${t.burnTx}` }),
    },
  ];
  let active = !t.failed;
  return steps.map((step) => {
    if (t.failed?.step === step.id) return { ...step, state: 'failed', detail: t.failed.message };
    if (active && step.state === 'waiting') {
      active = false;
      return { ...step, state: 'active' };
    }
    return step;
  });
}

export interface ExpectedArrival {
  sourceDomain: number;
  /** The EVM account that burned. */
  payer: string;
  /** In the burn's own 6 decimals. */
  amount: bigint;
  customerId: bigint;
}

// USDC has 6 decimals on the EVM chains and 7 on Stellar.
const STELLAR_SCALE = 10n;

/** The arrival of this burn: same chain, payer and customer, and no more than the amount burned, since a fee may be taken. */
export function findArrival(deposits: readonly ScannedDeposit[], want: ExpectedArrival): ScannedDeposit | undefined {
  return deposits.find(
    (d) => d.chain.cctp?.sourceDomain === want.sourceDomain && d.chain.cctp.sender.toLowerCase() === want.payer.toLowerCase() && d.hookCustomerId === want.customerId && d.amount > 0n && d.amount <= want.amount * STELLAR_SCALE,
  );
}

export interface PollOptions {
  intervalMs: number;
  timeoutMs: number;
  clock?: Clock;
}

/** Reads until the burn's arrival shows, or gives up at the timeout. A failed read is tried again. */
export async function waitForArrival(read: () => Promise<readonly ScannedDeposit[]>, want: ExpectedArrival, options: PollOptions): Promise<ScannedDeposit | undefined> {
  const clock = options.clock ?? realClock;
  const deadline = clock.now() + options.timeoutMs;
  for (;;) {
    const found = await read().then(
      (deposits) => findArrival(deposits, want),
      () => undefined,
    );
    if (found) return found;
    if (clock.now() + options.intervalMs > deadline) return undefined;
    await clock.sleep(options.intervalMs);
  }
}
