export type SourceChain = 'stellar' | number;

export interface Memo {
  readonly type: 'text' | 'id' | 'hash' | 'return';
  readonly value: string;
}

interface Invoice {
  readonly amount: bigint;
  readonly reference: string;
}

export interface Customer {
  readonly id: bigint;
  readonly label: string;
  readonly knownSenders: readonly string[];
  readonly usualAmounts: readonly bigint[];
  readonly openInvoices: readonly Invoice[];
}

export const SETTLED_KINDS = ['refund', 'credit', 'release', 'payout'] as const;
export type SettledKind = (typeof SETTLED_KINDS)[number];

export const SETTLED_DONE = { refund: 'refunded on chain', credit: 'credited on chain', release: 'released to the customer', payout: 'paid out' } as const;

/** How the treasury settled a stray on chain. A release pays out a credited stray, a payout funds no arrival record held. */
export interface Settled {
  kind: SettledKind;
  /** The settle transaction on Stellar. For a refund it holds the burn. */
  txHash: string;
  /** The customer a credit went to, and a release paid for. */
  customerId?: string;
  /** The settle_credit transaction of a release, which the release replaces in the record. */
  creditTx?: string;
}

/** Where a scanned deposit sits on Stellar. A CCTP arrival also names its message. */
export interface ChainRecord {
  network: 'testnet';
  ledger: number;
  eventId: string;
  /** The burn hash is not in the message, so a file may add it from the source chain. */
  cctp?: { sourceDomain: number; nonce: string; sender: string; /** Bytes of hookData. Older files lack it. */ hookLength?: number; burnTx?: string };
  /** Set once the treasury has refunded or credited the stray. */
  settled?: Settled;
}

/** Amounts are 7-decimal integer units. The asset is "CODE:ISSUER" or a contract id. */
export interface Deposit {
  readonly txHash: string;
  readonly ledgerTime: number;
  readonly sourceChain: SourceChain;
  readonly sender: string;
  readonly amount: bigint;
  readonly asset: string;
  readonly destination: string;
  readonly memo: Memo | null;
  readonly hookCustomerId: bigint | null;
  /** Bytes of hookData, when the CCTP message is known but no chain record is. */
  readonly hookLength?: number;
  /** Only a deposit read from the chain has one. */
  readonly chain?: ChainRecord;
}

/** Every accepted form of the one asset: "CODE:ISSUER" and its contract id. */
export interface Treasury {
  readonly assets: readonly string[];
  readonly minAmount: bigint;
  /** The treasury's own accounts. A transfer from one is the treasury moving its own money, never a stray. */
  readonly ownAccounts?: readonly string[];
}

export const REASONS = {
  NO_MEMO: 'The deposit went to a shared account and carried no memo, so nothing says whose it is.',
  UNKNOWN_MEMO: 'The memo does not match any customer id or invoice reference we issued.',
  MEMO_WRONG_TYPE: 'The memo is not the type we read, so the id inside it was never used to attribute the deposit.',
  UNKNOWN_MUXED_ID: 'The deposit went to a muxed address whose id we never issued.',
  WRONG_ASSET: 'The deposit is not in the asset we accept, so it cannot be credited as it stands.',
  PLAIN_TREASURY_ADDRESS: 'The deposit went to the bare contract address with no customer id attached.',
  HOOK_MALFORMED: 'The cross-chain hook is not an 8-byte customer id, so the receiver sent the deposit to the bare contract address.',
  HOOK_RECIPIENT_INVALID: 'The cross-chain hook named a recipient that is not one of our customers.',
  AMOUNT_DUST: 'The amount is below the minimum we attribute, so it is held for review.',
} as const;

export type Reason = keyof typeof REASONS;

export interface Exception {
  readonly deposit: Deposit;
  readonly reason: Reason;
  readonly explanation: string;
  /** Set when the amount is under the minimum, which the reason may not show when the route is the reason. */
  readonly belowMinimum?: boolean;
}
