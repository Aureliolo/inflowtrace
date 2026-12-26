import {
  Account,
  Contract,
  FeeBumpTransaction,
  Keypair,
  Transaction,
  TransactionBuilder,
  nativeToScVal,
  rpc,
  scValToNative,
  xdr,
} from '@stellar/stellar-sdk';
import type { ReceiveClient } from './deliver.ts';

export interface RemoteSigner {
  publicKey(): string;
  signTransaction(tx: Transaction): Promise<Transaction>;
}

export interface StellarAccess {
  server: Pick<
    rpc.Server,
    | 'getAccount'
    | 'getAccountEntry'
    | 'prepareTransaction'
    | 'simulateTransaction'
    | 'sendTransaction'
    | 'pollTransaction'
  >;
  signer: Keypair | RemoteSigner;
  networkPassphrase: string;
  onAccepted?: () => Promise<void>;
}

export class RejectedError extends Error {
  readonly code: string | undefined;

  constructor(message: string, code?: string) {
    super(message);
    this.code = code;
  }
}

export class PlainError extends Error {}

export class FailedError extends PlainError {}

function rejectionCode(sent: rpc.Api.SendTransactionResponse): string | undefined {
  const result = sent.errorResult?.result;
  if (!result) return undefined;
  return result.type === 'txFailed' ? (result.results[0]?.type ?? result.type) : result.type;
}

export const VALID_SECONDS = 60;

export interface StellarOptions extends StellarAccess {
  receiver: string;
}

const MAX_FEE_XLM = 2000;
const MIN_LEFT_XLM = 2000;
const STROOPS_PER_XLM = 10_000_000;

const inXlm = (stroops: string): string => Math.ceil(Number(stroops) / STROOPS_PER_XLM).toLocaleString('en-GB');

// The SDK refuses a total fee above uint32 in a transaction's own fee field, so the fee goes on a fee bump, whose field is an int64.
async function feeBumped(
  server: StellarAccess['server'],
  signer: Keypair,
  networkPassphrase: string,
  built: Transaction,
): Promise<FeeBumpTransaction> {
  const simulated = await server.simulateTransaction(built);
  if (rpc.Api.isSimulationError(simulated)) throw new Error(simulated.error);
  const { ext, resources, resourceFee } = simulated.transactionData.build();
  const envelope = rpc
    .assembleTransaction(built, { ...simulated, transactionData: simulated.transactionData.setResourceFee('0') })
    .build()
    .toEnvelope();
  if (envelope.type !== 'envelopeTypeTx') throw new Error('The SDK assembled an unexpected transaction envelope.');
  const { sourceAccount, seqNum, cond, memo, operations } = envelope.value.tx;
  const data = new xdr.SorobanTransactionData({ ext, resources, resourceFee });
  const tx = new xdr.Transaction({
    sourceAccount,
    fee: 0,
    seqNum,
    cond,
    memo,
    operations,
    ext: xdr.TransactionExt.sorobanData(data),
  });
  const inner = new Transaction(
    xdr.TransactionEnvelope.envelopeTypeTx(new xdr.TransactionV1Envelope({ tx, signatures: [] })),
    networkPassphrase,
  );
  inner.sign(signer);
  const bump = TransactionBuilder.buildFeeBumpTransaction(signer, '1000', inner, networkPassphrase);
  if (Number(bump.fee) > MAX_FEE_XLM * STROOPS_PER_XLM) {
    throw new PlainError(
      `Stellar's storage fee for this is ${inXlm(bump.fee)} XLM right now, above our limit of ${MAX_FEE_XLM.toLocaleString('en-GB')} XLM. Nothing was sent.`,
    );
  }
  const { balance } = await server.getAccountEntry(signer.publicKey());
  if (balance - BigInt(bump.fee) < BigInt(MIN_LEFT_XLM * STROOPS_PER_XLM)) {
    throw new PlainError(
      `Paying Stellar's fee of ${inXlm(bump.fee)} XLM would leave this account under the ${MIN_LEFT_XLM.toLocaleString('en-GB')} XLM it keeps back for later sends. Nothing was sent.`,
    );
  }
  bump.sign(signer);
  return bump;
}

