import { parseArgs } from 'node:util';
import { encodeMuxedContractAddress } from '@stellar/stellar-sdk';
import { CHAINS, type ChainName } from '../burn/chains.ts';
import { planBurn } from '../burn/plan.ts';
import type { CliResult } from '../result.ts';
import { formatAmount } from '../recovery/format.ts';
import type { Attestation } from '../relayer/attestation.ts';
import { deliver, type DeliverResult, type ReceiveClient } from '../relayer/deliver.ts';
import type { Live } from './live.ts';

const CHAIN_NAMES = Object.keys(CHAINS).join('|');
export const W_USAGE = 'inflowtrace w <customerId>';
export const BURN_USAGE = `inflowtrace burn --chain <${CHAIN_NAMES}> --amount <usdc> --customer <id> [--dry-run]`;
export const RELAY_USAGE = `inflowtrace relay --chain <${CHAIN_NAMES}> <burnTxHash>`;

const ALIASES: Record<string, ChainName> = { 'eth-sepolia': 'ethereum-sepolia' };

function chainOf(name: string | undefined): ChainName {
  const resolved = ALIASES[name ?? ''] ?? name;
  if (resolved !== undefined && resolved in CHAINS) return resolved as ChainName;
  throw new Error(`--chain must be one of ${CHAIN_NAMES}.`);
}

function customerOf(text: string | undefined): bigint {
  if (text === undefined || !/^[0-9]+$/.test(text)) throw new Error('The customer id must be a whole number.');
  return BigInt(text);
}

const usageError = (error: unknown, usage: string): CliResult => ({
  code: 2,
  out: `${error instanceof Error ? error.message : String(error)}\nusage: ${usage}`,
});

export function runW(args: string[], live: Live): CliResult {
  try {
    const { positionals } = parseArgs({ args, allowPositionals: true });
    const id = customerOf(positionals[0]);
    return { code: 0, out: encodeMuxedContractAddress(live.deployments().treasury.id, String(id)) };
  } catch (error) {
    return usageError(error, W_USAGE);
  }
}

export async function runBurn(args: string[], live: Live): Promise<CliResult> {
  try {
    const { values } = parseArgs({
      args,
      options: { chain: { type: 'string' }, amount: { type: 'string' }, customer: { type: 'string' }, 'dry-run': { type: 'boolean' } },
    });
    if (values.amount === undefined) throw new Error('--amount is required.');
    const plan = planBurn({
      chain: chainOf(values.chain),
      amount: values.amount,
      receiver: live.deployments().receiver.id,
      customerId: customerOf(values.customer),
    });
    if (!plan.ok) {
      const refusals = plan.result.refusals.map((r) => `- ${r.code}: ${r.message} Fix: ${r.fix}`);
      return { code: 1, out: ['refused: do not send this burn.', ...refusals].join('\n') };
    }
    const { call } = plan;
    if (values['dry-run']) {
      return { code: 0, out: `ok: the guard accepts this burn. Dry run, nothing sent.\nhookData ${call.hookData} to receiver ${call.mintRecipient}` };
    }
    const hash = await live.sendBurn(call).catch((error: unknown) => error instanceof Error ? error : new Error(String(error)));
    return hash instanceof Error
      ? { code: 1, out: hash.message }
      : { code: 0, out: `burn sent: ${hash}\nnext: inflowtrace relay --chain ${call.chain} ${hash}` };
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
  if (delivery.status === 'failed') return { code: 1, out: `delivery failed: ${delivery.error}` };
  if (delivery.status === 'already-delivered') return { code: 0, out: 'already delivered: this burn was received before and nothing moved again.' };
  const { arrival } = delivery;
  const where = arrival ? `${formatAmount(arrival.amount)} USDC to ${arrival.to}${arrival.toMuxedId === undefined ? ' (no customer id, plain treasury)' : ` (customer ${String(arrival.toMuxedId)})`}` : 'no USDC transfer found in the events';
  return { code: 0, out: `arrived: ${where}\nStellar transaction ${delivery.hash}` };
}

export async function runRelay(args: string[], live: Live): Promise<CliResult> {
  let chain: ChainName;
  let burnTx: string;
  try {
    const { values, positionals } = parseArgs({ args, options: { chain: { type: 'string' } }, allowPositionals: true });
    if (positionals[0] === undefined) throw new Error('The burn transaction hash is required.');
    burnTx = positionals[0];
    chain = chainOf(values.chain);
  } catch (error) {
    return usageError(error, RELAY_USAGE);
  }
  try {
    return describeDelivery(await receiveAttested(live.receiveClient(), await live.attest(chain, burnTx)));
  } catch (error) {
    return { code: 1, out: error instanceof Error ? error.message : String(error) };
  }
}
