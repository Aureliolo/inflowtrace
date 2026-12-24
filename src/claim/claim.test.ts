import { StrKey } from '@stellar/stellar-sdk';
import { privateKeyToAccount } from 'viem/accounts';
import { describe, expect, it } from 'vitest';
import type { Deposit } from '../recovery/types.ts';
import { claimCode, claimFields, claimLink, claimMessage, readClaim, verifyClaim, type Claim } from './claim.ts';

const payer = privateKeyToAccount(`0x${'11'.repeat(32)}`);
const other = privateKeyToAccount(`0x${'22'.repeat(32)}`);
const contract = (byte: number): string => StrKey.encodeContract(Buffer.alloc(32, byte));
const TREASURY = contract(1);
const NONCE = `0x${'ab'.repeat(32)}`;
const SOURCE = `0x${'cd'.repeat(32)}`;

const deposit: Deposit = {
  txHash: 'a'.repeat(64),
  ledgerTime: 1,
  sourceChain: 6,
  sender: payer.address,
  amount: 15_000_390n,
  asset: 'USDC',
  destination: TREASURY,
  memo: null,
  hookCustomerId: 999n,
  chain: {
    network: 'testnet',
    ledger: 1,
    eventId: 'e',
    cctp: { sourceDomain: 6, nonce: NONCE, sender: payer.address, burnTx: SOURCE },
  },
};

async function signed(by = payer, over: Partial<Claim> = {}): Promise<Claim> {
  const fields = claimFields(deposit, '43');
  if (!fields) throw new Error('no fields');
  return {
    sourceDomain: 6,
    nonce: NONCE,
    treasury: TREASURY,
    customerId: '43',
    signer: by.address,
    signature: await by.signMessage({ message: claimMessage(fields) }),
    ...over,
  };
}

const refusal = async (claim: Claim, on = deposit): Promise<string> => {
  const verdict = await verifyClaim(claimCode(claim), on);
  return verdict.ok ? 'accepted' : verdict.reason;
};

describe('a claim', () => {
  it('writes a message a person can read, binding the payment', () => {
    const fields = claimFields(deposit, '43');
    expect(fields && claimMessage(fields)).toBe(
      'I sent this payment. Please credit it to customer ID 43.\n\n' +
        `Amount: 1.500039 USDC\nSource network: Base Sepolia\nSource transaction: ${SOURCE}\n` +
        `CCTP nonce: ${NONCE}\nTreasury contract: ${TREASURY}\nStellar network: Stellar testnet`,
    );
  });

  it('is accepted from the paying wallet, as a code or as a link', async () => {
    const code = claimCode(await signed());
    const verdict = { ok: true, customerId: '43', signer: payer.address };
    expect(await verifyClaim(code, deposit)).toEqual(verdict);
    expect(claimLink(code)).toBe(`index.html#claim=${code}`);
    expect(await verifyClaim(`https://example.test/${claimLink(code)}`, deposit)).toEqual(verdict);
  });

  it('is refused for another deposit', async () => {
    expect(await refusal(await signed(payer, { nonce: `0x${'ef'.repeat(32)}` }))).toBe('other-deposit');
    expect(await refusal(await signed(payer, { sourceDomain: 0 }))).toBe('other-deposit');
  });

  it('is refused for another treasury', async () => {
    expect(await refusal(await signed(payer, { treasury: contract(2) }))).toBe('other-treasury');
  });

  it('is refused when the customer ID was changed after signing', async () => {
    expect(await refusal(await signed(payer, { customerId: '7' }))).toBe('changed');
  });

  it('is refused when the amount the deposit holds differs from the signed one', async () => {
    expect(await refusal(await signed(), { ...deposit, amount: 1n })).toBe('changed');
  });

  it('is refused from a wallet that did not pay', async () => {
    expect(await refusal(await signed(other))).toBe('wrong-signer');
  });

  it('is refused when the source transaction is not known', async () => {
    const chain = {
      network: 'testnet' as const,
      ledger: 1,
      eventId: 'e',
      cctp: { sourceDomain: 6, nonce: NONCE, sender: '' },
    };
    expect(await refusal(await signed(), { ...deposit, chain })).toBe('no-source-transaction');
  });

  it('is refused when malformed or oversized', async () => {
    const code = claimCode(await signed());
    for (const bad of ['', 'claim1', code.slice(0, -2), code.replace('claim1', 'claim2'), `${code}.x`])
      expect(readClaim(bad), bad).toBe('malformed');
    expect(await refusal(await signed(payer, { signature: `0x${'00'.repeat(65)}` }))).toBe('malformed');
    expect(await verifyClaim('x'.repeat(601), deposit)).toEqual({ ok: false, reason: 'oversized' });
  });
});
