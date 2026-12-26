import { type SendBack } from './send-back.ts';
import { type CheckOptions } from './withdrawal.ts';
export type { Payment } from './horizon.ts';
export type { Owner } from './owner.ts';
export type { SendBack } from './send-back.ts';
export { checkWithdrawal } from './withdrawal.ts';
export type { CheckOptions, Withdrawal, WithdrawalCode, WithdrawalResult } from './withdrawal.ts';
export declare function checkSendBack({ account, hash }: {
    account: string;
    hash: string;
}, options?: CheckOptions): Promise<SendBack>;
