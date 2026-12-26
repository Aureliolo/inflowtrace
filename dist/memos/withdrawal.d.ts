import { type Network as NetworkName } from '../guard/check.ts';
import { type NetIo } from './horizon.ts';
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
export type WithdrawalCode = 'BAD_ADDRESS' | 'CONTRACT_ADDRESS' | 'LISTED_AS_UNSAFE' | 'POOLED_WITHOUT_MEMO' | 'BAD_MEMO' | 'MEMO_WITH_MUXED_ADDRESS' | 'MEMO_REQUIRED' | 'ACCOUNT_MISSING' | 'ISSUER_ADDRESS' | 'TRUSTLINE_MISSING' | 'TRUSTLINE_NOT_AUTHORIZED' | 'TRUSTLINE_LIMIT_TOO_LOW';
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
export declare const readerOf: (network: NetworkName | undefined) => {
    readonly url: "https://horizon.stellar.org";
    readonly usdcIssuer: "GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN";
    readonly directory: "https://api.stellar.expert/explorer/directory/";
} | {
    readonly url: "https://horizon-testnet.stellar.org";
    readonly usdcIssuer: "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5";
    readonly passphrase: import("@stellar/stellar-sdk/base").Networks.TESTNET;
};
export declare const isBlankMemo: (memo: string) => boolean;
export declare function paymentOf(asset?: string, amount?: string): 'USDC' | 'XLM';
export declare function checkWithdrawal(withdrawal: Withdrawal, options?: CheckOptions): Promise<WithdrawalResult>;
export {};
