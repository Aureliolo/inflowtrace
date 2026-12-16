import { nativeToScVal, rpc, type xdr } from '@stellar/stellar-sdk';
import { VALID_SECONDS, invoke, type StellarAccess } from '../relayer/stellar.ts';

export interface Settler {
  /** Has the treasury burn the stray's USDC back to its payer, and returns the hash of that one transaction. */
  settleRefund(domain: number, nonce: string, onSigned?: (hash: string, expires: number) => void): Promise<string>;
  /** Has the treasury book the stray as credited to the customer, and returns the transaction hash. */
  settleCredit(domain: number, nonce: string, customerId: bigint): Promise<string>;
  /** Has the admin pay the one paid or credited arrival out to an address, and returns the transaction hash. */
  releasePaid(domain: number, nonce: string, to: string): Promise<string>;
  /** Has the approver pay out unrecorded funds for one deposit, and returns the transaction hash. */
  releaseUnrecorded(amount: bigint, to: string, deposit: string): Promise<string>;
  /** How a transaction that was signed earlier ended. Unknown means it may still land, so it must not be sent again. One not found after its expiry failed, but only if the server still keeps every ledger since it was signed. Zero expiry never expires. */
  settle(hash: string, expires: number): Promise<'success' | 'failed' | 'unknown'>;
}

export interface SettlerOptions extends StellarAccess {
  server: StellarAccess['server'] & Pick<rpc.Server, 'getTransaction'>;
  treasury: string;
}

/** The signer is the approver, who must be on the treasury's approver set. */
export function createSettler(options: SettlerOptions): Settler {
  const { server, signer, treasury } = options;
  const approver = (): xdr.ScVal => nativeToScVal(signer.publicKey(), { type: 'address' });
  const arrival = (domain: number, nonce: string): xdr.ScVal[] => [nativeToScVal(domain, { type: 'u32' }), nativeToScVal(Buffer.from(nonce.replace(/^0x/, ''), 'hex'), { type: 'bytes' })];
  const stray = (domain: number, nonce: string): xdr.ScVal[] => [approver(), ...arrival(domain, nonce)];
  return {
    settleRefund: async (domain, nonce, onSigned) => (await invoke(options, treasury, 'settle_refund', stray(domain, nonce), onSigned)).hash,
    settleCredit: async (domain, nonce, customerId) =>
      (await invoke(options, treasury, 'settle_credit', [...stray(domain, nonce), nativeToScVal(customerId, { type: 'u64' })])).hash,
    releasePaid: async (domain, nonce, to) => (await invoke(options, treasury, 'release_paid', [...arrival(domain, nonce), nativeToScVal(to, { type: 'address' })])).hash,
    releaseUnrecorded: async (amount, to, deposit) =>
      (await invoke(options, treasury, 'release_unrecorded', [approver(), nativeToScVal(amount, { type: 'i128' }), nativeToScVal(to, { type: 'address' }), nativeToScVal(Buffer.from(deposit, 'hex'), { type: 'bytes' })])).hash,
    async settle(hash, expires) {
      const found = await server.getTransaction(hash);
      if (found.status === rpc.Api.GetTransactionStatus.SUCCESS) return 'success';
      if (found.status === rpc.Api.GetTransactionStatus.FAILED) return 'failed';
      const expired = expires > 0 && found.latestLedgerCloseTime > expires;
      return expired && found.oldestLedgerCloseTime <= expires - VALID_SECONDS ? 'failed' : 'unknown';
    },
  };
}

const CONTRACT_REFUSALS: Record<string, string> = {
  '1': 'the key is not an approver on the treasury',
  '2': 'the treasury holds no such arrival',
  '3': 'the arrival was already settled',
  '4': 'the arrival belongs to an issued customer, so it is not a stray',
  '5': 'the customer is not issued on the treasury',
  '8': 'the arrival is neither a paid arrival nor a credited stray',
  '9': 'the amount must be more than zero',
  '10': 'the amount is more than the unrecorded funds',
  '11': 'that deposit was already paid out',
};

/** The treasury's own refusal in words, or the error text when it is anything else. */
export function plainSettleError(error: unknown): string {
  const text = error instanceof Error ? error.message : String(error);
  const code = /Error\(Contract, #(\d+)\)/.exec(text)?.[1];
  if (text.includes('Error(Auth')) return 'The treasury refused: the stellar key in use is not the one that must authorise this call.';
  const reason = code === undefined ? undefined : CONTRACT_REFUSALS[code];
  return reason === undefined ? text : `The treasury refused: ${reason}.`;
}
