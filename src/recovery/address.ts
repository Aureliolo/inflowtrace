import { StrKey } from '@stellar/stellar-sdk/base';
import { getAddress, isAddress } from 'viem';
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

/** The contract a deposit was sent to: a C address itself, or the contract inside a W address. */
export function contractOf(address: string): string | null {
  if (StrKey.isValidContract(address)) return address;
  return StrKey.isValidMuxedContract(address) ? StrKey.encodeContract(Buffer.from(StrKey.decodeMuxedContract(address).subarray(0, 32))) : null;
}

/** The CCTP domains the product takes, all with EVM addresses. */
const EVM_DOMAINS: readonly number[] = [0, 6];

export function isSupportedChain(chain: unknown): chain is SourceChain {
  return chain === 'stellar' || (typeof chain === 'number' && EVM_DOMAINS.includes(chain));
}

export function isValidSender(chain: SourceChain, sender: string): boolean {
  if (chain === 'stellar') return parseDestination(sender) !== null;
  return EVM_DOMAINS.includes(chain) && /^0x[0-9a-fA-F]{40}$/.test(sender);
}

/** EIP-55 checksum case, so one sender prints in one form. Anything else is returned as it is. */
export function displayAddress(address: string): string {
  return isAddress(address, { strict: false }) ? getAddress(address) : address;
}

/** EVM addresses differ only by checksum case, Stellar ones are case sensitive. */
export function sameAddress(a: string, b: string): boolean {
  return a.startsWith('0x') && b.startsWith('0x') ? a.toLowerCase() === b.toLowerCase() : a === b;
}
