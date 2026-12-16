import { Keypair, StrKey, encodeMuxedAccount, encodeMuxedAccountToAddress, encodeMuxedContractAddress } from '@stellar/stellar-sdk';
import { MIN_ATTRIBUTABLE } from '../minimum.ts';
import type { Customer, Deposit, Treasury } from './types.ts';

const issuer = Keypair.fromRawEd25519Seed(Buffer.alloc(32, 1)).publicKey();
export const account = Keypair.fromRawEd25519Seed(Buffer.alloc(32, 2)).publicKey();
export const contract = StrKey.encodeContract(new Uint8Array(32).fill(7));
export const evmSender = '0x' + 'ab'.repeat(20);
export const treasury: Treasury = { assets: [`USDC:${issuer}`], minAmount: MIN_ATTRIBUTABLE };

export const alice: Customer = {
  id: 258n,
  label: 'Alice Ltd',
  knownSenders: [evmSender],
  usualAmounts: [250_0000000n],
  openInvoices: [{ amount: 1200_0000000n, reference: 'INV-1042' }],
};
export const bob: Customer = { id: 777n, label: 'Bob GmbH', knownSenders: [], usualAmounts: [], openInvoices: [] };

export function muxedAccount(id: bigint): string {
  return encodeMuxedAccountToAddress(encodeMuxedAccount(account, String(id)));
}

export function muxedContract(id: bigint): string {
  return encodeMuxedContractAddress(contract, String(id));
}

/** A deposit that classifies as NO_MEMO until a test changes it. */
export function deposit(changes: Partial<Deposit> = {}): Deposit {
  return {
    txHash: 'tx1',
    ledgerTime: 1,
    sourceChain: 6,
    sender: '0x' + 'cd'.repeat(20),
    amount: 100_0000000n,
    asset: treasury.assets[0] ?? '',
    destination: account,
    memo: null,
    hookCustomerId: null,
    ...changes,
  };
}
