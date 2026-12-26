import { StrKey } from '@stellar/stellar-sdk/base';
import { netLedger } from "./horizon.js";
import { checkSendBack as check } from "./send-back.js";
import { readerOf } from "./withdrawal.js";
export { checkWithdrawal } from "./withdrawal.js";
export async function checkSendBack({ account, hash }, options = {}) {
    if (!StrKey.isValidEd25519PublicKey(account))
        throw new TypeError('The account must be a Stellar G address.');
    if (!/^[0-9a-f]{64}$/i.test(hash))
        throw new TypeError('The hash must be a 64 character transaction hash.');
    const reader = readerOf(options.network);
    const { ledger, io } = netLedger(reader, options);
    return check(ledger, io, reader, account, hash.toLowerCase());
}
