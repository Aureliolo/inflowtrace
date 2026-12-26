import {
  Account,
  Address,
  Contract,
  FeeBumpTransaction,
  Keypair,
  Networks,
  SorobanDataBuilder,
  rpc,
  scValToNative,
  xdr,
  type Transaction,
} from '@stellar/stellar-sdk';
import { describe, expect, it, vi } from 'vitest';
import { createPayClient, invoke, RejectedError, type StellarAccess, FailedError } from './stellar.ts';

const signer = Keypair.random();
const RECEIVER = 'CDLNHKGQTXR2P4A4GR5IG4UIXIHJ7D5U4AGEGNH3ORQ2G72PSQMD3CXF';

describe('createPayClient', () => {
  it('calls pay on the receiver with the signer as payer, the customer and the amount', async () => {
    const sent: Transaction[] = [];
    const server = {
      getAccount: () => Promise.resolve(new Account(signer.publicKey(), '1')),
      prepareTransaction: (tx: unknown) => Promise.resolve(tx),
      sendTransaction: (tx: Transaction) => {
        sent.push(tx);
        return Promise.resolve({ status: 'PENDING', hash: 'h1' });
      },
      pollTransaction: () => Promise.resolve({ status: 'SUCCESS', events: { contractEventsXdr: [[]] } }),
    } as unknown as rpc.Server;
    const hash = await createPayClient({ server, signer, networkPassphrase: Networks.TESTNET, receiver: RECEIVER }).pay(
      43n,
      25_000_000n,
    );
    const op = sent[0]?.operations[0];
    if (op?.type !== 'invokeHostFunction') throw new Error('not a contract call');
    const call = op.func.value as xdr.InvokeContractArgs;
    expect(hash).toBe('h1');
    expect(Address.fromScAddress(call.contractAddress).toString()).toBe(RECEIVER);
    expect(call.functionName.toString()).toBe('pay');
    expect(call.args.map((a): unknown => scValToNative(a))).toEqual([signer.publicKey(), 43n, 25_000_000n]);
  });

  it('names a refused transaction by the hash it signed, not the text the server returns', async () => {
    const server = {
      getAccount: () => Promise.resolve(new Account(signer.publicKey(), '1')),
      prepareTransaction: (tx: unknown) => Promise.resolve(tx),
      sendTransaction: () => Promise.resolve({ status: 'ERROR', hash: 'server-text' }),
    } as unknown as rpc.Server;
    const failure = await createPayClient({ server, signer, networkPassphrase: Networks.TESTNET, receiver: RECEIVER })
      .pay(43n, 25_000_000n)
      .catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(Error);
    expect((failure as Error).message).toMatch(/^Stellar rejected the transaction [0-9a-f]{64}$/);
  });
});

const HIGH_FEE = 9_300_000_000n;

describe('a transaction Stellar did not take', () => {
  it('counts as not sent', async () => {
    const { server } = testnet(100n, 'TRY_AGAIN_LATER');
    const poll = vi.spyOn(server, 'pollTransaction');
    const failure = await call(server).catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(RejectedError);
    expect((failure as Error).message).toContain('did not take the transaction');
    expect(poll).not.toHaveBeenCalled();
  });
});

const AUTH = new xdr.SorobanAuthorizationEntry({
  credentials: xdr.SorobanCredentials.sorobanCredentialsSourceAccount(),
  rootInvocation: new xdr.SorobanAuthorizedInvocation({
    function: xdr.SorobanAuthorizedFunction.sorobanAuthorizedFunctionTypeContractFn(
      new xdr.InvokeContractArgs({
        contractAddress: new Address(RECEIVER).toScAddress(),
        functionName: 'receive',
        args: [],
      }),
    ),
    subInvocations: [],
  }),
});
const FOOTPRINT = new Contract(RECEIVER).getFootprint();

