import { StrKey } from '@stellar/stellar-sdk/base';
import { netLedger } from './horizon.ts';
import { checkSendBack as check, type SendBack } from './send-back.ts';
import { readerOf, type CheckOptions } from './withdrawal.ts';

export type { Payment } from './horizon.ts';
export type { Owner } from './owner.ts';
export type { SendBack } from './send-back.ts';
export { checkWithdrawal } from './withdrawal.ts';
export type { CheckOptions, Withdrawal, WithdrawalCode, WithdrawalResult } from './withdrawal.ts';

export async function checkSendBack(
  { account, hash }: { account: string; hash: string },
  options: CheckOptions = {},
): Promise<SendBack> {
  if (!StrKey.isValidEd25519PublicKey(account)) throw new TypeError('The account must be a Stellar G address.');
  if (!/^[0-9a-f]{64}$/i.test(hash)) throw new TypeError('The hash must be a 64 character transaction hash.');
  const reader = readerOf(options.network);
  const { ledger, io } = netLedger(reader, options);
  return check(ledger, io, reader, account, hash.toLowerCase());
}
