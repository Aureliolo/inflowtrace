import { rpc, scValToNative, type Account, type Transaction, type xdr } from '@stellar/stellar-sdk';
import { escapeHtml, type StrayItem } from '../demo/page.ts';
import { formatUsdc } from '../recovery/format.ts';
import { plainSettleError, createSettler } from '../refund/stellar.ts';
import type { RemoteSigner } from '../relayer/stellar.ts';
import { actionsOf, labelOf, perform, suggestsFirst, type StrayAction } from './actions.ts';

export type Simulation = { ok: true; events: string[]; fee: string } | { ok: false; message: string; unavailable?: true };

type Server = Pick<rpc.Server, 'getAccount' | 'simulateTransaction'>;

const STROOPS = 10_000_000n;
const stop = new Error('Simulation done, nothing is sent.');

/** A treasury settlement event in words. Token and diagnostic events are left out. */
function eventText(event: xdr.DiagnosticEvent): string | undefined {
  const { topics, data: value } = event.event.body.v0;
  const [name] = topics.map((t) => scValToNative(t) as unknown);
  const data = scValToNative(value) as unknown;
  const fields = typeof data === 'object' && data !== null ? (data as Record<string, unknown>) : {};
  const amount = typeof fields['amount'] === 'bigint' ? `${formatUsdc(fields['amount'])} USDC` : 'an amount';
  if (name === 'refunded') return `Refunded: ${amount} would be burned back to the payer.`;
  if (name === 'credited') return `Credited: ${amount} would be booked to customer ${String(fields['customer_id'])}.`;
  return undefined;
}

/** Runs the settle call for one stray as a simulation only, from a public account that signs nothing. The call is the one the Freighter path builds. */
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

export function simulationHtml(result: Simulation): string {
  const note = 'This was a simulation on the live testnet contract. Nothing was sent and nothing changed.';
  if (!result.ok && result.unavailable) return `<span class="bad">The simulation could not run. ${escapeHtml(result.message)}</span> Nothing was sent and nothing changed.`;
  if (!result.ok) return `<span class="bad">The treasury would refuse: ${escapeHtml(result.message)}</span> ${note}`;
  const events = result.events.length ? `<ul>${result.events.map((e) => `<li>${escapeHtml(e)}</li>`).join('')}</ul>` : '';
  return `The treasury would accept this settlement once a listed approver signs it. The simulation runs as the treasury's approver and checks no signature. Estimated network fee ${escapeHtml(result.fee)} XLM.${events}${note}`;
}

/** A try button for each settlement of an open stray, with the place its result appears. Open to every visitor, since a simulation needs no key. */
export function trialPanel(item: StrayItem, register: (action: StrayAction) => string): string {
  const buttons = actionsOf(item).map((a, i) => {
    const id = register(a);
    return `<button type="button" data-try="${id}">Try this settlement: ${escapeHtml(labelOf(a, item, i === 0 && suggestsFirst(item)))}</button>`;
  });
  return buttons.length ? `<p class="actions">${buttons.join(' ')}</p><p class="trial" aria-live="polite"></p>` : '';
}
