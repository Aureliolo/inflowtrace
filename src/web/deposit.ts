import './polyfill.ts';
import customersJson from '../../data/customers.json?raw';
import deploymentsJson from '../../data/deployments.json?raw';
import snapshotJson from '../../data/desk-snapshot.json?raw';
import { parseDeposits } from '../recovery/load.ts';
import { parseConfig } from './config.ts';
import { LookupFailed, isTxHash, lookUp, sourceTime, type Reads } from './deposit-model.ts';
import { badHashHtml, failureHtml, loadingHtml, pageHtml, resultHtml } from './deposit-view.ts';
import { ICONS } from './icons.ts';
import { pacedFetch } from './iris.ts';
import { byId, initTheme, irisFetch, rpcFetch } from './shared.ts';

const config = parseConfig(deploymentsJson, customersJson);
const tx = (new URLSearchParams(location.search).get('tx') ?? '').trim();
const reads: Reads = { iris: pacedFetch(irisFetch), rpc: rpcFetch, sourceTime };

initTheme();
byId('app').innerHTML = ICONS + pageHtml(tx);
const result = byId('result');

async function show(): Promise<void> {
  result.innerHTML = loadingHtml;
  try {
    const found = await lookUp(reads, config, tx.toLowerCase(), parseDeposits(snapshotJson));
    result.innerHTML = resultHtml(found);
  } catch (error) {
    if (!(error instanceof LookupFailed)) throw error;
    result.innerHTML = failureHtml(error.failure);
  }
}

if (isTxHash(tx)) await show();
else if (tx !== '') result.innerHTML = badHashHtml;
