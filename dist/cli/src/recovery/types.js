export const SETTLED_KINDS = ['refund', 'credit', 'release', 'payout'];
export const SETTLED_DONE = {
    refund: 'refunded on chain',
    credit: 'credited on chain',
    release: 'released',
    payout: 'paid out',
};
export const REASONS = {
    NO_MEMO: 'The deposit went to a shared account and carried no memo, so nothing says whose it is.',
    UNKNOWN_MEMO: 'The memo does not match any customer id or invoice reference we issued.',
    MEMO_WRONG_TYPE: 'The memo is not the type we read, so the id inside it was never used to attribute the deposit.',
    UNKNOWN_MUXED_ID: 'The deposit went to a muxed address whose id we never issued.',
    WRONG_ASSET: 'The deposit is not in the asset we accept, so it cannot be credited as it stands.',
    PLAIN_TREASURY_ADDRESS: 'The deposit went to the bare contract address with no customer id attached.',
    HOOK_MALFORMED: 'The customer ID in the payment is not 8 bytes, so the receiver sent the deposit to the bare contract address.',
    HOOK_RECIPIENT_INVALID: 'The payment named a recipient that is not one of our customers.',
    AMOUNT_DUST: 'The amount is below the minimum we attribute, so it is held for review.',
};
