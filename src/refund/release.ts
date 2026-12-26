import { StrKey } from '@stellar/stellar-sdk/base';
import { parseUnits } from 'viem';
import { STELLAR_DECIMALS, STELLAR_EXPLORER } from '../burn/chains.ts';
import { parse, usageError } from '../live/args.ts';
import type { Live } from '../live/live.ts';
import { parseDeposits, readAs } from '../recovery/load.ts';
import { formatExact } from '../recovery/format.ts';
import { messageOf, notStarted, type CliResult } from '../result.ts';
import { plainSettleError, recordedText, sentLine, type Settler } from './stellar.ts';

export const RELEASE_USAGE =
  'inflowtrace release --tx <hash> [--tx <hash> ...] --deposits <file> --to <address> [--deployments <file>]';
export const PAYOUT_USAGE =
  'inflowtrace payout --deposit <hash> --deposits <file> --amount <usdc> --to <address> [--deployments <file>]';

export type ReleaseClient = Pick<Settler, 'releasePaid' | 'releasePaidBatch' | 'releaseUnrecorded'>;

const MAX_BATCH = 50;
const NO_SUCH_FUNCTION = 'Error(WasmVm, MissingValue)';

const isAddress = (text: string): boolean => StrKey.isValidEd25519PublicKey(text) || StrKey.isValidContract(text);
const isHash = (text: string): boolean => /^[0-9a-f]{64}$/i.test(text);

const hashLine = (label: string, hash: string): string => `  ${label}: ${hash} ${STELLAR_EXPLORER}${hash}`;

export async function runRelease(args: string[], read: (path: string) => string, live: Live): Promise<CliResult> {
  let options;
  try {
    options = parse({
      args,
      options: { tx: { type: 'string', multiple: true }, deposits: { type: 'string' }, to: { type: 'string' } },
    });
  } catch (error) {
    return usageError(error, RELEASE_USAGE);
  }
  const { tx: strays, deposits, to } = options.values;
  if (strays === undefined || deposits === undefined || to === undefined)
    return { code: 2, out: `Usage: ${RELEASE_USAGE}` };
  if (!isAddress(to)) return { code: 1, out: `Refused: ${to} is not a Stellar address.` };
  if (strays.length > MAX_BATCH)
    return { code: 1, out: `Refused: at most ${String(MAX_BATCH)} deposits can be released at once.` };
  if (new Set(strays).size !== strays.length) return { code: 1, out: 'Refused: a deposit is named twice.' };
  const lines: string[] = [];
  let signed: string | undefined;
  const onSigned = (hash: string): void => {
    signed = hash;
  };
  try {
    const known = readAs(read, deposits, parseDeposits);
    const found = [];
    for (const stray of strays) {
      const deposit = known.find((d) => d.txHash === stray);
      const cctp = deposit?.chain?.cctp;
      if (deposit === undefined || cctp === undefined)
        return {
          code: 1,
          out: `Refused: ${deposit === undefined ? `no deposit ${stray} in ${deposits}` : 'the deposit has no arrival'}.`,
        };
      found.push({ stray, amount: deposit.amount, domain: cctp.sourceDomain, nonce: cctp.nonce });
    }
    try {
      live.preflight({ evm: false });
    } catch (error) {
      return notStarted(error);
    }
    const client = live.releaseClient();
    if (found.length > 1) {
      try {
        const hash = await client.releasePaidBatch(found, to, onSigned);
        const sum = found.reduce((total, { amount }) => total + amount, 0n);
        return {
          code: 0,
          out: `Released ${formatExact(sum)} USDC of ${String(found.length)} deposits to ${to}.\n${hashLine('Release transaction', hash)}`,
        };
      } catch (error) {
        if (signed !== undefined || !String(error).includes(NO_SUCH_FUNCTION)) throw error;
      }
    }
    for (const { stray, amount, domain, nonce } of found) {
      signed = undefined;
      const hash = await client.releasePaid(domain, nonce, to, onSigned);
      lines.push(
        `Released ${formatExact(amount)} USDC of deposit ${stray} to ${to}.\n${hashLine('Release transaction', hash)}`,
      );
    }
    return { code: 0, out: lines.join('\n') };
  } catch (error) {
    const failure = `Release failed: ${plainSettleError(error)}\n${sentLine(signed, error)}`;
    return { code: 1, out: [...lines, failure].join('\n') };
  }
}

export async function runPayout(args: string[], read: (path: string) => string, live: Live): Promise<CliResult> {
  let options;
  try {
    options = parse({
      args,
      options: {
        deposit: { type: 'string' },
        deposits: { type: 'string' },
        amount: { type: 'string' },
        to: { type: 'string' },
      },
    });
  } catch (error) {
    return usageError(error, PAYOUT_USAGE);
  }
  const { deposit, deposits, amount, to } = options.values;
  if (deposit === undefined || deposits === undefined || amount === undefined || to === undefined)
    return { code: 2, out: `Usage: ${PAYOUT_USAGE}` };
  if (!isHash(deposit)) return { code: 1, out: 'Refused: the deposit must be a transaction hash of 64 hex digits.' };
  if (!isAddress(to)) return { code: 1, out: `Refused: ${to} is not a Stellar address.` };
  if (!/^[0-9]+(\.[0-9]{1,7})?$/.test(amount) || parseUnits(amount, STELLAR_DECIMALS) === 0n)
    return { code: 1, out: 'Refused: the amount must be more than zero, in whole USDC with up to 7 decimals.' };
  const units = parseUnits(amount, STELLAR_DECIMALS);
  let found;
  try {
    found = readAs(read, deposits, parseDeposits).find((d) => d.txHash.toLowerCase() === deposit.toLowerCase());
  } catch (error) {
    return { code: 1, out: `Refused: ${messageOf(error)}` };
  }
  if (found === undefined) return { code: 1, out: `Refused: no deposit ${deposit} in ${deposits}.` };
  if (found.chain?.cctp !== undefined)
    return { code: 1, out: 'Refused: the deposit has a CCTP arrival, so release or refund it instead.' };
  if (found.chain?.settled !== undefined)
    return { code: 1, out: `Refused: the deposit was already settled (${found.chain.settled.kind}).` };
  if (units > found.amount)
    return { code: 1, out: `Refused: the amount is more than the deposit of ${formatExact(found.amount)} USDC.` };
  try {
    live.preflight({ evm: false });
  } catch (error) {
    return notStarted(error);
  }
  let signed: string | undefined;
  try {
    const { hash, settled } = await live.releaseClient().releaseUnrecorded(units, to, deposit.toLowerCase(), (h) => {
      signed = h;
    });
    if (!settled) return { code: 0, out: recordedText('Payout transaction', hash, 'runs this same command') };
    return {
      code: 0,
      out: `Paid out ${amount} USDC for deposit ${deposit} to ${to}.\n${hashLine('Payout transaction', hash)}`,
    };
  } catch (error) {
    return { code: 1, out: `Payout failed: ${plainSettleError(error)}\n${sentLine(signed, error)}` };
  }
}
