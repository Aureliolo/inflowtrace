import './polyfill.ts';
import customersJson from '../../test/fixtures/demo/customers.json?raw';
import deploymentsJson from '../../docs/deployments.json?raw';
import { deskBody, escapeHtml } from '../demo/page.ts';
import { parseConfig } from './config.ts';
import { loadDesk, statusLine } from './desk-model.ts';
import { NAV, browserFetch, byId, control, mountStyle } from './shared.ts';

mountStyle();
const config = parseConfig(deploymentsJson, customersJson);
byId('app').innerHTML = `${NAV}
<p id="status" class="muted">Reading the testnet.</p>
<p><button id="refresh" type="button">Refresh</button></p>
<div id="desk"></div>`;

async function refresh(): Promise<void> {
  const button = control('refresh', HTMLButtonElement);
  button.disabled = true;
  byId('status').textContent = 'Reading the testnet.';
  try {
    const view = await loadDesk(browserFetch, config);
    byId('status').textContent = statusLine(view);
    byId('desk').innerHTML = deskBody(view.items, view.treasury, view.intro);
  } catch (error) {
    byId('status').innerHTML = `<span class="bad">The desk could not read the testnet: ${escapeHtml(error instanceof Error ? error.message : String(error))}</span>`;
  }
  button.disabled = false;
}

byId('refresh').addEventListener('click', () => void refresh());
void refresh();
