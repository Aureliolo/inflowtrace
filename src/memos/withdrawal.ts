import { StrKey } from '@stellar/stellar-sdk/base';
import { formatUnits, parseUnits } from 'viem';
import { STELLAR_DECIMALS, U64_MAX } from '../cctp.ts';
import { accountOf, type Network as NetworkName } from '../guard/check.ts';
import { formatUsdc, UNIT } from '../recovery/usdc.ts';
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
  | 'LISTED_AS_UNSAFE'
  | 'POOLED_WITHOUT_MEMO'
  | 'BAD_MEMO'
  | 'MEMO_WITH_MUXED_ADDRESS'
  | 'MEMO_REQUIRED'
  | 'ACCOUNT_MISSING'
  | 'ISSUER_ADDRESS'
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
  warnings: Finding<'MUXED_ADDRESS_MAY_BE_UNSUPPORTED' | 'NEW_ACCOUNT' | 'ISSUER_ADDRESS'>[];
  listedAs?: string;
}

const AMOUNT = /^\d+(?:\.\d{1,7})?$/;
const MAX_STROOPS = 2n ** 63n - 1n;
const MEMO_BYTES = 28;
const UNSAFE_TAGS = ['malicious', 'unsafe'];
const POOLED_TAGS = ['exchange', 'custodian', 'anchor', 'wallet'];

export const readerOf = (network: NetworkName | undefined) =>
  network === 'testnet' ? NETWORKS.testnet : NETWORKS.public;

export const isBlankMemo = (memo: string): boolean => !/[^\s\p{C}]/u.test(memo);

export function paymentOf(asset = 'USDC', amount?: string): 'USDC' | 'XLM' {
  if (asset !== 'USDC' && asset !== 'XLM') throw new TypeError('The asset must be USDC or XLM.');
  if (amount !== undefined && typeof amount !== 'string')
    throw new TypeError('The amount must be a string, such as "12.5".');
  if (amount !== undefined && !AMOUNT.test(amount))
    throw new TypeError('The amount must be a plain decimal number with at most 7 decimals, such as 12.5.');
  if (amount !== undefined && !/[1-9]/.test(amount)) throw new TypeError('The amount must be above zero.');
  if (amount !== undefined && parseUnits(amount, STELLAR_DECIMALS) > MAX_STROOPS)
    throw new TypeError(`The amount must be at most ${formatUnits(MAX_STROOPS, STELLAR_DECIMALS)}.`);
  return asset;
}

function memoOf({ memo, memoType }: { memo?: unknown; memoType?: unknown }): string | undefined {
  if ((memoType ?? 'text') !== 'text' && memoType !== 'id') throw new TypeError('The memoType must be text or id.');
  if (memo === undefined || memo === null) return undefined;
  if (typeof memo !== 'string') throw new TypeError('The memo must be a string.');
  return isBlankMemo(memo) ? undefined : memo;
}

function memoProblem(memo: string, type: Withdrawal['memoType']): string | undefined {
  if (/[\p{Cc}\p{Cf}]/u.test(memo.replace(/^[\t\n\r]+|[\t\n\r]+$/g, '')))
    return 'The memo holds an invisible character. Type it again.';
  if (type === 'id') {
    if (/^\d+$/.test(memo) && BigInt(memo) <= U64_MAX) return undefined;
    return `A memo of type id is a whole number from 0 to ${String(U64_MAX)}. Ask the recipient for the memo again.`;
  }
  if (memo !== memo.trim())
    return 'The memo has a space or a line break at its start or end. Remove it, or ask the recipient for the memo again.';
  if (new TextEncoder().encode(memo).length <= MEMO_BYTES) return undefined;
  return `A text memo holds at most ${String(MEMO_BYTES)} bytes. Ask the recipient for the memo again.`;
}

const result = (
  refusals: WithdrawalResult['refusals'],
  warnings: WithdrawalResult['warnings'] = [],
  listedAs?: string,
): WithdrawalResult => ({
  ok: refusals.length === 0,
  refusals,
  warnings,
  ...(listedAs === undefined ? {} : { listedAs }),
});

function addressProblem(address: string): string {
  if (/^[^\P{C}\t\n\r]|[^\P{C}\t\n\r]$/u.test(address))
    return 'The address has an invisible character at its start or end. Remove it.';
  if (/^\s|\s$/u.test(address)) return 'The address has a space or a line break at its start or end. Remove it.';
  return 'This is not a Stellar address. Check it for typos and a correct checksum.';
}

const contractText = (kind: string): string =>
  `This is ${kind}. A payment operation cannot reach a contract. Only a token contract transfer can, and this check does not cover such a transfer. Ask the recipient for a G or M address.`;

