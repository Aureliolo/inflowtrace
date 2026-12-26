import { Account, Keypair, Networks, type rpc } from '@stellar/stellar-sdk';
import { describe, expect, it, vi } from 'vitest';
import { fakeLive } from '../live/fake.ts';
import { STRAY, approver, deskFiles, signedApproval } from './testing.ts';
import { runRefund, type RefundClient } from './refund.ts';
import { createSettler } from './stellar.ts';

const ARGS = ['approvals.json', '--tx', STRAY, '--approvers', 'approvers.json', '--deposits', 'deposits.json'];

describe('refund rerun after a rejected send', () => {
  it('sends the rejected settle again instead of waiting on a hash that never lands', async () => {
    const signer = Keypair.random();
    let sends = 0;
    const server = {
      getAccount: () => Promise.resolve(new Account(signer.publicKey(), '7')),
      getLatestLedger: () => Promise.resolve({ sequence: 6000 }),
      prepareTransaction: (tx: unknown) => Promise.resolve(tx),
      sendTransaction: () => {
        sends += 1;
        return Promise.resolve(
          sends === 1 ? { status: 'ERROR', hash: 'x' } : { status: 'PENDING', hash: 'h' + String(sends) },
        );
      },
      pollTransaction: () => Promise.resolve({ status: 'SUCCESS', events: { contractEventsXdr: [[]] } }),
      getTransaction: () => Promise.resolve({ status: 'NOT_FOUND', latestLedgerCloseTime: 0 }),
    } as unknown as rpc.Server;
    const stellar = createSettler({
      server,
      signer,
      networkPassphrase: Networks.TESTNET,
      treasury: 'CDLNHKGQTXR2P4A4GR5IG4UIXIHJ7D5U4AGEGNH3ORQ2G72PSQMD3CXF',
    });
    const client: RefundClient = { ...fakeLive().refundClient(), ...stellar };
    const f = deskFiles(signedApproval('refund'));
    const io = {
      read: (p: string) =>
        f.get(p) ??
        (() => {
          throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' });
        })(),
      write: (p: string, t: string) => {
        f.set(p, t);
      },
      say: vi.fn(),
      demoRecord: 'demo-refunds.json',
    };
    const first = await runRefund(
      ARGS,
      io,
      fakeLive({ refundClient: () => client, preflight: () => approver.publicKey() }),
    );
    expect(first.code).toBe(1);
    expect(f.get('refunds.json')).not.toContain('settlePending');
    const again = await runRefund(
      ARGS,
      io,
      fakeLive({ refundClient: () => client, preflight: () => approver.publicKey() }),
    );
    expect(again.code).toBe(0);
    expect(sends).toBe(2);
  });

  it('sends a pending step again once it was never found past its expiry, and never before', async () => {
    const f = deskFiles(signedApproval('refund'));
    const io = {
      read: (p: string) =>
        f.get(p) ??
        (() => {
          throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' });
        })(),
      write: (p: string, t: string) => {
        f.set(p, t);
      },
      say: vi.fn(),
      demoRecord: 'demo-refunds.json',
    };
    const withdraw = vi
      .fn<RefundClient['settleRefund']>()
      .mockImplementationOnce((_domain, _nonce, onSigned) => {
        onSigned?.('w1', 100);
        return Promise.reject(new Error('timed out'));
      })
      .mockResolvedValue({ hash: 'w2', settled: true });
    const settle = vi.fn<RefundClient['settle']>().mockResolvedValueOnce('unknown').mockResolvedValueOnce('failed');
    const client: RefundClient = { ...fakeLive().refundClient(), settleRefund: withdraw, settle };
    await runRefund(ARGS, io, fakeLive({ refundClient: () => client, preflight: () => approver.publicKey() }));
    expect(
      (await runRefund(ARGS, io, fakeLive({ refundClient: () => client, preflight: () => approver.publicKey() }))).out,
    ).toContain('not known yet');
    expect(withdraw).toHaveBeenCalledTimes(1);
    expect(
      (await runRefund(ARGS, io, fakeLive({ refundClient: () => client, preflight: () => approver.publicKey() }))).code,
    ).toBe(0);
    expect(withdraw).toHaveBeenCalledTimes(2);
  });
});
