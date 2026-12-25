import { StrKey } from '@stellar/stellar-sdk/base';
import { getAddress } from 'viem';
import { CHAINS, STELLAR_DOMAIN, type ChainName } from '../burn/chains.ts';

// A CCTP V2 message is a 148-byte header, then the burn body. The body holds mintRecipient at 36 and messageSender at 100.
const HEADER = 148;
const MINT_RECIPIENT_AT = HEADER + 36;
const SENDER_AT = HEADER + 100;
const HOOK_AT = HEADER + 228;
const AMOUNT_AT = HEADER + 68;
const FEE_AT = HEADER + 164;
export const BURN_TO_STELLAR = 10n;

export const STELLAR_TOKEN_MESSENGER_MINTER = StrKey.decodeContract(
  'CDNG7HXAPBWICI2E3AUBP3YZWZELJLYSB6F5CC7WLDTLTHVM74SLRTHP',
);

export interface CctpMessage {
  sourceDomain: number;
  nonce: string;
  sender: string;
  hookLength: number;
  fee: bigint;
}

const hex = (bytes: Uint8Array): string => Buffer.from(bytes).toString('hex');
const same = (bytes: Uint8Array, expected: Uint8Array): boolean => hex(bytes) === hex(expected);

export function readRoute(
  message: Uint8Array,
): { destinationDomain: number; destinationCaller: string; mintRecipient: string } | undefined {
  if (message.length < MINT_RECIPIENT_AT + 32) return undefined;
  return {
    destinationDomain: new DataView(message.buffer, message.byteOffset, message.byteLength).getUint32(8),
    destinationCaller: `0x${hex(message.subarray(108, 140))}`,
    mintRecipient: `0x${hex(message.subarray(MINT_RECIPIENT_AT, MINT_RECIPIENT_AT + 32))}`,
  };
}

export function burnSender(message: Uint8Array): string | undefined {
  return message.length < SENDER_AT + 32
    ? undefined
    : getAddress(`0x${hex(message.subarray(SENDER_AT + 12, SENDER_AT + 32))}`);
}

export const hookLengthOf = (message: Uint8Array): number => Math.max(0, message.length - HOOK_AT);

function burnSourceDomain(message: Uint8Array): number | undefined {
  if (message.length < SENDER_AT + 32) return undefined;
  const sourceDomain = new DataView(message.buffer, message.byteOffset, message.byteLength).getUint32(4);
  const source = Object.values(CHAINS).find((chain) => chain.domain === sourceDomain);
  if (!source) return undefined;
  const tokenMessenger = Buffer.concat([Buffer.alloc(12), Buffer.from(source.tokenMessenger.slice(2), 'hex')]);
  return same(message.subarray(44, 76), tokenMessenger) &&
    same(message.subarray(76, 108), STELLAR_TOKEN_MESSENGER_MINTER)
    ? sourceDomain
    : undefined;
}

export const isUsdcBurn = (message: Uint8Array): boolean => burnSourceDomain(message) !== undefined;

export function isBurnBy(message: Uint8Array, sender: Uint8Array): boolean {
  return (
    message.length >= SENDER_AT + 32 &&
    same(message.subarray(44, 76), STELLAR_TOKEN_MESSENGER_MINTER) &&
    same(message.subarray(SENDER_AT, SENDER_AT + 32), sender)
  );
}

export function isStellarBurn(
  message: Uint8Array,
  destination: ChainName,
  amount: bigint,
  sender: Uint8Array,
): boolean {
  if (
    message.length < SENDER_AT + 32 ||
    new DataView(message.buffer, message.byteOffset, message.byteLength).getUint32(4) !== STELLAR_DOMAIN
  )
    return false;
  const tokenMessenger = Buffer.concat([
    Buffer.alloc(12),
    Buffer.from(CHAINS[destination].tokenMessenger.slice(2), 'hex'),
  ]);
  return (
    same(message.subarray(76, 108), tokenMessenger) &&
    BigInt(`0x${hex(message.subarray(AMOUNT_AT, AMOUNT_AT + 32))}`) === amount &&
    isBurnBy(message, sender)
  );
}

export function parseCctpMessage(message: Uint8Array, receiver: string): CctpMessage | undefined {
  const sourceDomain = burnSourceDomain(message);
  if (
    sourceDomain === undefined ||
    !same(message.subarray(MINT_RECIPIENT_AT, MINT_RECIPIENT_AT + 32), StrKey.decodeContract(receiver))
  )
    return undefined;
  return {
    sourceDomain,
    nonce: `0x${hex(message.subarray(12, 44))}`,
    sender: getAddress(`0x${hex(message.subarray(SENDER_AT + 12, SENDER_AT + 32))}`),
    hookLength: hookLengthOf(message),
    fee: BigInt(`0x0${hex(message.subarray(FEE_AT, FEE_AT + 32))}`) * BURN_TO_STELLAR,
  };
}
