import { readClaim, verifyClaim, type Verdict } from '../claim/claim.ts';
import type { Deposit } from '../recovery/types.ts';
import type { IrisLookup } from './iris.ts';
import { shortId } from './shared.ts';

export const linkedClaim = (hash: string): string | undefined => /^#claim=(.*)$/.exec(hash)?.[1];

export interface ClaimRead {
  text: string;
  tx?: string;
}

const REFUSALS: Record<Extract<Verdict, { ok: false }>['reason'], string> = {
  oversized: 'This claim link is damaged.',
  malformed: 'This claim link is damaged.',
  'other-deposit': 'This claim is for another deposit.',
  'other-treasury': 'This claim is for another treasury.',
  'no-source-transaction': 'The sending transaction was not found, so this claim cannot be checked yet.',
  changed: 'This claim does not match its signature. Do not act on it.',
  'wrong-signer': 'The wallet that signed this claim did not send the payment. Do not act on it.',
};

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
  if (typeof claim === 'string') return { text: REFUSALS[claim] };
  const deposit = deposits.find(
    (d) => d.chain?.cctp?.sourceDomain === claim.sourceDomain && d.chain.cctp.nonce.toLowerCase() === claim.nonce,
  );
  if (!deposit) return { text: 'The deposit in this claim is not in the list.' };
  const verdict = await verifyClaim(code, await withBurn(deposit, lookup));
  return {
    tx: deposit.txHash,
    text: verdict.ok
      ? `Signed claim: the wallet that paid, ${shortId(verdict.signer)}, asks to credit this payment to customer ID ${verdict.customerId}. You still decide.`
      : REFUSALS[verdict.reason],
  };
}
