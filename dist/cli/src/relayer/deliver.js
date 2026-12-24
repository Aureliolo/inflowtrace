import { decodeArrival } from "./arrival.js";
// NonceAlreadyUsed in Circle's message transmitter.
const NONCE_ALREADY_USED = 'Error(Contract, #6908)';
export async function deliver(client, message, attestation) {
    try {
        const { hash, events } = await client.receive(message, attestation);
        const arrival = decodeArrival(events);
        return arrival ? { status: 'delivered', hash, arrival } : { status: 'delivered', hash };
    }
    catch (error) {
        const text = error instanceof Error ? error.message : String(error);
        return text.includes(NONCE_ALREADY_USED) ? { status: 'already-delivered' } : { status: 'failed', error: text };
    }
}
