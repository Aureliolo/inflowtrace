import { Account, Contract, Keypair, TransactionBuilder, nativeToScVal, rpc, type xdr } from '@stellar/stellar-sdk';
import type { ReceiveClient } from './deliver.ts';

export interface StellarAccess {
  server: Pick<rpc.Server, 'getAccount' | 'prepareTransaction' | 'sendTransaction' | 'pollTransaction'>;
  signer: Keypair;
  networkPassphrase: string;
}

/** Stellar refused the transaction outright, so it can never land. */
export class RejectedError extends Error {}

/** Seconds a signed transaction stays valid. */
export const VALID_SECONDS = 60;

export interface StellarOptions extends StellarAccess {
  receiver: string;
}

/** Builds, simulates, signs and submits one contract call. Simulation errors surface as thrown errors with the contract error text. */
export async function invoke(
  { server, signer, networkPassphrase }: StellarAccess,
  contract: string,
  method: string,
  args: xdr.ScVal[],
  /** Called with the hash and the unix time after which the transaction can no longer land. Zero means it never expires. */
  onSigned?: (hash: string, expires: number) => void,
): Promise<{ hash: string; events: xdr.ContractEvent[] }> {
  const source: Account = await server.getAccount(signer.publicKey());
  const built = new TransactionBuilder(source, { fee: '1000000', networkPassphrase }).addOperation(new Contract(contract).call(method, ...args)).setTimeout(VALID_SECONDS).build();
  const prepared = await server.prepareTransaction(built);
  prepared.sign(signer);
  onSigned?.(Buffer.from(prepared.hash()).toString('hex'), Number(prepared.timeBounds?.maxTime ?? 0));
  const sent = await server.sendTransaction(prepared);
  if (sent.status === 'ERROR') throw new RejectedError(`Stellar rejected the transaction ${sent.hash}`);
  const done = await server.pollTransaction(sent.hash);
  if (done.status !== rpc.Api.GetTransactionStatus.SUCCESS) throw new Error(`Stellar transaction ${sent.hash} ended as ${done.status}`);
  return { hash: sent.hash, events: done.events.contractEventsXdr.flat() };
}

export function createReceiveClient({ receiver, ...access }: StellarOptions): ReceiveClient {
  return {
    receive: (message, attestation) => invoke(access, receiver, 'receive', [nativeToScVal(message, { type: 'bytes' }), nativeToScVal(attestation, { type: 'bytes' })]),
  };
}
