import { StrKey } from '@stellar/stellar-sdk';
import type { SourceChain } from './types.ts';

export type Destination = { kind: 'G' | 'C' } | { kind: 'M' | 'W'; id: bigint };

// Muxed strkeys hold the 32-byte base key, then the id as 8 big-endian bytes.
function trailingId(raw: Uint8Array): bigint {
  return new DataView(raw.buffer, raw.byteOffset + 32, 8).getBigUint64(0);
}

export function parseDestination(address: string): Destination | null {
  if (StrKey.isValidEd25519PublicKey(address)) return { kind: 'G' };
  if (StrKey.isValidContract(address)) return { kind: 'C' };
  if (StrKey.isValidMed25519PublicKey(address)) {
    return { kind: 'M', id: trailingId(StrKey.decodeMed25519PublicKey(address)) };
  }
  if (StrKey.isValidMuxedContract(address)) {
    return { kind: 'W', id: trailingId(StrKey.decodeMuxedContract(address)) };
  }
  return null;
}

export function isValidSender(chain: SourceChain, sender: string): boolean {
  if (chain === 'stellar') return parseDestination(sender) !== null;
  return /^0x[0-9a-fA-F]{40}$/.test(sender);
}

/** EVM addresses differ only by checksum case, Stellar ones are case sensitive. */
export function sameAddress(a: string, b: string): boolean {
  return a.startsWith('0x') && b.startsWith('0x') ? a.toLowerCase() === b.toLowerCase() : a === b;
}
