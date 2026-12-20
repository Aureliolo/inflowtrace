import { Address, nativeToScVal, rpc } from '@stellar/stellar-sdk';
import { invoke, RejectedError, type StellarAccess } from '../relayer/stellar.ts';
import type { Freighter } from './freighter.ts';
import { signerOf } from './freighter.ts';

export const NO_FREIGHTER = 'Freighter was not found in this browser.';

export const freighterMissing = (error: unknown): boolean => error instanceof Error && error.message === NO_FREIGHTER;

export async function connectFreighter(freighter: Freighter): Promise<string> {
  if (!(await freighter.isConnected()).isConnected) throw new Error(NO_FREIGHTER);
  const access = await freighter.requestAccess();
  if (access.error) throw new Error(access.error.message ?? 'Freighter gave no account.');
  return access.address;
}

export interface UsdcTransfer {
  from: string;
  to: string;
  units: bigint;
  usdc: string;
}

export async function sendUsdc(freighter: Freighter, { from, to, units, usdc }: UsdcTransfer, { server, networkPassphrase }: Pick<StellarAccess, 'server' | 'networkPassphrase'>, onSigned?: (signed: Signed) => void): Promise<string> {
  let signed: Signed | undefined;
  try {
    const { hash } = await invoke({ server, networkPassphrase, signer: signerOf(freighter, from, networkPassphrase) }, usdc, 'transfer', [new Address(from).toScVal(), new Address(to).toScVal(), nativeToScVal(units, { type: 'i128' })], (hash, expires) => {
      signed = { hash, expires };
      onSigned?.(signed);
    });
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

const LEDGER_LAG_SECONDS = 30;

export async function sentOutcome(server: Pick<rpc.Server, 'getTransaction'>, { hash, expires }: Signed, nowSeconds: number): Promise<'success' | 'failed' | 'expired' | 'pending'> {
  const found = await server.getTransaction(hash);
  if (found.status === rpc.Api.GetTransactionStatus.SUCCESS) return 'success';
  if (found.status === rpc.Api.GetTransactionStatus.FAILED) return 'failed';
  return nowSeconds > expires + LEDGER_LAG_SECONDS ? 'expired' : 'pending';
}