function testnet(resourceFee: bigint, sendStatus = 'PENDING', balance = 100_000_000_000n) {
  const server = new rpc.Server('https://rpc.test');
  const sent: (Transaction | FeeBumpTransaction)[] = [];
  vi.spyOn(server, 'getAccount').mockResolvedValue(new Account(signer.publicKey(), '1'));
  const simulate = vi.spyOn(server, 'simulateTransaction').mockImplementation(() =>
    Promise.resolve({
      _parsed: true,
      id: '1',
      latestLedger: 1,
      events: [],
      minResourceFee: String(resourceFee),
      result: { auth: [AUTH], retval: null },
      transactionData: new SorobanDataBuilder()
        .setReadOnly([FOOTPRINT])
        .setResources(123, 456, 789)
        .setResourceFee(resourceFee),
    } as unknown as rpc.Api.SimulateTransactionSuccessResponse),
  );
  vi.spyOn(server, 'getAccountEntry').mockResolvedValue({ balance } as unknown as xdr.AccountEntry);
  vi.spyOn(server, 'sendTransaction').mockImplementation((tx) => {
    sent.push(tx);
    const errorResult = sendStatus === 'ERROR' ? { result: { type: 'txInsufficientBalance' } } : undefined;
    return Promise.resolve({
      status: sendStatus,
      hash: Buffer.from(tx.hash()).toString('hex'),
      errorResult,
    } as unknown as rpc.Api.SendTransactionResponse);
  });
  vi.spyOn(server, 'pollTransaction').mockResolvedValue({
    status: 'SUCCESS',
    events: { contractEventsXdr: [[]] },
  } as unknown as rpc.Api.GetTransactionResponse);
  return { server, sent, simulate };
}

const call = (
  server: StellarAccess['server'],
  by: StellarAccess['signer'] = signer,
  onSigned?: (hash: string, expires: number) => void,
) => invoke({ server, signer: by, networkPassphrase: Networks.TESTNET }, RECEIVER, 'receive', [], onSigned);

const signedBy = (tx: Transaction | FeeBumpTransaction): boolean =>
  tx.signatures.length === 1 && signer.verify(tx.hash(), tx.signatures[0]?.signature ?? Buffer.alloc(0));

describe('a transaction the network took', () => {
  it('reports the hash before it sends', async () => {
    const { server, sent } = testnet(100n);
    const sentWhenReported: number[] = [];
    await call(server, signer, () => {
      sentWhenReported.push(sent.length);
    });
    expect(sentWhenReported).toEqual([0]);
    expect(sent).toHaveLength(1);
  });

  it.each([
    ['PENDING', ['accepted', 'poll']],
    ['ERROR', []],
    ['TRY_AGAIN_LATER', []],
  ])('says so before it waits for the result: %s', async (status, expected) => {
    const { server } = testnet(100n, status);
    const order: string[] = [];
    vi.spyOn(server, 'pollTransaction').mockImplementation(() => {
      order.push('poll');
      return Promise.resolve({
        status: 'SUCCESS',
        events: { contractEventsXdr: [[]] },
      } as unknown as rpc.Api.GetTransactionResponse);
    });
    const onAccepted = () => {
      order.push('accepted');
      return Promise.resolve();
    };
    await invoke({ server, signer, networkPassphrase: Networks.TESTNET, onAccepted }, RECEIVER, 'receive', []).catch(
      () => undefined,
    );
    expect(order).toEqual(expected);
  });
});

describe('a transaction that did not succeed', () => {
  it.each([
    ['FAILED', true],
    ['NOT_FOUND', false],
  ])('tells an answer from no answer when it ends as %s', async (status, answered) => {
    const { server } = testnet(100n);
    vi.spyOn(server, 'pollTransaction').mockResolvedValue({ status } as unknown as rpc.Api.GetTransactionResponse);
    const failure = await call(server).catch((error: unknown) => error);
    expect((failure as Error).message).toMatch(new RegExp(`^Stellar transaction [0-9a-f]{64} ended as ${status}$`));
    expect(failure instanceof FailedError).toBe(answered);
  });
});

