import { NETWORKS, type horizon, type HorizonIo, type Network, type Payment } from './horizon.ts';
import { type History, type Owner } from './owner.ts';
type Refusal = 'not-found' | 'already' | 'offered' | 'several' | 'muxed' | 'closed' | 'listed' | 'malicious' | 'own' | 'flag' | 'shared' | 'trustline' | 'maybe' | 'busy' | 'unread';
export type SendBack = {
    readonly ok: true;
    readonly deposit: Payment;
    readonly owner: Owner;
    readonly after?: string;
    readonly sequence?: string;
} | {
    readonly ok: false;
    readonly code: Refusal;
    readonly text: string;
    readonly link?: string;
    readonly ask: boolean;
    readonly deposit?: Payment;
};
export declare function checkSendBack(ledger: ReturnType<typeof horizon>, io: HorizonIo, network: Network, account: string, hash: string, history?: History): Promise<SendBack>;
export declare function refundXdr(deposit: Payment, account: string, sequence: string, network: typeof NETWORKS.testnet, now: Date): string;
export declare function unsignedOf({ deposit, sequence }: Extract<SendBack, {
    ok: true;
}>, account: string, network: Network, now: Date): {
    xdr: string;
    note: string;
} | undefined;
export declare const headingOf: (result: SendBack) => string;
export declare function passLines({ deposit, owner, after }: Extract<SendBack, {
    ok: true;
}>, network: Network, possibleFrom?: number): string[];
export declare const fieldsOf: ({ sender, asset, amount, hash }: Payment) => readonly [readonly ["Pay to", string], readonly ["Asset", "XLM" | "USDC"], readonly ["Amount", string], readonly ["Return memo", string]];
export declare const MAINNET_NEXT = "Enter these in your own system. The return memo marks this deposit as sent back. Inflowtrace builds no mainnet transaction.";
export declare const questionOf: ({ time, amount, asset, hash }: Payment, sender: string) => string;
export {};
