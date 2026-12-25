export type SourceChain = 'stellar' | number;

export interface Memo {
  readonly type: 'text' | 'id' | 'hash' | 'return';
  readonly value: string;
}

export interface Invoice {
  readonly amount: bigint;
  readonly reference: string;
  readonly recurring?: true;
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

export const SETTLED_DONE = {
  refund: 'refunded on chain',
  credit: 'credited on chain',
  release: 'released',
  payout: 'paid out',
} as const;

export interface Settled {
  kind: SettledKind;
  txHash: string;
  customerId?: string;
  creditTx?: string;
  creditAt?: number;
  approver?: string;
  firstApprover?: string;
  postQuantum?: true;
  to?: string;
  at?: number;
  amount?: bigint;
}

// A Stellar address, or the hex key id of a post-quantum key.
export interface ApproverKey {
  kind: 'stellar' | 'pq';
  id: string;
}

export type RecordedChoice =
  | { kind: 'refund'; burner: string }
  | { kind: 'credit'; customerId: string }
  | { kind: 'payout'; amount: bigint; to: string };

export interface RecordedDecision {
  approver: ApproverKey;
  choice: RecordedChoice;
  ledger: number;
  at?: number;
  began?: number;
}

export interface ChainRecord {
  network: 'testnet';
  ledger: number;
  eventId: string;
  unread?: true;
  cctp?: {
    sourceDomain: number;
    nonce: string;
    sender: string;
    hookLength?: number;
    burnTx?: string;
    deliveredBy?: string;
  };
  settled?: Settled;
}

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
  readonly hookLength?: number;
  readonly fee?: bigint;
  readonly chain?: ChainRecord;
  // Present only while the deposit waits for a second approver.
  readonly decisions?: readonly RecordedDecision[];
  readonly approvalsUnread?: true;
}

export interface Treasury {
  readonly assets: readonly string[];
  readonly minAmount: bigint;
  readonly ownAccounts?: readonly string[];
}

export const REASONS = {
  NO_MEMO: 'The deposit went to a shared account and carried no memo, so nothing says whose it is.',
  UNKNOWN_MEMO: 'The memo does not match any customer id or invoice reference we issued.',
  MEMO_WRONG_TYPE: 'The memo is not the type we read, so the id inside it was never used to attribute the deposit.',
  UNKNOWN_MUXED_ID: 'The deposit went to a muxed address whose id we never issued.',
  WRONG_ASSET: 'The deposit is not in the asset we accept, so it cannot be credited as it stands.',
  PLAIN_TREASURY_ADDRESS: 'The deposit went to the bare contract address with no customer id attached.',
  HOOK_MALFORMED:
    'The customer ID in the payment is not 8 bytes, so the receiver sent the deposit to the bare contract address.',
  HOOK_RECIPIENT_INVALID: 'The payment named a recipient that is not one of our customers.',
  AMOUNT_DUST: 'The amount is below the minimum we attribute, so it is held for review.',
} as const;

export type Reason = keyof typeof REASONS;

export interface Exception {
  readonly deposit: Deposit;
  readonly reason: Reason;
  readonly explanation: string;
  readonly belowMinimum?: boolean;
}