describe('a storage fee above uint32', () => {
  it('goes out as a fee bump with inner fee 0, the real resource fee and both signatures', async () => {
    const { server, sent } = testnet(HIGH_FEE);
    const onSigned = vi.fn();
    const { hash } = await call(server, signer, onSigned);
    const [bump] = sent;
    if (!(bump instanceof FeeBumpTransaction)) throw new Error('not a fee bump');
    const inner = bump.innerTransaction;
    const envelope = inner.toEnvelope();
    if (envelope.type !== 'envelopeTypeTx' || envelope.value.tx.ext.type !== 'sorobanData')
      throw new Error('no Soroban data');
    expect(inner.fee).toBe('0');
    expect(envelope.value.tx.ext.value.resourceFee).toBe(HIGH_FEE);
    expect(bump.fee).toBe(String(HIGH_FEE + 2000n));
    expect(signedBy(inner) && signedBy(bump)).toBe(true);
    expect(hash).toBe(Buffer.from(bump.hash()).toString('hex'));
    expect(onSigned).toHaveBeenCalledWith(hash, Number(inner.timeBounds?.maxTime));
  });

  it('carries the simulated auth, footprint and resources into the inner transaction', async () => {
    const { server, sent } = testnet(HIGH_FEE);
    await call(server);
    const [bump] = sent;
    if (!(bump instanceof FeeBumpTransaction)) throw new Error('not a fee bump');
    const envelope = bump.innerTransaction.toEnvelope();
    const [op] = bump.innerTransaction.operations;
    if (
      envelope.type !== 'envelopeTypeTx' ||
      envelope.value.tx.ext.type !== 'sorobanData' ||
      op?.type !== 'invokeHostFunction'
    )
      throw new Error('not a Soroban call');
    const { resources } = envelope.value.tx.ext.value;
    expect(op.auth?.map((entry) => entry.toXdr('base64'))).toEqual([AUTH.toXdr('base64')]);
    expect(resources.footprint.readOnly.map((key) => key.toXdr('base64'))).toEqual([FOOTPRINT.toXdr('base64')]);
    expect([resources.instructions, resources.diskReadBytes, resources.writeBytes]).toEqual([123, 456, 789]);
  });

  it('passes on the error of a failed second simulation', async () => {
    const { server, sent, simulate } = testnet(HIGH_FEE);
    const first = simulate.getMockImplementation();
    if (!first) throw new Error('no simulation');
    simulate
      .mockImplementationOnce(first)
      .mockResolvedValueOnce({ _parsed: true, id: '1', latestLedger: 1, events: [], error: 'Error(Contract, #6)' });
    await expect(call(server)).rejects.toThrow('Error(Contract, #6)');
    expect(sent).toEqual([]);
  });

  it('sends nothing that would leave the account under 2,000 XLM', async () => {
    const { server, sent } = testnet(HIGH_FEE, 'PENDING', HIGH_FEE + 2000n + 19_999_999_999n);
    const onSigned = vi.fn();
    await expect(call(server, signer, onSigned)).rejects.toThrow(
      "Paying Stellar's fee of 931 XLM would leave this account under the 2,000 XLM it keeps back for later sends. Nothing was sent.",
    );
    expect(sent).toEqual([]);
    expect(onSigned).not.toHaveBeenCalled();
  });

  it('sends when exactly 2,000 XLM stays behind', async () => {
    const { server, sent } = testnet(HIGH_FEE, 'PENDING', HIGH_FEE + 2000n + 20_000_000_000n);
    await call(server);
    expect(sent).toHaveLength(1);
  });

  it('sends nothing above 2,000 XLM', async () => {
    const { server, sent } = testnet(20_000_000_000n);
    const onSigned = vi.fn();
    await expect(call(server, signer, onSigned)).rejects.toThrow(
      "Stellar's storage fee for this is 2,001 XLM right now, above our limit of 2,000 XLM. Nothing was sent.",
    );
    expect(sent).toEqual([]);
    expect(onSigned).not.toHaveBeenCalled();
  });

  it('tells a wallet signer it cannot send this', async () => {
    const { server, sent } = testnet(HIGH_FEE);
    const signTransaction = vi.fn();
    await expect(call(server, { publicKey: () => signer.publicKey(), signTransaction })).rejects.toThrow(
      "Stellar's storage fee is too high right now for a wallet to send this. Try again later.",
    );
    expect(signTransaction).not.toHaveBeenCalled();
    expect(sent).toEqual([]);
  });

  it('says in words that the account cannot pay, and keeps the code', async () => {
    const { server } = testnet(HIGH_FEE, 'ERROR');
    const failure = await call(server).catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(RejectedError);
    expect(failure).toMatchObject({
      code: 'txInsufficientBalance',
      message: "The account does not hold enough XLM to pay Stellar's fee of 931 XLM. Nothing was sent.",
    });
  });

  it('leaves a fee that fits on the normal path', async () => {
    const { server, sent, simulate } = testnet(1_000_000n);
    await call(server);
    expect(sent[0]).not.toBeInstanceOf(FeeBumpTransaction);
    expect(sent[0]?.fee).toBe('2000000');
    expect(simulate).toHaveBeenCalledTimes(1);
  });
});
