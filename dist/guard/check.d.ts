export type Network = 'testnet' | 'mainnet';
export declare const FORWARDERS: Record<Network, string>;
export interface BurnPlan {
    sourceDomain: number;
    destinationDomain: number;
    mintRecipient: Uint8Array;
    destinationCaller: Uint8Array;
    amount: string;
    sourceDecimals: number;
    hookData: Uint8Array;
    network: Network;
    issuedCustomerIds?: readonly bigint[];
    hasTrustline?: boolean;
    maxFee?: string;
    minFinalityThreshold?: number;
    burnToken?: string;
}
export type Route = {
    kind: 'inflowtrace';
    receiver: string;
} | {
    kind: 'forwarder';
};
export type LiveFacts = {
    network: Network;
    id: string;
} & ({
    kind: 'account';
    exists: boolean;
    trustline?: {
        authorized: boolean;
        room: bigint;
    };
} | {
    kind: 'contract';
    exists: boolean;
});
export declare const TESTNET_RECEIVERS: readonly string[];
export type RefusalCode = 'DESTINATION_NOT_STELLAR' | 'SOURCE_DOMAIN_STELLAR' | 'SOURCE_DECIMALS_MISMATCH' | 'HOOK_RECIPIENT_IS_FORWARDER' | 'HOOK_RECIPIENT_IS_USDC' | 'HOOK_RECIPIENT_IS_RECEIVER' | 'MINT_RECIPIENT_NOT_FORWARDER' | 'DESTINATION_CALLER_NOT_FORWARDER' | 'MINT_RECIPIENT_NOT_RECEIVER' | 'DESTINATION_CALLER_NOT_RECEIVER' | 'RECEIVER_IS_FORWARDER' | 'RECEIVER_IS_TESTNET' | 'HOOK_NOT_CUSTOMER_ID' | 'W_TO_FORWARDER' | 'RECIPIENT_INVALID' | 'HOOK_MALFORMED' | 'AMOUNT_ZERO' | 'AMOUNT_INVALID' | 'AMOUNT_PRECISION' | 'AMOUNT_BELOW_MINIMUM' | 'BURN_TOKEN_NOT_USDC' | 'MAX_FEE_INVALID' | 'MAX_FEE_BELOW_MINIMUM' | 'UNKNOWN_CUSTOMER_ID' | 'CUSTOMER_ID_MISMATCH' | 'CUSTOMER_ID_IGNORED' | 'RECIPIENT_ACCOUNT_MISSING' | 'TRUSTLINE_MISSING' | 'TRUSTLINE_NOT_AUTHORIZED' | 'TRUSTLINE_LIMIT_TOO_LOW' | 'CONTRACT_NOT_FOUND';
interface Finding<C extends string> {
    code: C;
    message: string;
    fix: string;
}
type Refusal = Finding<RefusalCode>;
export type Warning = Finding<'TRUSTLINE_REQUIRED' | 'ISSUED_IDS_NOT_GIVEN' | 'BURN_TOKEN_UNCHECKED' | 'UNKNOWN_FIELD' | 'CONTRACT_NOT_LOOKED_UP' | 'SOURCE_DOMAIN_UNKNOWN' | 'AMOUNT_OVER_BURN_LIMIT' | 'HOOK_PADDING_IGNORED' | 'HOOK_EXTRA_IGNORED'>;
export interface CheckResult {
    ok: boolean;
    refusals: Refusal[];
    warnings: Warning[];
}
export declare function checkTrustline(recipient: string, hasTrustline: boolean | undefined): Finding<'TRUSTLINE_MISSING'> | Finding<'TRUSTLINE_REQUIRED'> | undefined;
export declare function checkInputs(plan: unknown, route: unknown): void;
export declare const accountOf: (recipient: string) => string;
export declare function checkBurn(plan: BurnPlan, route: Route, facts?: LiveFacts): CheckResult;
export {};
