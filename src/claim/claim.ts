import { isHash, recoverMessageAddress, type Address, type Hex } from 'viem';
import { U64_MAX } from '../cctp.ts';
import { chainLabel, formatUsdc } from '../recovery/format.ts';
import { contractOf } from '../recovery/address.ts';
import type { Deposit, SourceChain } from '../recovery/types.ts';
import { isValidContract } from '../strkey.ts';

const VERSION = 'claim1';
const LINK = 'index.html#claim=';
const MAX_LENGTH = 600;

export interface ClaimFields {
  customerId: string;
  amount: bigint;
  sourceDomain: SourceChain;
  sourceTx: string;
  nonce: string;
  treasury: string;
}

export interface Claim {
  sourceDomain: number;
  nonce: string;
  treasury: string;
  customerId: string;
  signer: Address;
  signature: Hex;
}

type Refusal =
  'oversized' | 'malformed' | 'other-deposit' | 'other-treasury' | 'no-source-transaction' | 'changed' | 'wrong-signer';

export type Verdict = { ok: true; customerId: string; signer: Address } | { ok: false; reason: Refusal };

export const isCustomerId = (text: string): boolean => /^(0|[1-9]\d{0,19})$/.test(text) && BigInt(text) <= U64_MAX;

export function claimFields(deposit: Deposit, customerId: string): ClaimFields | undefined {
  const cctp = deposit.chain?.cctp;
  const treasury = contractOf(deposit.destination);
  if (!cctp?.burnTx || treasury === null) return undefined;
  return {
    customerId,
    amount: deposit.amount,
    sourceDomain: deposit.sourceChain,
    sourceTx: cctp.burnTx.toLowerCase(),
    nonce: cctp.nonce.toLowerCase(),
    treasury,
  };
}

export const claimMessage = (fields: ClaimFields): string =>
  [
    `I sent this payment. Please credit it to customer ID ${fields.customerId}.`,
    '',
    `Amount: ${formatUsdc(fields.amount)} USDC`,
    `Source network: ${chainLabel(fields.sourceDomain)}`,
    `Source transaction: ${fields.sourceTx}`,
    `CCTP nonce: ${fields.nonce}`,
    `Treasury contract: ${fields.treasury}`,
    'Stellar network: Stellar testnet',
  ].join('\n');

export const claimCode = (claim: Claim): string =>
  [VERSION, claim.sourceDomain, claim.nonce, claim.treasury, claim.customerId, claim.signer, claim.signature].join('.');

export const claimLink = (code: string): string => LINK + code;

export function readClaim(text: string): Claim | 'oversized' | 'malformed' {
  if (text.length > MAX_LENGTH) return 'oversized';
  const trimmed = text.trim();
  const at = trimmed.indexOf('#claim=');
  const parts = (at < 0 ? trimmed : trimmed.slice(at + '#claim='.length)).split('.');
  const [version, domain = '', nonce = '', treasury = '', customerId = '', signer = '', signature = ''] = parts;
  const valid =
    parts.length === 7 &&
    version === VERSION &&
    /^\d{1,2}$/.test(domain) &&
    isHash(nonce) &&
    isValidContract(treasury) &&
    isCustomerId(customerId) &&
    /^0x[0-9a-f]{40}$/i.test(signer) &&
    /^0x[0-9a-f]{130}$/i.test(signature);
  if (!valid) return 'malformed';
  return {
    sourceDomain: Number(domain),
    nonce: nonce.toLowerCase(),
    treasury,
    customerId,
    signer: signer as Address,
    signature: signature as Hex,
  };
}

const same = (a: string, b: string): boolean => a.toLowerCase() === b.toLowerCase();

export async function verifyClaim(code: string, deposit: Deposit): Promise<Verdict> {
  const refuse = (reason: Refusal): Verdict => ({ ok: false, reason });
  const claim = readClaim(code);
  if (typeof claim === 'string') return refuse(claim);
  const cctp = deposit.chain?.cctp;
  if (claim.sourceDomain !== cctp?.sourceDomain || !same(claim.nonce, cctp.nonce)) return refuse('other-deposit');
  if (claim.treasury !== contractOf(deposit.destination)) return refuse('other-treasury');
  const fields = claimFields(deposit, claim.customerId);
  if (!fields) return refuse('no-source-transaction');
  let recovered: Address;
  try {
    recovered = await recoverMessageAddress({ message: claimMessage(fields), signature: claim.signature });
  } catch {
    return refuse('malformed');
  }
  if (!same(recovered, claim.signer)) return refuse('changed');
  if (!same(recovered, deposit.sender)) return refuse('wrong-signer');
  return { ok: true, customerId: claim.customerId, signer: recovered };
}
