import { Account, Contract, Keypair, TransactionBuilder, nativeToScVal, rpc } from '@stellar/stellar-sdk';
import type { ReceiveClient } from './deliver.ts';

export interface StellarOptions {
  server: Pick<rpc.Server, 'getAccount' | 'prepareTransaction' | 'sendTransaction' | 'pollTransaction'>;
  receiver: string;
  signer: Keypair;
  networkPassphrase: string;
}

/** Builds, simulates, signs and submits receive. Simulation errors surface as thrown errors with the contract error text. */
export function createReceiveClient({ server, receiver, signer, networkPassphrase }: StellarOptions): ReceiveClient {
  return {
    async receive(message, attestation) {
      const source: Account = await server.getAccount(signer.publicKey());
      const operation = new Contract(receiver).call(
        'receive',
        nativeToScVal(message, { type: 'bytes' }),
        nativeToScVal(attestation, { type: 'bytes' }),
      );
      const built = new TransactionBuilder(source, { fee: '1000000', networkPassphrase }).addOperation(operation).setTimeout(60).build();
      const prepared = await server.prepareTransaction(built);
      prepared.sign(signer);
      const sent = await server.sendTransaction(prepared);
      if (sent.status === 'ERROR') throw new Error(`Stellar rejected the transaction ${sent.hash}`);
      const done = await server.pollTransaction(sent.hash);
      if (done.status !== rpc.Api.GetTransactionStatus.SUCCESS) throw new Error(`Stellar transaction ${sent.hash} ended as ${done.status}`);
      return { hash: sent.hash, events: done.events.contractEventsXdr.flat() };
    },
  };
}
