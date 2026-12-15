import { getAddress } from 'viem';

// A CCTP V2 message is a 148-byte header, then the burn body. messageSender is the burn body's fifth word.
const SENDER_AT = 148 + 100;

export interface CctpMessage {
  sourceDomain: number;
  /** The 32-byte message nonce as hex. It identifies the burn at Circle, the burn hash is not in the message. */
  nonce: string;
  /** The EVM address that burned, in checksum case. */
  sender: string;
}

const hex = (bytes: Uint8Array): string => Buffer.from(bytes).toString('hex');

export function parseCctpMessage(message: Uint8Array): CctpMessage | undefined {
  if (message.length < SENDER_AT + 32) return undefined;
  return {
    sourceDomain: new DataView(message.buffer, message.byteOffset, message.byteLength).getUint32(4),
    nonce: `0x${hex(message.subarray(12, 44))}`,
    sender: getAddress(`0x${hex(message.subarray(SENDER_AT + 12, SENDER_AT + 32))}`),
  };
}
