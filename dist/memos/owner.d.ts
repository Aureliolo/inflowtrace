import type { Payment } from './horizon.ts';
export declare const ANSWERS: {
    readonly likely: "likely owner";
    readonly possible: "possible owner";
    readonly shared: "shared sender";
    readonly unknown: "unknown sender";
    readonly unnamed: "no owner named";
};
export interface Owner {
    readonly answer: keyof typeof ANSWERS;
    readonly owner?: string;
    readonly earlier: number;
    readonly memos: number;
    readonly withoutMemo?: number;
    readonly historyCutOffAt?: string;
}
export interface History {
    readonly transactions: Set<string>;
    readonly memos: Set<string>;
    readonly bare: Set<string>;
}
export declare function remember({ transactions, memos, bare }: History, { memo, hash }: Payment): void;
export declare function historyOf(payments?: readonly Payment[]): History;
export declare function ownerOf({ transactions, memos, bare }: History, historyCutOffAt?: string): Owner;
export declare const printable: (text: string) => string;
export declare function evidence({ answer, owner, earlier, memos, withoutMemo, historyCutOffAt }: Owner): string;
