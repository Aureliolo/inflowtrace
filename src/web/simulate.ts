import { rpc, scValToNative, type Account, type Transaction, type xdr } from '@stellar/stellar-sdk';
import { amountHtml, escapeHtml, type StrayItem } from '../demo/page.ts';
import { plainSettleError, createSettler } from '../refund/stellar.ts';
import type { RemoteSigner } from '../relayer/stellar.ts';
import { actionsOf, labelOf, perform, suggestsFirst, type StrayAction } from './actions.ts';

export type Simulation = { ok: true; events: string[]; fee: string } | { ok: false; message: string; unavailable?: true };

type Server = Pick<rpc.Server, 'getAccount' | 'simulateTransaction'>;

const STROOPS = 10_000_000n;
const stop = new Error('Simulation done, nothing is sent.');

function eventText(event: xdr.DiagnosticEvent): string | undefined {
  const { topics, data: value } = event.event.body.v0;
  const [name] = topics.map((t) => scValToNative(t) as unknown);
  const data = scValToNative(value) as unknown;
  const fields = typeof data === 'object' && data !== null ? (data as Record<string, unknown>) : {};
  const amount = typeof fields['amount'] === 'bigint' ? `${amountHtml(fields['amount'])} USDC` : 'an amount';
  if (name === 'refunded') return `Refunded: ${amount} would be burned back to the payer.`;
  if (name === 'credited') return `Credited: ${amount} would be booked to customer ${escapeHtml(String(fields['customer_id']))}.`;
  return undefined;
}

export async function trySettlement(action: StrayAction, item: StrayItem, server: Server, treasury: string, source: string, networkPassphrase: string): Promise<Simulation> {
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
  const refuse = (): Promise<never> => Promise.reject(new Error('A simulation sends nothing.'));
  const settler = createSettler({
    server: {
      getAccount: (address: string): Promise<Account> => track(() => server.getAccount(address)),
      async prepareTransaction(tx: Transaction): Promise<Transaction> {
        simulated = await track(() => server.simulateTransaction(tx));
        throw stop;
      },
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
  if (simulated === undefined) return { ok: false, message: outcome.ok ? 'The simulation did not run.' : outcome.message };
  if (rpc.Api.isSimulationError(simulated)) return { ok: false, message: plainSettleError(simulated.error) };
  const events = simulated.events.flatMap((e) => eventText(e) ?? []);
  const fee = (BigInt(simulated.minResourceFee) / STROOPS).toString() + '.' + (BigInt(simulated.minResourceFee) % STROOPS).toString().padStart(7, '0');
  return { ok: true, events, fee };
}

function feeHtml(fee: string): string {
  const [whole = '0', fraction = ''] = fee.split('.');
  const tenThousandths = (BigInt(whole + fraction.padEnd(7, '0').slice(0, 7)) + 500n) / 1000n;
  const exact = tenThousandths === 0n && /[1-9]/.test(fraction);
  const rounded = `${String(tenThousandths / 10_000n)}.${String(tenThousandths % 10_000n).padStart(4, '0')}`.replace(/0+$/, '').replace(/\.$/, '.0');
  return `<span title="${escapeHtml(fee)}">${exact ? escapeHtml(fee.replace(/0+$/, '')) : rounded}</span>`;
}

export function trialRuns(): { start(tx: string): () => boolean; clear(): void; keepOnly(results: ReadonlyMap<string, string>): void } {
  const current = new Map<string, symbol>();
  return {
    start(tx) {
      const run = Symbol(tx);
      current.set(tx, run);
      return () => current.get(tx) === run;
    },
    clear: () => { current.clear(); },
    keepOnly(results) {
      for (const tx of current.keys()) if (!results.has(tx)) current.delete(tx);
    },
  };
}

export function forgetChanged(results: Map<string, string>, seen: Map<string, string>, items: readonly StrayItem[]): void {
  for (const { deposit, state } of items) {
    if (seen.has(deposit.txHash) && seen.get(deposit.txHash) !== state) results.delete(deposit.txHash);
    seen.set(deposit.txHash, state);
  }
}

export function simulationHtml(result: Simulation): string {
  const note = 'This was a simulation on the live testnet contract. Nothing was sent and nothing changed.';
  if (!result.ok && result.unavailable) return `<span class="bad">The simulation could not run. ${escapeHtml(result.message)}</span> Nothing was sent and nothing changed.`;
  if (!result.ok) return `<span class="bad">The treasury would refuse: ${escapeHtml(result.message)}</span> ${note}`;
  const events = result.events.length ? `<ul>${result.events.map((e) => `<li>${e}</li>`).join('')}</ul>` : '';
  return `The treasury would accept this settlement once a listed approver signs it. The simulation runs as the treasury's approver and checks no signature. Estimated network fee ${feeHtml(result.fee)} XLM.${events}${note}`;
}

export function trialPanel(item: StrayItem, register: (action: StrayAction) => string, results: ReadonlyMap<string, string> = new Map()): string {
  const buttons = actionsOf(item).map((a, i) => {
    const id = register(a);
    return `<button type="button" class="btn" data-try="${id}">Try this settlement: ${escapeHtml(labelOf(a, item, i === 0 && suggestsFirst(item)))}</button>`;
  });
  return buttons.length ? `<p class="actions">${buttons.join(' ')}</p><div class="trial" data-tx="${escapeHtml(item.deposit.txHash)}" aria-live="polite">${results.get(item.deposit.txHash) ?? ''}</div>` : '';
}
