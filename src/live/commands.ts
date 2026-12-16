import { CHAINS, USDC_DECIMALS, type ChainName } from '../burn/chains.ts';
import { grossUp, type FastBurnAmounts } from '../burn/fee.ts';
import { planBurn } from '../burn/plan.ts';
import { formatUnits, parseUnits } from 'viem';
import { notStarted, type CliResult } from '../result.ts';
import { parseCustomers } from '../recovery/load.ts';
import { formatAmount } from '../recovery/format.ts';
import type { Attestation } from '../relayer/attestation.ts';
import { deliver, type DeliverResult, type ReceiveClient } from '../relayer/deliver.ts';
import { customerOf, parse, usageError } from './args.ts';
import type { Live } from './live.ts';

const CHAIN_NAMES = Object.keys(CHAINS).join('|');
export const BURN_USAGE = `inflowtrace burn [--deployments <file>] --chain <${CHAIN_NAMES}> --amount <usdc> --customer <id> [--customers <customers.json> | --any-customer] [--fast] [--allow-dust] [--dry-run]`;
export const RELAY_USAGE = `inflowtrace relay [--deployments <file>] --chain <${CHAIN_NAMES}> <burnTxHash>`;

const ALIASES: Record<string, ChainName> = { 'eth-sepolia': 'ethereum-sepolia' };

export function chainOf(name: string | undefined): ChainName {
  const resolved = ALIASES[name ?? ''] ?? name;
  if (resolved !== undefined && resolved in CHAINS) return resolved as ChainName;
  throw new Error(`The chain must be one of ${CHAIN_NAMES}.`);
}

const UNKNOWN_CUSTOMERS = 'Refused: the guard cannot tell whether this customer id was issued. Pass --customers <customers.json>, record customerIds in the deployment record, or pass --any-customer to send for any id (unsafe: the deposit may arrive unattributed).';

const refusedText = (refusals: { code: string; message: string; fix: string }[]): string =>
  ['Refused: do not send this burn.', ...refusals.map((r) => `- ${r.code}: ${r.message} Fix: ${r.fix}`)].join('\n');

export async function runBurn(args: string[], live: Live, readFile: (path: string) => string): Promise<CliResult> {
  try {
    const { values } = parse({
      args,
      options: {
        chain: { type: 'string' },
        amount: { type: 'string' },
        customer: { type: 'string' },
        customers: { type: 'string' },
        'any-customer': { type: 'boolean' },
        'dry-run': { type: 'boolean' },
        fast: { type: 'boolean' },
        'allow-dust': { type: 'boolean' },
      },
    });
    if (values.amount === undefined) throw new Error('The amount is required.');
    const deployments = live.deployments();
    const fromFile = (path: string): bigint[] => parseCustomers(readFile(path)).customers.map((c) => c.id);
    const issuedCustomerIds = values['any-customer'] ? undefined : values.customers === undefined ? deployments.customerIds?.map(BigInt) : fromFile(values.customers);
    const chain = chainOf(values.chain);
    let fast: FastBurnAmounts | undefined;
    const request = { chain, receiver: deployments.receiver.id, customerId: customerOf(values.customer), ...(issuedCustomerIds && { issuedCustomerIds }), ...(values['allow-dust'] && { allowDust: true }) };
    if (values.fast) {
      // Rounding to micro-USDC would hide an amount the guard refuses, so judge the amount as typed first.
      const typed = planBurn({ ...request, amount: values.amount });
      if (!typed.ok) return { code: 1, out: refusedText(typed.result.refusals) };
      try {
        const want = parseUnits(values.amount, USDC_DECIMALS);
        fast = grossUp(want, await live.fastFeeBps(chain));
      } catch (error) {
        return { code: 1, out: error instanceof Error ? error.message : String(error) };
      }
    }
    const plan = planBurn({
      ...request,
      amount: fast ? formatUnits(fast.amount, USDC_DECIMALS) : values.amount,
      ...(fast && { fast: true, maxFee: fast.maxFee }),
    });
    if (!plan.ok) return { code: 1, out: refusedText(plan.result.refusals) };
    if (issuedCustomerIds === undefined && !values['any-customer']) return { code: 1, out: UNKNOWN_CUSTOMERS };
    const { call } = plan;
    const speed = fast ? `Fast transfer: burning ${formatUnits(call.amount, USDC_DECIMALS)} USDC with a fee limit of ${formatUnits(call.maxFee, USDC_DECIMALS)} so at least ${values.amount} arrives.\n` : '';
    const unsafe = issuedCustomerIds === undefined ? '!!! UNSAFE: --any-customer skips the issued-customer check.\n' : '';
    const dust = values['allow-dust'] ? '!!! UNSAFE: --allow-dust skips the minimum amount, so the deposit will be held for review.\n' : '';
    const notes = speed + unsafe + dust;
    if (values['dry-run']) {
      return { code: 0, out: `${notes}Ok: the guard accepts this burn. Dry run, nothing sent.\nhookData ${call.hookData} to receiver ${call.mintRecipient}` };
    }
    const hash = await live.sendBurn(call).catch((error: unknown) => error instanceof Error ? error : new Error(String(error)));
    return hash instanceof Error
      ? { code: 1, out: hash.message }
      : { code: 0, out: `${notes}Burn sent: ${hash}\nNext: inflowtrace relay --chain ${call.chain} ${hash}` };
  } catch (error) {
    return usageError(error, BURN_USAGE);
  }
}

const bytes = (hex: string): Uint8Array => Uint8Array.from(Buffer.from(hex.replace(/^0x/, ''), 'hex'));

/** Delivering twice reports already-delivered and moves nothing. */
export function receiveAttested(client: ReceiveClient, attestation: Attestation): Promise<DeliverResult> {
  return deliver(client, bytes(attestation.message), bytes(attestation.attestation));
}

function describeDelivery(delivery: DeliverResult): CliResult {
  if (delivery.status === 'failed') return { code: 1, out: `Delivery failed: ${delivery.error}` };
  if (delivery.status === 'already-delivered') return { code: 0, out: 'Already delivered: this burn was received before and nothing moved again.' };
  const { arrival } = delivery;
  const where = arrival ? `${formatAmount(arrival.amount)} USDC to ${arrival.to}${arrival.toMuxedId === undefined ? ' (no customer id, plain treasury)' : ` (customer ${String(arrival.toMuxedId)})`}` : 'no USDC transfer found in the events';
  return { code: 0, out: `Arrived: ${where}\nStellar transaction ${delivery.hash}` };
}

export async function runRelay(args: string[], live: Live): Promise<CliResult> {
  let chain: ChainName;
  let burnTx: string;
  try {
    const { values, positionals } = parse({ args, options: { chain: { type: 'string' } }, allowPositionals: true });
    if (positionals[0] === undefined) throw new Error('The burn transaction hash is required.');
    if (!/^0x[0-9a-fA-F]{64}$/.test(positionals[0])) throw new Error('The burn transaction hash must be 0x followed by 64 hex digits.');
    burnTx = positionals[0];
    chain = chainOf(values.chain);
  } catch (error) {
    return usageError(error, RELAY_USAGE);
  }
  try {
    live.preflight({ evm: false });
  } catch (error) {
    return notStarted(error);
  }
  try {
    return describeDelivery(await receiveAttested(live.receiveClient(), await live.attest(chain, burnTx)));
  } catch (error) {
    return { code: 1, out: error instanceof Error ? error.message : String(error) };
  }
}
