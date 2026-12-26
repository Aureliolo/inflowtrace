import { Keypair } from '@stellar/stellar-sdk';
import { describe, expect, it } from 'vitest';
import { decide, DecisionRefused, verify, type Decision } from './decide.ts';
import { exportDecisions } from './export.ts';
import { alice, bob, deposit, evmSender, treasury } from './fixtures.ts';
import { classify } from './classify.ts';
import { rankCandidates } from './rank.ts';
import type { Deposit, Exception } from './types.ts';

const signer = Keypair.fromRawEd25519Seed(Buffer.alloc(32, 9));
const customers = [alice, bob];
const asset = treasury.assets[0] ?? '';

function setup(changes: Partial<Deposit>) {
  const result = classify(deposit(changes), customers, treasury);
  if (result.status !== 'exception') throw new Error('fixture should be an exception');
  const exception: Exception = result;
  return {
    exception,
    context: {
      customers,
      candidates: rankCandidates(exception, customers, []),
      decidedBy: 'ops@example.org',
      decidedAt: new Date('2026-12-01T10:00:00Z'),
      signer,
    },
  };
}

describe('decide', () => {
  it('records a signed credit', () => {
    const { exception, context } = setup({ sender: evmSender });
    const decision = decide(exception, { kind: 'credit', customerId: 258n }, context);
    expect(decision).toMatchObject({
      kind: 'credit',
      customerId: 258n,
      refundTo: null,
      amount: 100_0000000n,
      reason: 'NO_MEMO',
    });
    expect(decision.candidates).toEqual([258n]);
    expect(verify(decision, signer.publicKey())).toBe(true);
  });
  it('records a signed refund to the sender', () => {
    const { exception, context } = setup({});
    const decision = decide(exception, { kind: 'refund' }, context);
    expect(decision).toMatchObject({ kind: 'refund', customerId: null, refundTo: exception.deposit.sender });
    expect(verify(decision, signer.publicKey())).toBe(true);
  });
  it('refuses to credit a customer that does not exist', () => {
    const { exception, context } = setup({});
    expect(() => decide(exception, { kind: 'credit', customerId: 5n }, context)).toThrow(DecisionRefused);
  });
  it('refuses to refund an EVM sender that is not a valid address', () => {
    const { exception, context } = setup({ sender: '0x1234' });
    expect(() => decide(exception, { kind: 'refund' }, context)).toThrow(DecisionRefused);
  });
  it('refuses to refund a Stellar sender that is not a valid address', () => {
    const { exception, context } = setup({ sourceChain: 'stellar', sender: 'GNOTANADDRESS' });
    expect(() => decide(exception, { kind: 'refund' }, context)).toThrow(DecisionRefused);
  });
});

describe('refund chain and asset', () => {
  it('refuses a refund on a domain that is not a supported CCTP domain', () => {
    for (const sourceChain of [999, -1, 1.5, 5]) {
      const { exception, context } = setup({ sourceChain, sender: evmSender });
      expect(() => decide(exception, { kind: 'refund' }, context)).toThrow(DecisionRefused);
    }
  });
  it('signs the source chain, so a refund from one chain does not verify as another', () => {
    const { context } = setup({});
    const eth = decide(setup({ sourceChain: 0, sender: evmSender }).exception, { kind: 'refund' }, context);
    const base = decide(setup({ sourceChain: 6, sender: evmSender }).exception, { kind: 'refund' }, context);
    expect(eth.signature).not.toBe(base.signature);
    expect(verify({ ...eth, sourceChain: 6 }, signer.publicKey())).toBe(false);
  });
  it('signs the asset', () => {
    const { exception, context } = setup({ sender: evmSender, asset: 'JUNK:' + evmSender });
    const decision = decide(exception, { kind: 'credit', customerId: 258n }, context);
    expect(verify({ ...decision, asset: treasury.assets[0] ?? '' }, signer.publicKey())).toBe(false);
  });
});

describe('verify', () => {
  it('fails once the amount is tampered with', () => {
    const { exception, context } = setup({});
    const decision = decide(exception, { kind: 'refund' }, context);
    expect(verify({ ...decision, amount: decision.amount + 1n }, signer.publicKey())).toBe(false);
  });
  it('fails once the refund address is tampered with', () => {
    const { exception, context } = setup({});
    const decision = decide(exception, { kind: 'refund' }, context);
    expect(verify({ ...decision, refundTo: evmSender }, signer.publicKey())).toBe(false);
  });
  it('fails under another key', () => {
    const { exception, context } = setup({});
    const decision = decide(exception, { kind: 'refund' }, context);
    expect(verify(decision, Keypair.random().publicKey())).toBe(false);
  });
});

describe('exportDecisions', () => {
  it('writes the header and one row per decision in a fixed order', () => {
    const { exception, context } = setup({ sender: evmSender, txHash: 'tx,1' });
    const credit = { ...decide(exception, { kind: 'credit', customerId: 258n }, context), signature: 'SIG=' };
    const refund = { ...decide(exception, { kind: 'refund' }, { ...context, decidedBy: 'a "b"' }), signature: 'SIG2=' };
    expect(exportDecisions([credit, refund])).toBe(
      [
        '\u{FEFF}txHash,kind,customerId,refundTo,sourceChain,asset,amount,reason,candidates,decidedBy,decidedAt,signature',
        `"tx,1",credit,258,,Base Sepolia,${asset},100.00,NO_MEMO,258,ops@example.org,2026-12-01T10:00:00.000Z,SIG=`,
        `"tx,1",refund,,${evmSender},Base Sepolia,${asset},100.00,NO_MEMO,258,"a ""b""",2026-12-01T10:00:00.000Z,SIG2=`,
        '',
      ].join('\n'),
    );
  });
  it('keeps every signed field, so a row verifies on its own', () => {
    const { exception, context } = setup({ sender: evmSender });
    const decision = decide(
      exception,
      { kind: 'credit', customerId: 258n },
      { ...context, candidates: [...context.candidates, ...context.candidates] },
    );
    const [
      txHash,
      kind,
      customerId,
      refundTo,
      chainName,
      asset,
      shown,
      reason,
      candidates,
      decidedBy,
      decidedAt,
      signature,
    ] = exportDecisions([decision]).split('\n')[1]?.split(',') ?? [];
    const parsed = {
      txHash,
      kind,
      customerId: customerId ? BigInt(customerId) : null,
      refundTo: refundTo === '' ? null : refundTo,
      sourceChain: chainName === 'Base Sepolia' ? decision.sourceChain : -1,
      asset,
      amount: BigInt(Math.round(Number(shown) * 1e7)),
      reason,
      candidates: (candidates ?? '').split(';').map(BigInt),
      decidedBy,
      decidedAt,
      signature,
    } as Decision;
    expect(verify(parsed, signer.publicKey())).toBe(true);
  });
  it('writes only the header for no decisions', () => {
    expect(exportDecisions([])).toBe(
      '\u{FEFF}txHash,kind,customerId,refundTo,sourceChain,asset,amount,reason,candidates,decidedBy,decidedAt,signature\n',
    );
  });
});
