import type { xdr } from '@stellar/stellar-sdk';
import { decodeArrival, type Arrival } from './arrival.ts';
import { messageOf } from '../result.ts';

export interface ReceiveClient {
  receive(message: Uint8Array, attestation: Uint8Array): Promise<{ hash: string; events: xdr.ContractEvent[] }>;
}

export type DeliverResult =
  | { status: 'delivered'; hash: string; arrival?: Arrival }
  | { status: 'already-delivered' }
  | { status: 'failed'; error: string };

// NonceAlreadyUsed in Circle's message transmitter.
const NONCE_ALREADY_USED = 'Error(Contract, #6908)';

export async function deliver(
  client: ReceiveClient,
  message: Uint8Array,
  attestation: Uint8Array,
): Promise<DeliverResult> {
  try {
    const { hash, events } = await client.receive(message, attestation);
    const arrival = decodeArrival(events);
    return arrival ? { status: 'delivered', hash, arrival } : { status: 'delivered', hash };
  } catch (error) {
    const text = messageOf(error);
    return text.includes(NONCE_ALREADY_USED) ? { status: 'already-delivered' } : { status: 'failed', error: text };
  }
}
