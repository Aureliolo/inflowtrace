import { Keypair } from '@stellar/stellar-sdk';
import { USDC_ASSET } from '../burn/chains.ts';
import { json } from '../recovery/approve.ts';
import { propose, sign, type Decision } from '../recovery/decide.ts';

export const approver = Keypair.fromRawEd25519Seed(Buffer.alloc(32, 5));
const SENDER = '0x9eF2513068b57e791e193D9bB176216cA7182Fc6';
export const STRAY = 'a'.repeat(64);
export const NONCE = `0x${'12'.repeat(32)}`;

export function signedApproval(kind: 'credit' | 'refund'): Decision {
  const stray = {
    txHash: STRAY,
    sender: SENDER,
    sourceChain: 0 as const,
    asset: USDC_ASSET,
    amount: 1_000_000n,
    reason: 'AMOUNT_DUST' as const,
    candidates: [43n],
  };
  const choice = kind === 'credit' ? ({ kind, customerId: 43n } as const) : ({ kind } as const);
  return sign(propose(stray, choice, [43n]), {
    decidedBy: approver.publicKey(),
    decidedAt: new Date('2026-12-16T09:00:00Z'),
    signer: approver,
  });
}

export function deskFiles(decision: Decision): Map<string, string> {
  return new Map([
    ['approvals.json', json({ approvals: [decision] })],
    ['approvers.json', json({ approvers: [{ name: 'Test approver', publicKey: approver.publicKey() }] })],
    [
      'deposits.json',
      JSON.stringify([
        {
          txHash: STRAY,
          ledgerTime: 1797333998,
          sourceChain: 0,
          sender: SENDER,
          amount: '1000000',
          asset: USDC_ASSET,
          destination: 'D',
          memo: null,
          hookCustomerId: null,
          chain: {
            network: 'testnet',
            ledger: 1,
            eventId: 'e',
            cctp: { sourceDomain: 0, nonce: NONCE, sender: SENDER },
          },
        },
      ]),
    ],
  ]);
}
