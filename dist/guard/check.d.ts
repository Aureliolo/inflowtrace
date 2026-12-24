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
export type RefusalCode = 'DESTINATION_NOT_STELLAR' | 'SOURCE_DOMAIN_STELLAR' | 'SOURCE_DECIMALS_MISMATCH' | 'HOOK_RECIPIENT_IS_FORWARDER' | 'MINT_RECIPIENT_NOT_FORWARDER' | 'DESTINATION_CALLER_NOT_FORWARDER' | 'MINT_RECIPIENT_NOT_RECEIVER' | 'DESTINATION_CALLER_NOT_RECEIVER' | 'RECEIVER_IS_FORWARDER' | 'HOOK_NOT_CUSTOMER_ID' | 'W_TO_FORWARDER' | 'RECIPIENT_INVALID' | 'HOOK_MALFORMED' | 'AMOUNT_ZERO' | 'AMOUNT_INVALID' | 'AMOUNT_PRECISION' | 'AMOUNT_BELOW_MINIMUM' | 'BURN_TOKEN_NOT_USDC' | 'MAX_FEE_INVALID' | 'MAX_FEE_BELOW_MINIMUM' | 'UNKNOWN_CUSTOMER_ID';
interface Finding<C extends string> {
    code: C;
    message: string;
    fix: string;
}
type Refusal = Finding<RefusalCode>;
export type Warning = Finding<'TRUSTLINE_REQUIRED' | 'ISSUED_IDS_NOT_GIVEN' | 'BURN_TOKEN_UNCHECKED' | 'UNKNOWN_FIELD'>;
export interface CheckResult {
    ok: boolean;
    refusals: Refusal[];
    warnings: Warning[];
}
export declare function checkTrustline(recipient: string, hasTrustline: boolean | undefined): Warning | undefined;
export declare function checkBurn(plan: BurnPlan, route: Route): CheckResult;
export {};
