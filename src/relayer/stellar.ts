import { Account, Contract, Keypair, TransactionBuilder, nativeToScVal, rpc, type Transaction, type xdr } from '@stellar/stellar-sdk';
import type { ReceiveClient } from './deliver.ts';

export interface RemoteSigner {
  publicKey(): string;
  signTransaction(tx: Transaction): Promise<Transaction>;
}

export interface StellarAccess {
  server: Pick<rpc.Server, 'getAccount' | 'prepareTransaction' | 'sendTransaction' | 'pollTransaction'>;
  signer: Keypair | RemoteSigner;
  networkPassphrase: string;
}

export class RejectedError extends Error {
  readonly code: string | undefined;

  constructor(message: string, code?: string) {
    super(message);
    this.code = code;
  }
}

function rejectionCode(sent: rpc.Api.SendTransactionResponse): string | undefined {
  const result = sent.errorResult?.result;
  if (!result) return undefined;
  return result.type === 'txFailed' ? (result.results[0]?.type ?? result.type) : result.type;
}

export const VALID_SECONDS = 60;

export interface StellarOptions extends StellarAccess {
  receiver: string;
}

export async function invoke(
  { server, signer, networkPassphrase }: StellarAccess,
  contract: string,
  method: string,
  args: xdr.ScVal[],
  onSigned?: (hash: string, expires: number) => void,
): Promise<{ hash: string; events: xdr.ContractEvent[] }> {
  const source: Account = await server.getAccount(signer.publicKey());
  const built = new TransactionBuilder(source, { fee: '1000000', networkPassphrase }).addOperation(new Contract(contract).call(method, ...args)).setTimeout(VALID_SECONDS).build();
  const prepared = await server.prepareTransaction(built);
  const signed = signer instanceof Keypair ? (prepared.sign(signer), prepared) : await signer.signTransaction(prepared);
  const signedHash = Buffer.from(signed.hash()).toString('hex');
  onSigned?.(signedHash, Number(signed.timeBounds?.maxTime ?? 0));
  const sent = await server.sendTransaction(signed);
  if (sent.status === 'ERROR') {
    const code = rejectionCode(sent);
    throw new RejectedError(`Stellar rejected the transaction ${signedHash}${code === undefined ? '' : ` (${code})`}`, code);
  }
  const done = await server.pollTransaction(sent.hash);
  if (done.status !== rpc.Api.GetTransactionStatus.SUCCESS) throw new Error(`Stellar transaction ${sent.hash} ended as ${done.status}`);
  return { hash: sent.hash, events: done.events.contractEventsXdr.flat() };
}

export interface PayClient {
  pay(customerId: bigint, amount: bigint): Promise<string>;
}

export function createPayClient({ receiver, ...access }: StellarOptions): PayClient {
  return {
    pay: async (customerId, amount) =>
      (await invoke(access, receiver, 'pay', [nativeToScVal(access.signer.publicKey(), { type: 'address' }), nativeToScVal(customerId, { type: 'u64' }), nativeToScVal(amount, { type: 'i128' })])).hash,
  };
}

export function createReceiveClient({ receiver, ...access }: StellarOptions): ReceiveClient {
  return {
    receive: (message, attestation) => invoke(access, receiver, 'receive', [nativeToScVal(message, { type: 'bytes' }), nativeToScVal(attestation, { type: 'bytes' })]),
  };
}
