import { Account, Keypair, Networks, type rpc } from '@stellar/stellar-sdk';
import { describe, expect, it, vi } from 'vitest';
import { USDC_ASSET } from '../burn/chains.ts';
import { fakeLive } from '../live/fake.ts';
import { json } from '../recovery/approve.ts';
import { propose, sign } from '../recovery/decide.ts';
import { runRefund, type RefundClient } from './refund.ts';
import { createStellarRefund } from './stellar.ts';

const approver = Keypair.fromRawEd25519Seed(Buffer.alloc(32, 5));
const SENDER = '0x9eF2513068b57e791e193D9bB176216cA7182Fc6';
const STRAY = 'a'.repeat(64);
const ARGS = ['approvals.json', '--stray', STRAY, '--approvers', 'approvers.json', '--deposits', 'deposits.json'];

function files(): Map<string, string> {
  const stray = { txHash: STRAY, sender: SENDER, sourceChain: 0 as const, asset: USDC_ASSET, amount: 1_000_000n, reason: 'AMOUNT_DUST' as const, candidates: [43n] };
  const decision = sign(propose(stray, { kind: 'refund' }, [43n]), { decidedBy: approver.publicKey(), decidedAt: new Date('2026-12-16T09:00:00Z'), signer: approver });
  return new Map([
    ['approvals.json', json({ approvals: [decision] })],
    ['approvers.json', json({ approvers: [{ name: 'Test approver', publicKey: approver.publicKey() }] })],
    ['deposits.json', JSON.stringify([{ txHash: STRAY, ledgerTime: 1797333998, sourceChain: 0, sender: SENDER, amount: '1000000', asset: USDC_ASSET, destination: 'D', memo: null, hookCustomerId: null }])],
  ]);
}

describe('refund rerun after a rejected send', () => {
  it('sends the rejected burn again instead of waiting on a hash that never lands', async () => {
    const signer = Keypair.random();
    let sends = 0;
    const server = {
      getAccount: () => Promise.resolve(new Account(signer.publicKey(), '7')),
      getLatestLedger: () => Promise.resolve({ sequence: 6000 }),
      prepareTransaction: (tx: unknown) => Promise.resolve(tx),
      sendTransaction: () => { sends += 1; return Promise.resolve(sends === 4 ? { status: 'ERROR', hash: 'x' } : { status: 'PENDING', hash: 'h' + String(sends) }); },
      pollTransaction: () => Promise.resolve({ status: 'SUCCESS', events: { contractEventsXdr: [[]] } }),
      getTransaction: () => Promise.resolve({ status: 'NOT_FOUND', latestLedgerCloseTime: 0 }),
    } as unknown as rpc.Server;
    const stellar = createStellarRefund({ server, signer, networkPassphrase: Networks.TESTNET, treasury: 'CDLNHKGQTXR2P4A4GR5IG4UIXIHJ7D5U4AGEGNH3ORQ2G72PSQMD3CXF', usdc: 'CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA', asset: USDC_ASSET });
    const client: RefundClient = { ...fakeLive().refundClient(), ...stellar };
    const f = files();
    const io = { read: (p: string) => f.get(p) ?? (() => { throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' }); })(), write: (p: string, t: string) => { f.set(p, t); }, say: vi.fn() };
    const first = await runRefund(ARGS, io, fakeLive({ refundClient: () => client }));
    expect(first.code).toBe(1);
    expect(f.get('refunds.json')).not.toContain('burnPending');
    const again = await runRefund(ARGS, io, fakeLive({ refundClient: () => client }));
    expect(again.code).toBe(0);
    expect(sends).toBe(6);
  });

  it('sends a pending step again once it was never found past its expiry, and never before', async () => {
    const f = files();
    const io = { read: (p: string) => f.get(p) ?? (() => { throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' }); })(), write: (p: string, t: string) => { f.set(p, t); }, say: vi.fn() };
    const withdraw = vi.fn<RefundClient['withdraw']>()
      .mockImplementationOnce((_amount, onSigned) => { onSigned('w1', 100); return Promise.reject(new Error('timed out')); })
      .mockResolvedValue('w2');
    const settle = vi.fn<RefundClient['settle']>().mockResolvedValueOnce('unknown').mockResolvedValueOnce('failed');
    const client: RefundClient = { ...fakeLive().refundClient(), withdraw, settle };
    await runRefund(ARGS, io, fakeLive({ refundClient: () => client }));
    expect((await runRefund(ARGS, io, fakeLive({ refundClient: () => client }))).out).toContain('not known yet');
    expect(withdraw).toHaveBeenCalledTimes(1);
    expect((await runRefund(ARGS, io, fakeLive({ refundClient: () => client }))).code).toBe(0);
    expect(withdraw).toHaveBeenCalledTimes(2);
  });
});
