import { escapeHtml, when } from '../desk/html.ts';
import type { Delivery } from '../worker/send-lock.ts';
import { icon } from './icons.ts';

export async function readDeliveries(
  fetchFn: (url: string) => Promise<Response>,
  endpoint: string,
): Promise<Delivery[] | undefined> {
  try {
    const response = await fetchFn(endpoint);
    return response.ok ? ((await response.json()) as Delivery[]) : undefined;
  } catch {
    return undefined;
  }
}

function pretty(body: string): string {
  try {
    return JSON.stringify(JSON.parse(body), null, 2);
  } catch {
    return body;
  }
}

function heading(type: string): string {
  if (type === '') return 'Unreadable event';
  const words = type.replaceAll(/[._]+/g, ' ');
  return `${escapeHtml(words.charAt(0).toUpperCase() + words.slice(1))} <small class="mono muted">${escapeHtml(type)}</small>`;
}

function row({ id, type, at, valid, body }: Delivery): string {
  const badge = valid
    ? '<span class="badge ok">Signature valid</span>'
    : '<span class="badge bad">Signature invalid</span>';
  return (
    `<div class="det hist-row"><div class="hist-h"><span class="amt">` +
    `${heading(type)}</span>${badge}</div><div class="sub"><span>` +
    `${when({ ledgerTime: at })} UTC</span></div><details class="dt" id="delivery-${escapeHtml(id)}"><summary>` +
    `${icon('chev')}Details</summary><p class="mono muted">${escapeHtml(id)}</p><pre>${escapeHtml(pretty(body))}</pre></details></div>`
  );
}

const SHOWN = 3;

const list = (deliveries: readonly Delivery[]): string => `<div class="hist">${deliveries.map(row).join('')}</div>`;

const all = (older: readonly Delivery[]): string =>
  older.length === 0
    ? ''
    : `<details class="dt" id="deliveries-all"><summary>${icon('chev')}Show all</summary>${list(older)}</details>`;

export const deliveriesHtml = (deliveries: readonly Delivery[]): string =>
  `<details class="dt sec frame-sec" id="deliveries"><summary>${icon('chev')}Webhook deliveries</summary>` +
  '<p class="muted">The test signing secret is public, so anyone can post an event here, and "Signature valid" means only that it was signed with that secret.</p>' +
  (deliveries.length === 0
    ? '<p class="muted">No deliveries yet. The Worker also sends its Test mode events here, signed, on its one-minute run.</p>'
    : list(deliveries.slice(0, SHOWN)) + all(deliveries.slice(SHOWN))) +
  `</details>`;
