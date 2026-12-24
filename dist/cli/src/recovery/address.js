import { StrKey } from '@stellar/stellar-sdk/base';
import { getAddress, isAddress } from 'viem';
import { chainOfDomain } from "../burn/chains.js";
// Muxed strkeys hold the 32-byte base key, then the id as 8 big-endian bytes.
function trailingId(raw) {
    return new DataView(raw.buffer, raw.byteOffset + 32, 8).getBigUint64(0);
}
export function parseDestination(address) {
    if (StrKey.isValidEd25519PublicKey(address))
        return { kind: 'G' };
    if (StrKey.isValidContract(address))
        return { kind: 'C' };
    if (StrKey.isValidMed25519PublicKey(address)) {
        return { kind: 'M', id: trailingId(StrKey.decodeMed25519PublicKey(address)) };
    }
    if (StrKey.isValidMuxedContract(address)) {
        return { kind: 'W', id: trailingId(StrKey.decodeMuxedContract(address)) };
    }
    return null;
}
export function contractOf(address) {
    if (StrKey.isValidContract(address))
        return address;
    return StrKey.isValidMuxedContract(address)
        ? StrKey.encodeContract(Buffer.from(StrKey.decodeMuxedContract(address).subarray(0, 32)))
        : null;
}
export function isSupportedChain(chain) {
    return chain === 'stellar' || chainOfDomain(chain) !== undefined;
}
export function isValidSender(chain, sender) {
    if (chain === 'stellar')
        return parseDestination(sender) !== null;
    return chainOfDomain(chain) !== undefined && /^0x[0-9a-fA-F]{40}$/.test(sender);
}
export function displayAddress(address) {
    return isAddress(address, { strict: false }) ? getAddress(address) : address;
}
export function sameAddress(a, b) {
    return a.startsWith('0x') && b.startsWith('0x') ? a.toLowerCase() === b.toLowerCase() : a === b;
}