async function signedTransaction(
  { server, signer, networkPassphrase }: StellarAccess,
  built: Transaction,
): Promise<Transaction | FeeBumpTransaction> {
  let prepared: Transaction;
  try {
    prepared = await server.prepareTransaction(built);
  } catch (error) {
    if (!(error instanceof Error && error.message.includes('exceeds the maximum uint32 value'))) throw error;
    if (!(signer instanceof Keypair))
      throw new Error("Stellar's storage fee is too high right now for a wallet to send this. Try again later.", {
        cause: error,
      });
    return feeBumped(server, signer, networkPassphrase, built);
  }
  if (!(signer instanceof Keypair)) return signer.signTransaction(prepared);
  prepared.sign(signer);
  return prepared;
}

export async function invoke(
  access: StellarAccess,
  contract: string,
  method: string,
  args: xdr.ScVal[],
  onSigned?: (hash: string, expires: number) => void,
): Promise<{ hash: string; events: xdr.ContractEvent[]; value: unknown }> {
  const { server, signer, networkPassphrase } = access;
  const source: Account = await server.getAccount(signer.publicKey());
  const built = new TransactionBuilder(source, { fee: '1000000', networkPassphrase })
    .addOperation(new Contract(contract).call(method, ...args))
    .setTimeout(VALID_SECONDS)
    .build();
  const signed = await signedTransaction(access, built);
  const signedHash = Buffer.from(signed.hash()).toString('hex');
  const { timeBounds } = signed instanceof FeeBumpTransaction ? signed.innerTransaction : signed;
  onSigned?.(signedHash, Number(timeBounds?.maxTime ?? 0));
  const sent = await server.sendTransaction(signed);
  if (sent.status === 'ERROR') {
    const code = rejectionCode(sent);
    if (code === 'txInsufficientBalance' && signed instanceof FeeBumpTransaction) {
      throw new RejectedError(
        `The account does not hold enough XLM to pay Stellar's fee of ${inXlm(signed.fee)} XLM. Nothing was sent.`,
        code,
      );
    }
    throw new RejectedError(
      `Stellar rejected the transaction ${signedHash}${code === undefined ? '' : ` (${code})`}`,
      code,
    );
  }
  if (sent.status === 'TRY_AGAIN_LATER') {
    throw new RejectedError('Stellar is busy and did not take the transaction. Try again in a minute.');
  }
  await access.onAccepted?.();
  const done = await server.pollTransaction(sent.hash);
  if (done.status !== rpc.Api.GetTransactionStatus.SUCCESS) {
    const Kind = done.status === rpc.Api.GetTransactionStatus.FAILED ? FailedError : PlainError;
    throw new Kind(`Stellar transaction ${sent.hash} ended as ${done.status}`);
  }
  return {
    hash: sent.hash,
    events: done.events.contractEventsXdr.flat(),
    value: done.returnValue && (scValToNative(done.returnValue) as unknown),
  };
}

export interface PayClient {
  pay(customerId: bigint, amount: bigint, onSigned?: (hash: string) => void): Promise<string>;
}

export function createPayClient({ receiver, ...access }: StellarOptions): PayClient {
  return {
    pay: async (customerId, amount, onSigned) =>
      (
        await invoke(
          access,
          receiver,
          'pay',
          [
            nativeToScVal(access.signer.publicKey(), { type: 'address' }),
            nativeToScVal(customerId, { type: 'u64' }),
            nativeToScVal(amount, { type: 'i128' }),
          ],
          onSigned,
        )
      ).hash,
  };
}

export function createReceiveClient({ receiver, ...access }: StellarOptions): ReceiveClient {
  return {
    receive: (message, attestation) =>
      invoke(access, receiver, 'receive', [
        nativeToScVal(message, { type: 'bytes' }),
        nativeToScVal(attestation, { type: 'bytes' }),
      ]),
  };
}
