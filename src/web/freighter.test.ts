import {
  Account,
  Address,
  Keypair,
  Networks,
  TransactionBuilder,
  scValToNative,
  type Transaction,
  type xdr,
  type rpc,
} from '@stellar/stellar-sdk';
import { describe, expect, it, vi } from 'vitest';
import approversJson from '../../data/approvers.json?raw';
import deploymentsJson from '../../data/deployments.json?raw';
import { approverOf, parseDeployments, treasuriesOf } from '../deploy/record.ts';
import { parseApprovers } from '../recovery/approve.ts';
import { createSettler } from '../refund/stellar.ts';
import { connectApprover, connectButton, walletHtml, walletLine, type Freighter } from './freighter.ts';
import { settlingApprover } from './payments.ts';

const approverKey = Keypair.random();
const outsiderKey = Keypair.random();
const approvers = [{ name: 'Test approver', publicKey: approverKey.publicKey() }];
const TREASURY = 'CDLNHKGQTXR2P4A4GR5IG4UIXIHJ7D5U4AGEGNH3ORQ2G72PSQMD3CXF';
const NONCE = `0x${'12'.repeat(32)}`;

const signing = (account: Keypair) =>
  vi.fn<Freighter['signTransaction']>((xdr) => {
    const tx = TransactionBuilder.fromXdr(xdr, Networks.TESTNET) as Transaction;
    tx.sign(account);
    return Promise.resolve({ signedTxXdr: tx.toXdr() });
  });

function fake(account: Keypair, overrides: Partial<Freighter> = {}, signTransaction = signing(account)): Freighter {
  return {
    isConnected: () => Promise.resolve({ isConnected: true }),
    requestAccess: () => Promise.resolve({ address: account.publicKey() }),
    signTransaction,
    ...overrides,
  };
}

describe('connectButton', () => {
  it('says Can approve with the short address for an approver, and offers to connect otherwise', () => {
    const address = `G${'A'.repeat(51)}WXYZ`;
    const html = connectButton(
      {
        status: 'approver',
        address,
        name: 'T',
        signer: { publicKey: () => address, signTransaction: () => Promise.reject(new Error('unused')) },
      },
      false,
    );
    expect(html).toContain('Can approve');
    expect(html).not.toContain('primary');
    expect(connectButton({ status: 'outsider', address }, false)).not.toContain('primary');
    expect(connectButton(undefined, false)).toContain('primary');
    expect(html).toContain('GAAA…WXYZ');
    expect(html).toContain('title="Press to read your Varial account again. Nothing is sent without your signature."');
    expect(html).not.toContain('Connect Varial');
    expect(connectButton(undefined, false)).toContain('Connect wallet');
    expect(connectButton(undefined, false)).toMatch(/>Connect wallet<\/button>$/);
  });

  it('stays neutral and disabled until Freighter detection is done', () => {
    const html = connectButton(undefined, undefined);
    expect(html).toContain('disabled');
    expect(html).not.toContain('primary');
    expect(html).not.toContain('Install wallet');
    expect(html).toContain('Connect wallet</button>');
  });

  it('keeps the button that asks again, with Install wallet beside it, when no wallet is found', () => {
    for (const html of [connectButton(undefined, true), connectButton({ status: 'missing' }, false)]) {
      expect(html).toMatch(/<button [^>]*id="connect"[^>]*>(?:(?!<\/button>).)*Connect wallet<\/button><a /);
      expect(html).toContain('Install wallet');
      expect(html).toContain('href="https://varialwallet.com"');
    }
  });
});

