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

export type PaymentPlan = { ok: true; call: BurnCall } | { ok: false; reasons: string[] };

const U64_MAX = 2n ** 64n - 1n;

/** The customer ids the treasury issued, as the pay page lists them. */
export const issuedIds = ({ customerIds = [] }: WebConfig['deployments']): string[] => customerIds;

/** The same burn and the same guard as the burn command. A refused plan carries every reason, and nothing is sent. */
export function planPayment({ chain, amount, customerId }: PaymentInput, { deployments }: WebConfig): PaymentPlan {
  const refused = (...reasons: string[]): PaymentPlan => ({ ok: false, reasons });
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
  return refused(...plan.result.refusals.map((r) => `${r.message} ${r.fix}`), ...(unissued ? [`Issued ids: ${issuedIds(deployments).join(', ')}.`] : []));
}

/** The chain's name as the desk and README write it. */
export const chainLabel = (name: ChainName): string => domainLabel(CHAINS[name].domain);

type StepId = 'approve' | 'burn' | 'attestation' | 'arrival';

/** What the page has seen of one payment so far. */
export interface Tracking {
  chain: ChainName;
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
