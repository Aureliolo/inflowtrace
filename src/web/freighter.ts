import { TransactionBuilder, type Transaction } from '@stellar/stellar-sdk';
import type { Approver } from '../demo/demo.ts';
import type { RemoteSigner } from '../relayer/stellar.ts';

interface Reply {
  error?: { message?: string };
}

/** The part of @stellar/freighter-api that the desk uses. */
export interface Freighter {
  isConnected(): Promise<Reply & { isConnected: boolean }>;
  requestAccess(): Promise<Reply & { address: string }>;
  signTransaction(xdr: string, options: { networkPassphrase: string; address: string }): Promise<Reply & { signedTxXdr: string }>;
}

/** Who the desk is talking to. Only an approver may settle a stray. */
export type Wallet =
  | { status: 'missing' }
  | { status: 'refused'; reason: string }
  | { status: 'outsider'; address: string }
  | { status: 'approver'; address: string; name: string; signer: RemoteSigner };

const failure = (reply: Reply, fallback: string): string => reply.error?.message ?? fallback;

/** Has Freighter sign each transaction for one address. A refusal in the wallet throws with its own words. */
function signerOf(freighter: Freighter, address: string, networkPassphrase: string): RemoteSigner {
  return {
    publicKey: () => address,
    async signTransaction(tx: Transaction): Promise<Transaction> {
      const reply = await freighter.signTransaction(tx.toXdr(), { networkPassphrase, address });
      if (reply.error) throw new Error(failure(reply, 'Freighter did not sign.'));
      return TransactionBuilder.fromXdr(reply.signedTxXdr, networkPassphrase) as Transaction;
    },
  };
}

/** Asks Freighter for its account, which shows its own prompt, and checks it against the approvers list. */
export async function connectApprover(freighter: Freighter, approvers: readonly Approver[], networkPassphrase: string): Promise<Wallet> {
  try {
    if (!(await freighter.isConnected()).isConnected) return { status: 'missing' };
    const access = await freighter.requestAccess();
    if (access.error) return { status: 'refused', reason: failure(access, 'Freighter gave no account.') };
    const found = approvers.find((a) => a.publicKey === access.address);
    return found ? { status: 'approver', address: access.address, name: found.name, signer: signerOf(freighter, access.address, networkPassphrase) } : { status: 'outsider', address: access.address };
  } catch {
    return { status: 'missing' };
  }
}

/** What the desk says about the wallet above its strays. */
export function walletLine(wallet: Wallet | undefined): string {
  if (wallet === undefined) return 'Connect Freighter to settle strays here. Without it, or with an account that is not a listed approver, this desk only reads.';
  switch (wallet.status) {
    case 'missing': return 'Freighter was not found in this browser. This desk only reads. Install the Freighter extension and connect again, or settle with the command line tool.';
    case 'refused': return `Freighter did not connect: ${wallet.reason} This desk only reads.`;
    case 'outsider': return `The Freighter account ${wallet.address} is not a listed approver. This desk only reads.`;
    case 'approver': return `Connected as ${wallet.name}, ${wallet.address}. The buttons on each open stray send a transaction that Freighter asks you to sign.`;
  }
}
