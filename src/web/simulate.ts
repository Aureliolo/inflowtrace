import { rpc, scValToNative, type Account, type Transaction, type xdr } from '@stellar/stellar-sdk';
import { amountHtml, escapeHtml, type StrayItem } from '../demo/page.ts';
import { plainSettleError, createSettler } from '../refund/stellar.ts';
import type { RemoteSigner } from '../relayer/stellar.ts';
import { perform, type StrayAction } from './actions.ts';

export type Simulation = { ok: true; events: string[] } | { ok: false; message: string; unavailable?: true };

type Server = Pick<rpc.Server, 'getAccount' | 'simulateTransaction'>;

const stop = new Error('Check done, nothing is sent.');

function eventText(event: xdr.DiagnosticEvent): string | undefined {
  const { topics, data: value } = event.event.body.v0;
  const [name] = topics.map((t) => scValToNative(t) as unknown);
  const data = scValToNative(value) as unknown;
  const fields = typeof data === 'object' && data !== null ? (data as Record<string, unknown>) : {};
  const amount = typeof fields['amount'] === 'bigint' ? `${amountHtml(fields['amount'])} USDC` : 'an amount';
  if (name === 'refunded') return `Refund: ${amount} would go back to the sender.`;
  if (name === 'credited')
    return `Credit: ${amount} would be booked to Customer ${escapeHtml(String(fields['customer_id']))}.`;
  return undefined;
}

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
  if (rpc.Api.isSimulationError(simulated)) return { ok: false, message: plainSettleError(simulated.error) };
  const events = simulated.events.flatMap((e) => eventText(e) ?? []);
  return { ok: true, events };
}

export function trialRuns(): {
  start(tx: string): () => boolean;
  clear(): void;
  keepOnly(results: ReadonlyMap<string, string>): void;
} {
  const current = new Map<string, symbol>();
  return {
    start(tx) {
      const run = Symbol(tx);
      current.set(tx, run);
      return () => current.get(tx) === run;
    },
    clear: () => {
      current.clear();
    },
    keepOnly(results) {
      for (const tx of current.keys()) if (!results.has(tx)) current.delete(tx);
    },
  };
}

export function forgetChanged(
  results: Map<string, string>,
  seen: Map<string, string>,
  items: readonly StrayItem[],
): void {
  for (const { deposit, state } of items) {
    if (seen.has(deposit.txHash) && seen.get(deposit.txHash) !== state) results.delete(deposit.txHash);
    seen.set(deposit.txHash, state);
  }
}

const NOTHING_SENT = 'Nothing was sent.';

export function simulationHtml(result: Simulation): string {
  if (!result.ok && result.unavailable)
    return `<span class="bad">The check could not run. ${escapeHtml(result.message)}</span> ${NOTHING_SENT}`;
  if (!result.ok)
    return `<span class="bad">The treasury would refuse: ${escapeHtml(result.message)}</span> ${NOTHING_SENT}`;
  const what = result.events.length ? result.events.join(' ') : 'The treasury would accept this.';
  return `<div>${what}</div><div>This was only a check. ${NOTHING_SENT}</div>`;
}
