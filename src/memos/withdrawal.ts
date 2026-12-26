import { StrKey } from '@stellar/stellar-sdk/base';
import { parseUnits } from 'viem';
import { STELLAR_DECIMALS, U64_MAX } from '../cctp.ts';
import { accountOf, type Network as NetworkName } from '../guard/check.ts';
import { formatUsdc } from '../recovery/usdc.ts';
import { asksForMemo, listingOf, netLedger, NETWORKS, usdcLine, type NetIo } from './horizon.ts';
import { printable } from './owner.ts';

export interface Withdrawal {
  address: string;
  memo?: string | undefined;
  memoType?: 'text' | 'id' | undefined;
  asset?: 'USDC' | 'XLM' | undefined;
  amount?: string | undefined;
}

export interface CheckOptions extends NetIo {
  network?: NetworkName;
}

export type WithdrawalCode =
  | 'BAD_ADDRESS'
  | 'CONTRACT_ADDRESS'
  | 'BAD_MEMO'
  | 'MEMO_WITH_MUXED_ADDRESS'
  | 'MEMO_REQUIRED'
  | 'ACCOUNT_MISSING'
  | 'TRUSTLINE_MISSING'
  | 'TRUSTLINE_NOT_AUTHORIZED'
  | 'TRUSTLINE_LIMIT_TOO_LOW';

interface Finding<C extends string> {
  code: C;
  text: string;
}

export interface WithdrawalResult {
  ok: boolean;
  refusals: Finding<WithdrawalCode>[];
  warnings: Finding<'EXCHANGE_WITHOUT_MEMO_TAG'>[];
}

const AMOUNT = /^\d+(?:\.\d{1,7})?$/;
const MEMO_BYTES = 28;

export const readerOf = (network: NetworkName | undefined) =>
  network === 'testnet' ? NETWORKS.testnet : NETWORKS.public;

export function paymentOf(asset = 'USDC', amount?: string): 'USDC' | 'XLM' {
  if (asset !== 'USDC' && asset !== 'XLM') throw new TypeError('The asset must be USDC or XLM.');
  if (amount !== undefined && !AMOUNT.test(amount))
    throw new TypeError('The amount must be a plain decimal number with at most 7 decimals, such as 12.5.');
  return asset;
}

function memoProblem(memo: string, type: Withdrawal['memoType']): string | undefined {
  if (type === 'id') {
    if (/^\d+$/.test(memo) && BigInt(memo) <= U64_MAX) return undefined;
    return `A memo of type id is a whole number from 0 to ${String(U64_MAX)}. Ask the recipient for the memo again.`;
  }
  if (new TextEncoder().encode(memo).length <= MEMO_BYTES) return undefined;
  return `A text memo holds at most ${String(MEMO_BYTES)} bytes. Ask the recipient for the memo again.`;
}

const result = (
  refusals: WithdrawalResult['refusals'],
  warnings: WithdrawalResult['warnings'] = [],
): WithdrawalResult => ({ ok: refusals.length === 0, refusals, warnings });

const contractText = (kind: string): string =>
  `This is ${kind}. A payment cannot reach it and nothing about it was checked. Ask the recipient for a G or M address.`;

export async function checkWithdrawal(withdrawal: Withdrawal, options: CheckOptions = {}): Promise<WithdrawalResult> {
  const { address, amount, memoType } = withdrawal;
  const asset = paymentOf(withdrawal.asset, amount);
  const memo = withdrawal.memo === '' ? undefined : withdrawal.memo;
  if (StrKey.isValidContract(address))
    return result([{ code: 'CONTRACT_ADDRESS', text: contractText('a contract address (C)') }]);
  if (StrKey.isValidMuxedContract(address))
    return result([{ code: 'CONTRACT_ADDRESS', text: contractText('a muxed contract address (W)') }]);
  const muxed = StrKey.isValidMed25519PublicKey(address);
  if (!muxed && !StrKey.isValidEd25519PublicKey(address))
    return result([
      { code: 'BAD_ADDRESS', text: 'This is not a Stellar address. Check it for typos and a correct checksum.' },
    ]);

  const refusals: WithdrawalResult['refusals'] = [];
  const refuse = (code: WithdrawalCode, text: string): void => {
    refusals.push({ code, text });
  };
  if (memo !== undefined) {
    if (muxed)
      refuse(
        'MEMO_WITH_MUXED_ADDRESS',
        'The M address already carries a customer number, and a memo was given too. Send without the memo, or ask the recipient which one is right.',
      );
    const problem = memoProblem(memo, memoType);
    if (problem !== undefined) refuse('BAD_MEMO', problem);
  }

  const reader = readerOf(options.network);
  const { ledger, io } = netLedger(reader, options);
  const id = accountOf(address);
  const name = 'passphrase' in reader ? 'testnet' : 'mainnet';
  const record = await ledger.account(id);
  if (record === undefined) {
    refuse('ACCOUNT_MISSING', `The account ${id} does not exist on ${name}, so a payment to it fails.`);
    return result(refusals);
  }
  if (asset === 'USDC') {
    const line = usdcLine(record, reader);
    if (line === undefined)
      refuse('TRUSTLINE_MISSING', "The account has no trustline to Circle's USDC, so it cannot receive it.");
    else if (!line.authorized)
      refuse('TRUSTLINE_NOT_AUTHORIZED', "The account's USDC trustline is not authorized, so it cannot receive it.");
    else if (amount !== undefined && parseUnits(amount, STELLAR_DECIMALS) > line.room)
      refuse(
        'TRUSTLINE_LIMIT_TOO_LOW',
        `The account can take only ${formatUsdc(line.room)} more USDC under its trustline limit.`,
      );
  }
  const listing = 'directory' in reader ? await listingOf(io.fetch, reader.directory, id) : undefined;
  const warnings: WithdrawalResult['warnings'] = [];
  if (memo === undefined && !muxed) {
    const tags = listing?.tags ?? [];
    const listed = listing ? printable(listing.name) : '';
    if (asksForMemo(record))
      refuse('MEMO_REQUIRED', 'The account asks for a memo and none was given. Ask the recipient for it.');
    else if (tags.includes('memo-required'))
      refuse(
        'MEMO_REQUIRED',
        `StellarExpert lists the address as ${listed}, which needs a memo, and none was given. Ask the recipient for it.`,
      );
    else if (tags.includes('exchange'))
      warnings.push({
        code: 'EXCHANGE_WITHOUT_MEMO_TAG',
        text: `StellarExpert lists the address as ${listed}, an exchange. Exchanges often need a memo. Ask the recipient whether theirs does.`,
      });
  }
  return result(refusals, warnings);
}
