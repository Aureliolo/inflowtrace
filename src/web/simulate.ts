import { rpc, type Account, type Transaction } from '@stellar/stellar-sdk';
import type { StrayItem } from '../desk/html.ts';
import { plainSettleError, createSettler, refusalCode } from '../refund/stellar.ts';
import type { RemoteSigner } from '../relayer/stellar.ts';
import { perform, type StrayAction } from './actions.ts';

export type Simulation = { ok: true } | { ok: false; message: string; code?: string; unavailable?: true };

type Server = Pick<rpc.Server, 'getAccount' | 'simulateTransaction'>;

const stop = new Error('Check done, nothing is sent.');

export async function trySettlement(
  action: StrayAction,
  item: StrayItem,
  server: Server,
  treasury: string,
  source: string,
  networkPassphrase: string,
): Promise<Simulation> {
  let simulated: rpc.Api.SimulateTransactionResponse | undefined;
  let unreachable: true | undefined;
  const track = async <T>(call: () => Promise<T>): Promise<T> => {
    try {
      return await call();
    } catch (e) {
      unreachable = true;
      throw e;
    }
  };
  const signer: RemoteSigner = { publicKey: () => source, signTransaction: () => Promise.reject(stop) };
  const refuse = (): Promise<never> => Promise.reject(new Error('A check sends nothing.'));
  const settler = createSettler({
    server: {
      getAccount: (address: string): Promise<Account> => track(() => server.getAccount(address)),
      async prepareTransaction(tx: Transaction): Promise<Transaction> {
        simulated = await track(() => server.simulateTransaction(tx));
        throw stop;
      },
      simulateTransaction: refuse,
      getAccountEntry: refuse,
      sendTransaction: refuse,
      pollTransaction: refuse,
      getTransaction: refuse,
    },
    signer,
    networkPassphrase,
    treasury,
  });
  const outcome = await perform(action, item, settler);
  if (unreachable) return { ok: false, unavailable: true, message: 'The testnet could not be reached.' };
  if (simulated === undefined) return { ok: false, message: outcome.ok ? 'The check did not run.' : outcome.message };
  if (rpc.Api.isSimulationError(simulated)) {
    const code = refusalCode(simulated.error);
    return { ok: false, message: plainSettleError(simulated.error), ...(code !== undefined && { code }) };
  }
  return { ok: true };
}

export function trialRuns(): {
  start(tx: string): () => boolean;
} {
  const current = new Map<string, symbol>();
  return {
    start(tx) {
      const run = Symbol(tx);
      current.set(tx, run);
      return () => current.get(tx) === run;
    },
  };
}
