import { nativeToScVal, rpc, type xdr } from '@stellar/stellar-sdk';
import { VALID_SECONDS, invoke, type StellarAccess } from '../relayer/stellar.ts';

export interface Settler {
  settleRefund(domain: number, nonce: string, onSigned?: (hash: string, expires: number) => void): Promise<string>;
  settleCredit(
    domain: number,
    nonce: string,
    customerId: bigint,
    onSigned?: (hash: string, expires: number) => void,
  ): Promise<string>;
  releasePaid(domain: number, nonce: string, to: string): Promise<string>;
  releaseUnrecorded(amount: bigint, to: string, deposit: string): Promise<string>;
  settle(hash: string, expires: number): Promise<'success' | 'failed' | 'unknown'>;
}

export interface SettlerOptions extends StellarAccess {
  server: StellarAccess['server'] & Pick<rpc.Server, 'getTransaction'>;
  treasury: string;
}

export function createSettler(options: SettlerOptions): Settler {
  const { server, signer, treasury } = options;
  const approver = (): xdr.ScVal => nativeToScVal(signer.publicKey(), { type: 'address' });
  const arrival = (domain: number, nonce: string): xdr.ScVal[] => [
    nativeToScVal(domain, { type: 'u32' }),
    nativeToScVal(Buffer.from(nonce.replace(/^0x/, ''), 'hex'), { type: 'bytes' }),
  ];
  const stray = (domain: number, nonce: string): xdr.ScVal[] => [approver(), ...arrival(domain, nonce)];
  return {
    settleRefund: async (domain, nonce, onSigned) =>
      (await invoke(options, treasury, 'settle_refund', stray(domain, nonce), onSigned)).hash,
    settleCredit: async (domain, nonce, customerId, onSigned) =>
      (
        await invoke(
          options,
          treasury,
          'settle_credit',
          [...stray(domain, nonce), nativeToScVal(customerId, { type: 'u64' })],
          onSigned,
        )
      ).hash,
    releasePaid: async (domain, nonce, to) =>
      (
        await invoke(options, treasury, 'release_paid', [
          ...arrival(domain, nonce),
          nativeToScVal(to, { type: 'address' }),
        ])
      ).hash,
    releaseUnrecorded: async (amount, to, deposit) =>
      (
        await invoke(options, treasury, 'release_unrecorded', [
          approver(),
          nativeToScVal(amount, { type: 'i128' }),
          nativeToScVal(to, { type: 'address' }),
          nativeToScVal(Buffer.from(deposit, 'hex'), { type: 'bytes' }),
        ])
      ).hash,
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
  '4': 'the arrival belongs to an issued customer, so it is not an unmatched deposit',
  '5': 'the customer is not issued on the treasury',
  '8': 'the arrival is neither a paid arrival nor a credited deposit',
  '9': 'the amount must be more than zero',
  '10': 'the amount is more than the unrecorded funds',
  '11': 'that deposit was already paid out',
  '12': 'the post-quantum key is not listed on the treasury',
};

export function plainSettleError(error: unknown): string {
  const text = error instanceof Error ? error.message : String(error);
  const code = /Error\(Contract, #(\d+)\)/.exec(text)?.[1];
  if (text.includes('Error(Crypto'))
    return 'The treasury refused: the post-quantum signature does not match this deposit and decision.';
  if (text.includes('Error(Auth'))
    return 'The treasury refused: the stellar key in use is not the one that must authorise this call.';
  const reason = code === undefined ? undefined : CONTRACT_REFUSALS[code];
  return reason === undefined ? text : `The treasury refused: ${reason}.`;
}
