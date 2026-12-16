import './polyfill.ts';
import customersJson from '../../test/fixtures/demo/customers.json?raw';
import deploymentsJson from '../../docs/deployments.json?raw';
import approversJson from '../../docs/approvers.json?raw';
import { DESK_TITLE, deskBody, escapeHtml } from '../demo/page.ts';
import { parseConfig } from './config.ts';
import { parseApprovals, parseApprovers } from '../recovery/approve.ts';
import type { Decision } from '../recovery/decide.ts';
import { arrange, loadDesk, statusLine, type DeskView } from './desk-model.ts';
import { cachedLookup, irisLookup } from './iris.ts';
import { NAV, browserFetch, byId, control, mountStyle } from './shared.ts';

mountStyle();
const config = parseConfig(deploymentsJson, customersJson);
const lookup = cachedLookup(irisLookup((url) => fetch(url)), sessionStorage);
const approvers = parseApprovers(approversJson);
let approvals: Decision[] = [];
let current: DeskView | undefined;
let approvalsVersion = 0;

byId('app').innerHTML = `${NAV}
${DESK_TITLE}
<p id="status" class="muted">Reading the testnet.</p>
<p><button id="refresh" type="button">Refresh</button></p>
<p class="muted">The signed approvals of the demo are in test/fixtures/demo/approvals.json in the repo. Load that file to see the stray it approves.</p>
<p><label>Approvals file (read here, never uploaded)<input id="approvals" type="file" accept="application/json,.json"></label></p>
<p id="approvals-status" class="muted"></p>
<div id="desk"></div>`;

function show(view: DeskView): void {
  byId('status').textContent = statusLine(view);
  byId('desk').innerHTML = deskBody(view.items, view.treasury, view.intro);
}

async function refresh(): Promise<void> {
  const button = control('refresh', HTMLButtonElement);
  button.disabled = true;
  byId('status').textContent = 'Reading the testnet.';
  try {
    const version = approvalsVersion;
    const view = await loadDesk(browserFetch, config, undefined, { approvals, approvers, lookup });
    current = version === approvalsVersion ? view : { ...view, items: await arrange(view.deposits, config, { approvals, approvers, lookup }) };
    show(current);
  } catch (error) {
    byId('status').innerHTML = `<span class="bad">The desk could not read the testnet: ${escapeHtml(error instanceof Error ? error.message : String(error))}</span>`;
  }
  button.disabled = false;
}

async function loadApprovals(): Promise<void> {
  const file = control('approvals', HTMLInputElement).files?.[0];
  const note = byId('approvals-status');
  if (!file) return;
  try {
    approvals = parseApprovals(await file.text());
    approvalsVersion += 1;
    if (current) {
      current = { ...current, items: await arrange(current.deposits, config, { approvals, approvers, lookup }) };
      show(current);
    }
    note.textContent = `Read ${String(approvals.length)} approval records from ${file.name}. Each signature is checked here against the approvers list.`;
  } catch (error) {
    note.innerHTML = `<span class="bad">That is not an approvals file: ${escapeHtml(error instanceof Error ? error.message : String(error))}</span>`;
  }
}

byId('approvals').addEventListener('change', () => void loadApprovals());
byId('refresh').addEventListener('click', () => void refresh());
void refresh();