export async function checkWithdrawal(withdrawal: Withdrawal, options: CheckOptions = {}): Promise<WithdrawalResult> {
  const { address, amount, memoType } = withdrawal;
  if (typeof address !== 'string') throw new TypeError('The address must be a string, a G or M address.');
  if (!([undefined, 'testnet', 'mainnet'] as unknown[]).includes(options.network))
    throw new TypeError('The network must be testnet or mainnet.');
  const asset = paymentOf(withdrawal.asset, amount);
  const memo = memoOf(withdrawal);
  if (StrKey.isValidContract(address))
    return result([{ code: 'CONTRACT_ADDRESS', text: contractText('a contract address (C)') }]);
  if (StrKey.isValidMuxedContract(address))
    return result([{ code: 'CONTRACT_ADDRESS', text: contractText('a muxed contract address (W)') }]);
  const muxed = StrKey.isValidMed25519PublicKey(address);
  if (!muxed && !StrKey.isValidEd25519PublicKey(address))
    return result([{ code: 'BAD_ADDRESS', text: addressProblem(address) }]);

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
  const listing = 'directory' in reader ? await listingOf(io.fetch, reader.directory, id) : undefined;
  const tags = listing?.tags ?? [];
  const listed = listing ? printable(listing.name) : undefined;
  if (tags.some((tag) => UNSAFE_TAGS.includes(tag)))
    refuse(
      'LISTED_AS_UNSAFE',
      `StellarExpert lists the address as ${String(listed)} and marks it unsafe. Do not send to it.`,
    );
  const warnings: WithdrawalResult['warnings'] = [];
  const toIssuer = id === reader.usdcIssuer;
  const toUsdcIssuer = toIssuer && asset === 'USDC';
  if (memo === undefined && !muxed && !toUsdcIssuer) {
    if (record !== undefined && asksForMemo(record))
      refuse('MEMO_REQUIRED', 'The account asks for a memo and none was given. Ask the recipient for it.');
    else if (tags.includes('memo-required'))
      refuse(
        'MEMO_REQUIRED',
        `StellarExpert lists the address as ${String(listed)}, which needs a memo, and none was given. Ask the recipient for it.`,
      );
    else if (tags.some((tag) => POOLED_TAGS.includes(tag)))
      refuse(
        'POOLED_WITHOUT_MEMO',
        `StellarExpert lists the address as ${String(listed)}, an account that may hold money for many people, and no memo was given. Ask the recipient for it.`,
      );
  }
  if (record === undefined) {
    const missing = `The account ${id} does not exist yet on ${name}`;
    const opening = 'a create account operation of at least 1 XLM';
    if (asset === 'XLM' && muxed)
      refuse(
        'ACCOUNT_MISSING',
        `${missing}. A create account operation cannot carry the customer number in an M address, so do not send.`,
      );
    else if (asset === 'XLM' && (amount === undefined || parseUnits(amount, STELLAR_DECIMALS) >= UNIT))
      warnings.push({
        code: 'NEW_ACCOUNT',
        text: `${missing}. A plain payment to it fails. XLM opens it only through ${opening}.`,
      });
    else if (asset === 'XLM')
      refuse('ACCOUNT_MISSING', `${missing}, so a payment to it fails. Opening it takes ${opening}.`);
    else refuse('ACCOUNT_MISSING', `The account ${id} does not exist on ${name}, so a payment to it fails.`);
    return result(refusals, warnings, listed);
  }
  if (toUsdcIssuer)
    refuse('ISSUER_ADDRESS', `This account issues Circle's USDC on ${name}. USDC sent to its issuer is destroyed.`);
  else if (asset === 'USDC') {
    const line = usdcLine(record, reader);
    if (line === undefined)
      refuse('TRUSTLINE_MISSING', `The account has no trustline to Circle's USDC on ${name}, so it cannot receive it.`);
    else if (!line.authorized)
      refuse(
        'TRUSTLINE_NOT_AUTHORIZED',
        `The account's USDC trustline on ${name} is not authorized, so it cannot receive it.`,
      );
    else if (line.room <= 0n || (amount !== undefined && parseUnits(amount, STELLAR_DECIMALS) > line.room))
      refuse(
        'TRUSTLINE_LIMIT_TOO_LOW',
        `The account can take only ${formatUsdc(line.room > 0n ? line.room : 0n)} more USDC under its trustline limit on ${name}.`,
      );
  }
  if (toIssuer && asset === 'XLM')
    warnings.push({
      code: 'ISSUER_ADDRESS',
      text: `This account issues Circle's USDC on ${name}. It is not a customer's deposit address.`,
    });
  const needsMemo = asksForMemo(record) || tags.includes('memo-required');
  if (muxed && (needsMemo || tags.some((tag) => POOLED_TAGS.includes(tag))))
    warnings.push({
      code: 'MUXED_ADDRESS_MAY_BE_UNSUPPORTED',
      text: 'The recipient may not support M addresses. Ask the recipient before you send.',
    });
  return result(refusals, warnings, listed);
}
