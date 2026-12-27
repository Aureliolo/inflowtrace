import {
  Account,
  Asset,
  Claimant,
  Memo,
  Networks,
  Operation,
  TransactionBuilder,
  type Transaction,
  type xdr,
} from '@stellar/stellar-sdk/base';

const FEE_STROOPS = '10000';
const VALID_SECONDS = 60;
const AMOUNT = '5.0000000';

function single(source: string, sequence: string, now: Date, operation: xdr.Operation, memo: Memo = Memo.none()) {
  return new TransactionBuilder(new Account(source, sequence), {
    fee: FEE_STROOPS,
    networkPassphrase: Networks.TESTNET,
    timebounds: { minTime: 0, maxTime: Math.floor(now.getTime() / 1000) + VALID_SECONDS },
  })
    .addOperation(operation)
    .addMemo(memo)
    .build();
}

export const strayPayment = (sender: string, sequence: string, business: string, now: Date): Transaction =>
  single(sender, sequence, now, Operation.payment({ destination: business, asset: Asset.native(), amount: AMOUNT }));

export const refundOffer = (
  business: string,
  sequence: string,
  deposit: { sender: string; hash: string },
  now: Date,
): Transaction =>
  single(
    business,
    sequence,
    now,
    Operation.createClaimableBalance({
      asset: Asset.native(),
      amount: AMOUNT,
      claimants: [new Claimant(deposit.sender), new Claimant(business)],
    }),
    Memo.return(deposit.hash),
  );

export const claimOffer = (claimer: string, sequence: string, balanceId: string, now: Date): Transaction =>
  single(claimer, sequence, now, Operation.claimClaimableBalance({ balanceId }));

export const balanceIdOf = (offer: Transaction): string => offer.getClaimableBalanceId(0);
