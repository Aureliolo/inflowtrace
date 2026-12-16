import { StrKey } from '@stellar/stellar-sdk/base';
import { getAddress } from 'viem';
import { CHAINS } from '../burn/chains.ts';

// A CCTP V2 message is a 148-byte header, then the burn body. The body holds mintRecipient at 36 and messageSender at 100.
const HEADER = 148;
const MINT_RECIPIENT_AT = HEADER + 36;
const SENDER_AT = HEADER + 100;
const HOOK_AT = HEADER + 228;

/** Circle's testnet TokenMessengerMinter on Stellar, the recipient of every USDC burn message. */
const STELLAR_TOKEN_MESSENGER_MINTER = StrKey.decodeContract('CDNG7HXAPBWICI2E3AUBP3YZWZELJLYSB6F5CC7WLDTLTHVM74SLRTHP');

export interface CctpMessage {
  sourceDomain: number;
  /** The 32-byte message nonce as hex. It identifies the burn at Circle, the burn hash is not in the message. */
  nonce: string;
  /** The EVM address that burned, in checksum case. */
  sender: string;
  /** Bytes of hookData after the burn body. */
  hookLength: number;
}

const hex = (bytes: Uint8Array): string => Buffer.from(bytes).toString('hex');
const same = (bytes: Uint8Array, expected: Uint8Array): boolean => hex(bytes) === hex(expected);

/** Where a message goes, read from its bytes since Iris leaves Stellar addresses undecoded. Addresses are 0x hex of 32 bytes. */
export function readRoute(message: Uint8Array): { destinationDomain: number; destinationCaller: string; mintRecipient: string } | undefined {
  if (message.length < MINT_RECIPIENT_AT + 32) return undefined;
  return {
    destinationDomain: new DataView(message.buffer, message.byteOffset, message.byteLength).getUint32(8),
    destinationCaller: `0x${hex(message.subarray(108, 140))}`,
    mintRecipient: `0x${hex(message.subarray(MINT_RECIPIENT_AT, MINT_RECIPIENT_AT + 32))}`,
  };
}

/** Bytes of hookData after the burn body. */
export const hookLengthOf = (message: Uint8Array): number => Math.max(0, message.length - HOOK_AT);

/** The source domain of a message that comes from a source chain's TokenMessenger and goes to Stellar's TokenMessengerMinter, which is how every USDC burn looks. Any other message gives nothing. */
function burnSourceDomain(message: Uint8Array): number | undefined {
  if (message.length < SENDER_AT + 32) return undefined;
  const sourceDomain = new DataView(message.buffer, message.byteOffset, message.byteLength).getUint32(4);
  const source = Object.values(CHAINS).find((chain) => chain.domain === sourceDomain);
  if (!source) return undefined;
  const tokenMessenger = Buffer.concat([Buffer.alloc(12), Buffer.from(source.tokenMessenger.slice(2), 'hex')]);
  return same(message.subarray(44, 76), tokenMessenger) && same(message.subarray(76, 108), STELLAR_TOKEN_MESSENGER_MINTER) ? sourceDomain : undefined;
}

export const isUsdcBurn = (message: Uint8Array): boolean => burnSourceDomain(message) !== undefined;

/** Reads a USDC burn message from a source chain's TokenMessenger to Stellar's TokenMessengerMinter that mints to the receiver. Any other message gives nothing. */
export function parseCctpMessage(message: Uint8Array, receiver: string): CctpMessage | undefined {
  const sourceDomain = burnSourceDomain(message);
  if (sourceDomain === undefined || !same(message.subarray(MINT_RECIPIENT_AT, MINT_RECIPIENT_AT + 32), StrKey.decodeContract(receiver))) return undefined;
  return {
    sourceDomain,
    nonce: `0x${hex(message.subarray(12, 44))}`,
    sender: getAddress(`0x${hex(message.subarray(SENDER_AT + 12, SENDER_AT + 32))}`),
    hookLength: hookLengthOf(message),
  };
}
