import { StrKey } from '@stellar/stellar-sdk/base';
import { getAddress } from 'viem';
import { CHAINS, STELLAR_DOMAIN } from "../burn/chains.js";
// A CCTP V2 message is a 148-byte header, then the burn body. The body holds mintRecipient at 36 and messageSender at 100.
const HEADER = 148;
const MINT_RECIPIENT_AT = HEADER + 36;
const SENDER_AT = HEADER + 100;
const HOOK_AT = HEADER + 228;
const AMOUNT_AT = HEADER + 68;
export const STELLAR_TOKEN_MESSENGER_MINTER = StrKey.decodeContract('CDNG7HXAPBWICI2E3AUBP3YZWZELJLYSB6F5CC7WLDTLTHVM74SLRTHP');
const hex = (bytes) => Buffer.from(bytes).toString('hex');
const same = (bytes, expected) => hex(bytes) === hex(expected);
export function readRoute(message) {
    if (message.length < MINT_RECIPIENT_AT + 32)
        return undefined;
    return {
        destinationDomain: new DataView(message.buffer, message.byteOffset, message.byteLength).getUint32(8),
        destinationCaller: `0x${hex(message.subarray(108, 140))}`,
        mintRecipient: `0x${hex(message.subarray(MINT_RECIPIENT_AT, MINT_RECIPIENT_AT + 32))}`,
    };
}
export function burnSender(message) {
    return message.length < SENDER_AT + 32
        ? undefined
        : getAddress(`0x${hex(message.subarray(SENDER_AT + 12, SENDER_AT + 32))}`);
}
export const hookLengthOf = (message) => Math.max(0, message.length - HOOK_AT);
function burnSourceDomain(message) {
    if (message.length < SENDER_AT + 32)
        return undefined;
    const sourceDomain = new DataView(message.buffer, message.byteOffset, message.byteLength).getUint32(4);
    const source = Object.values(CHAINS).find((chain) => chain.domain === sourceDomain);
    if (!source)
        return undefined;
    const tokenMessenger = Buffer.concat([Buffer.alloc(12), Buffer.from(source.tokenMessenger.slice(2), 'hex')]);
    return same(message.subarray(44, 76), tokenMessenger) &&
        same(message.subarray(76, 108), STELLAR_TOKEN_MESSENGER_MINTER)
        ? sourceDomain
        : undefined;
}
export const isUsdcBurn = (message) => burnSourceDomain(message) !== undefined;
export function isStellarBurn(message, destination, amount, sender) {
    if (message.length < SENDER_AT + 32 ||
        new DataView(message.buffer, message.byteOffset, message.byteLength).getUint32(4) !== STELLAR_DOMAIN)
        return false;
    const tokenMessenger = Buffer.concat([
        Buffer.alloc(12),
        Buffer.from(CHAINS[destination].tokenMessenger.slice(2), 'hex'),
    ]);
    return (same(message.subarray(44, 76), STELLAR_TOKEN_MESSENGER_MINTER) &&
        same(message.subarray(76, 108), tokenMessenger) &&
        BigInt(`0x${hex(message.subarray(AMOUNT_AT, AMOUNT_AT + 32))}`) === amount &&
        same(message.subarray(SENDER_AT, SENDER_AT + 32), sender));
}
export function parseCctpMessage(message, receiver) {
    const sourceDomain = burnSourceDomain(message);
    if (sourceDomain === undefined ||
        !same(message.subarray(MINT_RECIPIENT_AT, MINT_RECIPIENT_AT + 32), StrKey.decodeContract(receiver)))
        return undefined;
    return {
        sourceDomain,
        nonce: `0x${hex(message.subarray(12, 44))}`,
        sender: getAddress(`0x${hex(message.subarray(SENDER_AT + 12, SENDER_AT + 32))}`),
        hookLength: hookLengthOf(message),
    };
}
