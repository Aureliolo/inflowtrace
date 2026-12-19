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

export interface PayLink {
  customerId?: string;
  amount?: string;
}

export function parsePayLink(search: string): PayLink {
  const params = new URLSearchParams(search);
  const customerId = params.get('id')?.trim();
  const amount = params.get('amount')?.trim();
  return { ...(customerId && { customerId }), ...(amount && { amount }) };
}

const AMOUNT = /^[0-9]+(\.[0-9]{1,6})?$/;
const WHOLE_ID = /^[0-9]{1,20}$/;

export const linkIsValid = (link: PayLink, config: WebConfig): boolean => {
  const { customerId, amount } = link;
  const idOk = customerId === undefined || (WHOLE_ID.test(customerId) && (config.deployments.customerIds ?? []).some((id) => BigInt(id) === BigInt(customerId)));
  const amountOk = amount === undefined || (AMOUNT.test(amount) && Number(amount) > 0);
  if (!idOk || !amountOk) return false;
  if (customerId === undefined || amount === undefined) return true;
  return (Object.keys(CHAINS) as ChainName[]).some((chain) => planPayment({ chain, amount, customerId }, config).ok);
};

export const linkFixes = ({ customerId, amount }: PayLink): { customer: boolean; amount: boolean } => ({ customer: customerId !== undefined, amount: amount !== undefined });

export interface AmountView {
  text: string;
  valid: boolean;
  exact?: string;
}

export function amountView(raw: string): AmountView {
  const text = raw.trim();
  if (/^-[0-9]*\.?[0-9]+$/.test(text) || (AMOUNT.test(text) && Number(text) === 0)) return { text: 'Amount must be above zero', valid: false };
  if (!AMOUNT.test(text)) return { text: 'Enter an amount', valid: false };
  const [whole = '0', fraction = ''] = text.split('.');
  const cents = (BigInt(whole) * 1_000_000n + BigInt(fraction.padEnd(6, '0')) + 5000n) / 10_000n;
  const exact = `${BigInt(whole).toLocaleString('en-US')}${fraction ? `.${fraction}` : ''}`;
  const rounded = `${(cents / 100n).toLocaleString('en-US')}.${String(cents % 100n).padStart(2, '0')}`;
  return { text: cents === 0n ? exact : rounded, valid: true, exact };
}

export const customerLabel = (raw: string): string => {
  const id = raw.trim();
  return `Customer ${WHOLE_ID.test(id) ? BigInt(id).toString() : id || 'unknown'}`;
};

export const shortAddress = (address: string): string => `${address.slice(0, 6)}…${address.slice(-4)}`;

export type WalletState = 'missing' | 'unconnected' | 'connected';

export function payBlock(plan: PaymentPlan, wallet: WalletState, paying: boolean): string | undefined {
  if (paying) return 'Payment in progress.';
  if (wallet === 'missing') return 'Install a wallet to pay.';
  if (wallet === 'unconnected') return 'Connect a wallet to pay.';
  return plan.ok ? undefined : 'Fix the payment details to pay.';
}

export function planPayment({ chain, amount, customerId }: PaymentInput, { deployments }: WebConfig): PaymentPlan {
  const refused = (...reasons: string[]): PaymentPlan => ({ ok: false, reasons });
  if (!(chain in CHAINS)) return refused('Pick Ethereum Sepolia or Base Sepolia.');
  if (!WHOLE_ID.test(customerId) || BigInt(customerId) > U64_MAX) return refused('The customer id must be a whole number that fits in 64 bits.');
  const plan = planBurn({
    chain: chain as ChainName,
    amount,
    receiver: deployments.receiver.id,
    customerId: BigInt(customerId),
    issuedCustomerIds: deployments.customerIds?.map(BigInt) ?? [],
  });
  if (plan.ok) return plan;
  return refused(...plan.result.refusals.map((r) => `${r.message} ${r.fix}`));
}

export const chainLabel = (name: ChainName): string => domainLabel(CHAINS[name].domain);

type StepId = 'network' | 'approve' | 'burn' | 'attestation' | 'arrival';

export const NO_WALLET = "No wallet found. Install a browser wallet such as MetaMask or Rabby, then reload. On a phone, open this page in a wallet app's built-in browser.";

export const PAY_NOTE = `<details class="dev"><summary>For developers</summary>
<p id="verdict" class="note" aria-live="polite"></p>
<p class="note">Get test USDC from <a href="https://faucet.circle.com" target="_blank" rel="noreferrer">Circle's faucet</a>. This page does not deliver the attested burn itself. The hosted relayer does, within about 5 minutes on testnet. The progress list shows each step. The burn is not lost.</p>
<p class="note muted">From a terminal, <code>inflowtrace relay</code> delivers an older burn by hand. Any EIP-1193 wallet works.</p></details>`;

const asRecord = (value: unknown): { code?: unknown; name?: unknown; cause?: unknown } => (typeof value === 'object' && value !== null ? value : {});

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

export function payAdvice(error: unknown, t: Tracking): string {
  if (!t.burnTx) return walletAdvice(error, 'Pay');
  const first = walletAdvice(error, 'Pay').replace(/ Press Pay to try again\.$/, '');
  return `${first} The burn was already sent and may still confirm, so do not press Pay again. Open the burn link and watch the arrival step.`;
}

export const failureStep = (t: Tracking): StepId => (!t.networkReady ? 'network' : t.approveTx || t.burnTx ? 'burn' : 'approve');

export interface Tracking {
  chain: ChainName;
  networkReady?: true;
  approveTx?: string;
  burnTx?: string;
  attested?: boolean;
  attestationNote?: string;
  arrivalTx?: string;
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
  payer: string;
  amount: bigint;
  customerId: bigint;
}

const STELLAR_SCALE = 10n;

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
