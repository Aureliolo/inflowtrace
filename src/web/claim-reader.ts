import { readClaim, verifyClaim } from '../claim/claim.ts';
import type { Deposit } from '../recovery/types.ts';
import type { IrisLookup } from './iris.ts';
import { claimLine, type ClaimFault } from './decision-card.ts';

export const linkedClaim = (hash: string): string | undefined => /^#claim=(.*)$/.exec(hash)?.[1];

export interface ClaimRead {
  text?: string;
  tx?: string;
  claim?: string;
  fault?: ClaimFault;
}

async function withBurn(deposit: Deposit, lookup: IrisLookup): Promise<Deposit> {
  const { chain } = deposit;
  const cctp = chain?.cctp;
  if (!cctp || cctp.burnTx !== undefined) return deposit;
  const hit = await lookup(cctp.sourceDomain, { nonce: cctp.nonce }).catch(() => undefined);
  const burnTx = hit?.sourceTxHash;
  return burnTx === undefined ? deposit : { ...deposit, chain: { ...chain, cctp: { ...cctp, burnTx } } };
}

export async function readDeskClaim(
  code: string,
  deposits: readonly Deposit[],
  lookup: IrisLookup,
): Promise<ClaimRead> {
  const claim = readClaim(code);
  if (typeof claim === 'string') return { text: claimLine(claim) };
  const deposit = deposits.find(
    (d) => d.chain?.cctp?.sourceDomain === claim.sourceDomain && d.chain.cctp.nonce.toLowerCase() === claim.nonce,
  );
  if (!deposit) return { text: 'The deposit in this claim is not in the list.' };
  const verdict = await verifyClaim(code, await withBurn(deposit, lookup));
  return verdict.ok ? { tx: deposit.txHash, claim: verdict.customerId } : { tx: deposit.txHash, fault: verdict.reason };
}
