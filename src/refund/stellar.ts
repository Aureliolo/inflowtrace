import { nativeToScVal, rpc, scValToNative, xdr } from '@stellar/stellar-sdk';
import { STELLAR_EXPLORER } from '../burn/chains.ts';
import { FailedError, RejectedError, VALID_SECONDS, invoke, type StellarAccess } from '../relayer/stellar.ts';
import { messageOf } from '../result.ts';

export interface Sent {
  hash: string;
  settled: boolean;
}

interface Arrival {
  domain: number;
  nonce: string;
}

export const sentOf = ({ hash, value }: { hash: string; value: unknown }): Sent => ({
  hash,
  settled: value !== false,
});

export const RECORDED = 'Approval recorded. A second approver must make the same choice.';

export const SECOND_SIGNS = 'signs the same choice with inflowtrace approve, then runs this same command';

export const recordedText = (label: string, hash: string, next: string): string =>
  `${RECORDED}\n  The second approver ${next} with their own STELLAR_SECRET_KEY.\n  ${label}: ${hash} ${STELLAR_EXPLORER}${hash}`;

export interface Settler {
  settleRefund(domain: number, nonce: string, onSigned?: (hash: string, expires: number) => void): Promise<Sent>;
  settleCredit(
    domain: number,
    nonce: string,
    customerId: bigint,
    onSigned?: (hash: string, expires: number) => void,
  ): Promise<Sent>;
  releasePaidBatch(deposits: readonly Arrival[], to: string, onSigned?: (hash: string) => void): Promise<string>;
  releasePaid(domain: number, nonce: string, to: string, onSigned?: (hash: string) => void): Promise<string>;
  releaseUnrecorded(amount: bigint, to: string, deposit: string, onSigned?: (hash: string) => void): Promise<Sent>;
  settle(hash: string, expires: number): Promise<'success' | 'recorded' | 'failed' | 'unknown'>;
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
      sentOf(await invoke(options, treasury, 'settle_refund', stray(domain, nonce), onSigned)),
    settleCredit: async (domain, nonce, customerId, onSigned) =>
      sentOf(
        await invoke(
          options,
          treasury,
          'settle_credit',
          [...stray(domain, nonce), nativeToScVal(customerId, { type: 'u64' })],
          onSigned,
        ),
      ),
    releasePaidBatch: async (deposits, to, onSigned) =>
      (
        await invoke(
          options,
          treasury,
          'release_paid_batch',
          [
            xdr.ScVal.scvVec(deposits.map(({ domain, nonce }) => xdr.ScVal.scvVec(arrival(domain, nonce)))),
            nativeToScVal(to, { type: 'address' }),
          ],
          onSigned,
        )
      ).hash,
    releasePaid: async (domain, nonce, to, onSigned) =>
      (
        await invoke(
          options,
          treasury,
          'release_paid',
          [...arrival(domain, nonce), nativeToScVal(to, { type: 'address' })],
          onSigned,
        )
      ).hash,
    releaseUnrecorded: async (amount, to, deposit, onSigned) =>
      sentOf(
        await invoke(
          options,
          treasury,
          'release_unrecorded',
          [
            approver(),
            nativeToScVal(amount, { type: 'i128' }),
            nativeToScVal(to, { type: 'address' }),
            nativeToScVal(Buffer.from(deposit, 'hex'), { type: 'bytes' }),
          ],
          onSigned,
        ),
      ),
    async settle(hash, expires) {
      const found = await server.getTransaction(hash);
      if (found.status === rpc.Api.GetTransactionStatus.SUCCESS)
        return found.returnValue && scValToNative(found.returnValue) === false ? 'recorded' : 'success';
      if (found.status === rpc.Api.GetTransactionStatus.FAILED) return 'failed';
      const expired = expires > 0 && found.latestLedgerCloseTime > expires;
      return expired && found.oldestLedgerCloseTime <= expires - VALID_SECONDS ? 'failed' : 'unknown';
    },
  };
}

export const CONTRACT_REFUSALS: Record<string, string> = {
  '1': 'the key is not an approver on the treasury',
  '2': 'the treasury holds no such arrival',
  '3': 'the arrival was already settled',
  '4': 'the arrival belongs to an issued customer, so it is not an unmatched deposit',
  '5': 'the customer is not issued on the treasury',
  '8': 'the arrival is neither a paid arrival nor a credited deposit',
  '9': 'there is nothing to pay',
  '10': 'the amount is more than the unrecorded funds',
  '11': 'that deposit was already paid out',
  '12': 'the post-quantum key is not listed on the treasury',
  '13': 'the admin cannot be an approver',
  '14': 'the batch holds more than 50 deposits',
  '15': 'that post-quantum key was removed, so it can never be listed again',
};

export function sentLine(signed: string | undefined, error: unknown): string {
  if (signed === undefined || error instanceof RejectedError || error instanceof FailedError)
    return 'Nothing else was sent.';
  return `A transaction was sent and its result is unknown: ${signed} ${STELLAR_EXPLORER}${signed}\nCheck it before you run this again.`;
}

export function refusalCode(error: string): string | undefined {
  if (error.includes('Error(Auth')) return '1';
  return /Error\(Contract, #(\d+)\)/.exec(error)?.[1];
}

export function plainSettleError(error: unknown): string {
  const text = messageOf(error);
  if (text.includes('Error(Crypto'))
    return 'The treasury refused: the post-quantum signature does not match this deposit and decision.';
  if (text.includes('Error(Auth'))
    return 'The treasury refused: the stellar key in use is not the one that must authorise this call.';
  const code = refusalCode(text);
  const reason = code === undefined ? undefined : CONTRACT_REFUSALS[code];
  return reason === undefined ? text : `The treasury refused: ${reason}.`;
}
