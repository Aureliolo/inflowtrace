import { Networks } from '@stellar/stellar-sdk/base';
export type GetFetch = (url: string, init: {
    method: 'GET';
    headers: Record<string, string>;
}) => Promise<{
    ok: boolean;
    status: number;
    json(): Promise<unknown>;
}>;
export interface HorizonIo {
    fetch: GetFetch;
    now: () => Date;
    sleep: (ms: number) => Promise<void>;
    say: (line: string) => void;
}
export interface NetIo {
    fetch?: GetFetch;
    sleep?: (ms: number) => Promise<void>;
}
export interface Listing {
    name: string;
    domain?: string;
    tags?: string[];
}
export declare const limit: <T extends object>(init: T) => T;
export declare const netFetch: (url: string, init: RequestInit) => Promise<Response>;
export declare const NETWORKS: {
    readonly public: {
        readonly url: "https://horizon.stellar.org";
        readonly usdcIssuer: "GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN";
        readonly directory: "https://api.stellar.expert/explorer/directory/";
    };
    readonly testnet: {
        readonly url: "https://horizon-testnet.stellar.org";
        readonly usdcIssuer: "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5";
        readonly passphrase: Networks.TESTNET;
    };
};
export type Network = (typeof NETWORKS)[keyof typeof NETWORKS];
export interface Payment {
    readonly token: bigint;
    readonly time: string;
    readonly sender: string;
    readonly amount: bigint;
    readonly asset: 'XLM' | 'USDC';
    readonly memo: string | null;
    readonly hash: string;
}
export interface Unchecked {
    readonly kind: 'otherAsset' | 'under1' | 'contract' | 'hashOrReturnMemo';
    readonly time: string;
    readonly sender: string | undefined;
    readonly amount: bigint;
    readonly asset: string;
    readonly issuer: string | undefined;
    readonly hash: string;
}
interface Asset {
    asset_type?: string;
    asset_code?: string;
    asset_issuer?: string;
}
interface Change extends Asset {
    from?: string;
    to?: string;
    amount: string;
    destination_muxed_id?: string;
}
export interface Operation extends Asset {
    paging_token: string;
    type: string;
    transaction_successful: boolean;
    created_at: string;
    transaction_hash: string;
    account?: string;
    from?: string;
    to?: string;
    into?: string;
    from_muxed?: string;
    to_muxed?: string;
    amount?: string;
    asset_balance_changes?: Change[] | null;
    transaction: {
        memo_type: string;
        memo?: string;
    };
}
export interface AccountRecord {
    sequence: string;
    data: Record<string, string>;
    balances: {
        balance: string;
        limit?: string;
        buying_liabilities?: string;
        asset_code?: string;
        asset_issuer?: string;
        is_authorized?: boolean;
    }[];
}
export interface Offer {
    id: string;
    asset: string;
    amount: string;
    last_modified_time: string;
}
export interface Done {
    paging_token: string;
    type: string;
    transaction_successful: boolean;
    created_at: string;
    transaction_hash: string;
    source_account: string;
    balance_id?: string;
    asset?: string;
    amount?: string;
    transaction?: {
        memo_type: string;
        memo?: string;
    };
}
export declare const PAYMENT_TYPES: Set<string>;
export declare function assetOf(op: Asset, network: Network): Payment['asset'] | undefined;
export declare function memoOf({ transaction: { memo_type: type, memo } }: Operation): string | null;
export declare function depositOf(op: Operation, account: string, network: Network, least?: bigint): Payment | undefined;
export declare const beforeHistory: (from: string | undefined) => string;
export declare class BeforeHistory extends RangeError {
    readonly from: string | undefined;
    constructor(from: string | undefined);
}
export declare function horizon(network: Network, io: HorizonIo, { paceMs, waitsMs }?: {
    paceMs?: number;
    waitsMs?: readonly number[];
}): {
    historyStart: () => Promise<string | undefined>;
    cursorAt: (time: string) => Promise<bigint | undefined>;
    deposits: (of: string, to: string, { cursor, since, maxPages, onPage, least }: ReadOptions) => Promise<Read | undefined>;
    account: (id: string) => Promise<AccountRecord | undefined>;
    recent: (id: string) => Promise<Operation[] | undefined>;
    paymentsIn: (hash: string) => Promise<Operation[] | undefined>;
    openOffers: (claimant: string, sponsor: string) => Promise<Offer[]>;
    operations: (id: string) => Promise<Done[]>;
    balanceOperations: (id: string) => Promise<Done[]>;
};
export declare function netLedger(network: Network, { fetch: fetchFn, sleep }?: NetIo): {
    io: HorizonIo;
    ledger: {
        historyStart: () => Promise<string | undefined>;
        cursorAt: (time: string) => Promise<bigint | undefined>;
        deposits: (of: string, to: string, { cursor, since, maxPages, onPage, least }: ReadOptions) => Promise<Read | undefined>;
        account: (id: string) => Promise<AccountRecord | undefined>;
        recent: (id: string) => Promise<Operation[] | undefined>;
        paymentsIn: (hash: string) => Promise<Operation[] | undefined>;
        openOffers: (claimant: string, sponsor: string) => Promise<Offer[]>;
        operations: (id: string) => Promise<Done[]>;
        balanceOperations: (id: string) => Promise<Done[]>;
    };
};
export declare function listingOf(fetch: GetFetch, directory: string, id: string): Promise<Listing | undefined>;
export declare const asksForMemo: ({ data }: AccountRecord) => boolean;
export declare function usdcLine({ balances }: AccountRecord, network: Network): {
    authorized: boolean;
    room: bigint;
} | undefined;
interface ReadOptions {
    cursor: bigint | undefined;
    since?: string;
    maxPages?: number;
    least?: bigint;
    onPage?: (payments: Payment[], oldestAt: string | undefined, left: Unchecked[]) => void;
}
interface Read {
    payments: Payment[];
    left: Unchecked[];
    opened: boolean;
    oldestAt: string | undefined;
}
export {};
