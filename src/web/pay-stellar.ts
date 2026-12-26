import { Address, nativeToScVal, rpc } from '@stellar/stellar-sdk';
import { invoke, RejectedError, type StellarAccess } from '../relayer/stellar.ts';
import type { Freighter } from './freighter.ts';
import { signerOf } from './freighter.ts';
import { LEDGER_LAG_SECONDS } from './pay-model.ts';

export const NO_FREIGHTER = 'Varial was not found in this browser.';

export const freighterMissing = (error: unknown): boolean => error instanceof Error && error.message === NO_FREIGHTER;

export async function connectFreighter(freighter: Freighter): Promise<string> {
  if (!(await freighter.isConnected()).isConnected) throw new Error(NO_FREIGHTER);
  const access = await freighter.requestAccess();
  if (access.error) throw new Error(access.error.message ?? 'Varial gave no account.');
  return access.address;
}

export interface ReceiverPayment {
  from: string;
  receiver: string;
  customerId: bigint;
  units: bigint;
}

export async function payViaReceiver(
  freighter: Freighter,
  { from, receiver, customerId, units }: ReceiverPayment,
  { server, networkPassphrase }: Pick<StellarAccess, 'server' | 'networkPassphrase'>,
  onSigned?: (signed: Signed) => void,
): Promise<string> {
  let signed: Signed | undefined;
  try {
    const { hash } = await invoke(
      { server, networkPassphrase, signer: signerOf(freighter, from, networkPassphrase) },
      receiver,
      'pay',
      [new Address(from).toScVal(), nativeToScVal(customerId, { type: 'u64' }), nativeToScVal(units, { type: 'i128' })],
      (hash, expires) => {
        signed = { hash, expires };
        onSigned?.(signed);
      },
    );
    return hash;
  } catch (error) {
    if (signed && !(error instanceof RejectedError)) throw new UnconfirmedError(signed, error);
    throw error;
  }
}

export interface Signed {
  hash: string;
  expires: number;
}

export class UnconfirmedError extends Error {
  readonly signed: Signed;

  constructor(signed: Signed, cause: unknown) {
    super(`Stellar transaction ${signed.hash} was sent but is not confirmed yet.`, { cause });
    this.signed = signed;
  }
}

export async function sentOutcome(
  server: Pick<rpc.Server, 'getTransaction'>,
  { hash, expires }: Signed,
  nowSeconds: number,
): Promise<'success' | 'failed' | 'expired' | 'pending'> {
  const found = await server.getTransaction(hash);
  if (found.status === rpc.Api.GetTransactionStatus.SUCCESS) return 'success';
  if (found.status === rpc.Api.GetTransactionStatus.FAILED) return 'failed';
  return nowSeconds > expires + LEDGER_LAG_SECONDS ? 'expired' : 'pending';
}
