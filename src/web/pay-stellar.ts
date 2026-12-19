import { Address, nativeToScVal } from '@stellar/stellar-sdk';
import { invoke, type StellarAccess } from '../relayer/stellar.ts';
import type { Freighter } from './freighter.ts';
import { signerOf } from './freighter.ts';

export const NO_FREIGHTER = 'Freighter was not found in this browser.';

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

export async function sendUsdc(freighter: Freighter, { from, to, units, usdc }: UsdcTransfer, { server, networkPassphrase }: Pick<StellarAccess, 'server' | 'networkPassphrase'>): Promise<string> {
  const { hash } = await invoke({ server, networkPassphrase, signer: signerOf(freighter, from, networkPassphrase) }, usdc, 'transfer', [new Address(from).toScVal(), new Address(to).toScVal(), nativeToScVal(units, { type: 'i128' })]);
  return hash;
}

