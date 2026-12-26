import { StrKey } from '@stellar/stellar-sdk/base';
import { getAddress, isAddress } from 'viem';
import { chainOfDomain } from '../burn/chains.ts';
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

export function contractOf(address: string): string | null {
  if (StrKey.isValidContract(address)) return address;
  return StrKey.isValidMuxedContract(address)
    ? StrKey.encodeContract(Buffer.from(StrKey.decodeMuxedContract(address).subarray(0, 32)))
    : null;
}

export function isSupportedChain(chain: unknown): chain is SourceChain {
  return chain === 'stellar' || chainOfDomain(chain) !== undefined;
}

export function isValidSender(chain: SourceChain, sender: string): boolean {
  if (chain === 'stellar') return parseDestination(sender) !== null;
  return chainOfDomain(chain) !== undefined && /^0x[0-9a-fA-F]{40}$/.test(sender);
}

export function displayAddress(address: string): string {
  return isAddress(address, { strict: false }) ? getAddress(address) : address;
}

export const namesSender = (sender: string): boolean => sender !== '' && !sender.startsWith('unknown');

export function sameAddress(a: string, b: string): boolean {
  if (!namesSender(a)) return false;
  return a.startsWith('0x') && b.startsWith('0x') ? a.toLowerCase() === b.toLowerCase() : a === b;
}