describe('connectApprover', () => {
  it('names a connected approver and gives a signer for its account', async () => {
    const wallet = await connectApprover(fake(approverKey), approvers, Networks.TESTNET, [approverKey.publicKey()]);
    expect(wallet).toMatchObject({ status: 'approver', address: approverKey.publicKey(), name: 'Test approver' });
    expect(walletLine(wallet)).toContain('Connected as Test approver');
  });

  it('tells a listed key that the treasury does not accept, and keeps the desk read-only', async () => {
    const listed = [...approvers, { name: 'Other approver', publicKey: outsiderKey.publicKey() }];
    const wallet = await connectApprover(fake(outsiderKey), listed, Networks.TESTNET, [approverKey.publicKey()]);
    expect(wallet).toEqual({ status: 'outsider', address: outsiderKey.publicKey(), listedAs: 'Other approver' });
    expect(walletLine(wallet)).toBe(
      `This treasury does not accept Other approver, ${outsiderKey.publicKey()}. Switch account in Varial, then press Connect wallet.`,
    );
  });

  it('accepts the approver of any treasury, since earlier ones still hold deposits', async () => {
    const listed = parseApprovers(approversJson);
    const record = parseDeployments(deploymentsJson);
    const accepted = treasuriesOf(record).map((t) => approverOf(record, t.treasury));
    expect(new Set(accepted).size).toBeGreaterThan(1);
    for (const { publicKey } of listed) {
      const freighter = fake(approverKey, { requestAccess: () => Promise.resolve({ address: publicKey }) });
      const wallet = await connectApprover(freighter, listed, Networks.TESTNET);
      expect(wallet.status).toBe(accepted.includes(publicKey) ? 'approver' : 'outsider');
    }
  });

  it('asks for the key of the treasury that holds each deposit', () => {
    const record = parseDeployments(deploymentsJson);
    const earlier = record.history?.at(-1)?.treasury.id ?? '';
    expect(settlingApprover({ destination: earlier }, record)).toBe(approverOf(record, earlier));
    expect(settlingApprover({ destination: record.treasury.id }, record)).toBe(record.approver);
    expect(approverOf(record, earlier)).not.toBe(record.approver);
  });

  it('keeps an account that is not a listed approver read-only', async () => {
    const wallet = await connectApprover(fake(outsiderKey), approvers, Networks.TESTNET);
    expect(wallet).toEqual({ status: 'outsider', address: outsiderKey.publicKey() });
    expect(walletLine(wallet)).toContain('is not a listed approver. You can look but not approve.');
  });

  it('says so when there is no Freighter, whether it reports so or throws', async () => {
    const absent = fake(approverKey, { isConnected: () => Promise.resolve({ isConnected: false }) });
    const broken = fake(approverKey, { isConnected: () => Promise.reject(new Error('no extension')) });
    for (const freighter of [absent, broken]) {
      const wallet = await connectApprover(freighter, approvers, Networks.TESTNET, [approverKey.publicKey()]);
      expect(wallet).toEqual({ status: 'missing' });
      expect(walletLine(wallet)).toContain(
        'Varial (formerly Freighter) was not found in this browser. You can look but not approve.',
      );
      expect(walletLine(wallet)).not.toContain('command line');
      expect(walletHtml(wallet, true)).toMatch(
        /press Connect wallet\. To settle with no wallet, use <a href="#sandbox" data-go="sandbox">Test mode<\/a>\.$/,
      );
      expect(walletHtml(wallet, false)).not.toContain('Test mode');
    }
  });

  it('escapes the reason Freighter gives and links the sandbox for every wallet that cannot approve', () => {
    const refused = { status: 'refused', reason: '<b>no</b>' } as const;
    expect(walletHtml(refused, true)).toContain('&lt;b&gt;no&lt;/b&gt;');
    expect(walletHtml(refused, true)).toContain('Test mode');
    expect(walletHtml({ status: 'outsider', address: 'GOTHER' }, true)).toContain('Test mode');
    expect(walletHtml(refused, false)).not.toContain('Test mode');
  });

  it('keeps the desk read-only when the user refuses access', async () => {
    const refusing = fake(approverKey, {
      requestAccess: () => Promise.resolve({ address: '', error: { message: 'The user rejected this request.' } }),
    });
    const wallet = await connectApprover(refusing, approvers, Networks.TESTNET, [approverKey.publicKey()]);
    expect(wallet).toEqual({ status: 'refused', reason: 'The user rejected this request.' });
  });
});

describe('the Freighter signer', () => {
  function settler(freighter: Freighter) {
    const sent: Transaction[] = [];
    const server = {
      getAccount: () => Promise.resolve(new Account(approverKey.publicKey(), '1')),
      prepareTransaction: (tx: unknown) => Promise.resolve(tx),
      sendTransaction: (tx: Transaction) => {
        sent.push(tx);
        return Promise.resolve({ status: 'PENDING', hash: 'h'.repeat(64) });
      },
      pollTransaction: () => Promise.resolve({ status: 'SUCCESS', events: { contractEventsXdr: [[]] } }),
    } as unknown as rpc.Server;
    return connectApprover(freighter, approvers, Networks.TESTNET, [approverKey.publicKey()]).then((wallet) => {
      if (wallet.status !== 'approver') throw new Error('expected an approver');
      return {
        sent,
        settle: createSettler({
          server,
          signer: wallet.signer,
          networkPassphrase: Networks.TESTNET,
          treasury: TREASURY,
        }),
      };
    });
  }

  it('sends the same settle_credit call the command line makes, signed by Freighter', async () => {
    const sign = signing(approverKey);
    const { sent, settle } = await settler(fake(approverKey, {}, sign));
    await expect(settle.settleCredit(0, NONCE, 43n)).resolves.toEqual({ hash: 'h'.repeat(64), settled: true });
    const op = sent[0]?.operations[0];
    if (op?.type !== 'invokeHostFunction') throw new Error('expected a contract call');
    const call = op.func.value as xdr.InvokeContractArgs;
    expect(Address.fromScAddress(call.contractAddress).toString()).toBe(TREASURY);
    expect(call.functionName.toString()).toBe('settle_credit');
    expect(call.args.map((a) => scValToNative(a) as unknown)).toEqual([
      approverKey.publicKey(),
      0,
      new Uint8Array(32).fill(0x12),
      43n,
    ]);
    expect(sent[0]?.signatures).toHaveLength(1);
    expect(sign).toHaveBeenCalledExactlyOnceWith(expect.any(String), {
      networkPassphrase: Networks.TESTNET,
      address: approverKey.publicKey(),
    });
  });

  it('sends nothing when the user declines to sign', async () => {
    const declining = fake(approverKey, {
      signTransaction: () => Promise.resolve({ signedTxXdr: '', error: { message: 'The user declined to sign.' } }),
    });
    const { sent, settle } = await settler(declining);
    await expect(settle.settleRefund(0, NONCE)).rejects.toThrow('The user declined to sign.');
    expect(sent).toHaveLength(0);
  });
});
