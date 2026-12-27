import { CHAINS, type ChainName } from '../burn/chains.ts';
import { depositAddress } from '../deposit/address.ts';
import { depositFactoryOn, type Deployments } from '../deploy/record.ts';
import { escapeHtml } from '../desk/html.ts';
import type { PaidInvoice } from '../recovery/analyse.ts';
import { exactIfRounded, formatRounded, formatUsdc, joinList } from '../recovery/format.ts';
import type { Customer } from '../recovery/types.ts';
import { muxedContractAddress } from '../strkey.ts';
import { MERCHANT_NAME, type WebConfig } from './config.ts';
import { icon } from './icons.ts';
import { billed, exactText, fromStellarUnits, linkProblem, toStellarUnits } from './pay-model.ts';
import {
  asOfHtml,
  customerInvoices,
  dateOf,
  rowAmount,
  SETTLES,
  statusBadge,
  usdc,
  type PaymentRow,
} from './payments.ts';
import { qrHtml } from './qr.ts';
import { byId, control, copyHtml, shortId } from './shared.ts';
import { customerCell, who } from './stray-rows.ts';

const CHAIN_LIST = Object.keys(CHAINS) as ChainName[];
const COUNTED: ReadonlySet<PaymentRow['status']> = new Set(['Matched', 'Matched by hand']);
const RECENT = 5;

const issuedOf = ({ customerIds }: Deployments, customers: readonly Customer[]): Customer[] =>
  customers.filter((c) => customerIds === undefined || customerIds.includes(String(c.id)));

export const payLinkButton = (id = ''): string =>
  `<button class="btn" type="button" data-paylink="${escapeHtml(id)}">Create pay link</button>`;

function depositDetails(deployments: Deployments, id: bigint): { label: string; address: string }[] {
  const chains = new Map<string, ChainName[]>();
  for (const chain of CHAIN_LIST) {
    const factory = depositFactoryOn(deployments, chain);
    if (factory === undefined) continue;
    const address = depositAddress(factory, id);
    chains.set(address, [...(chains.get(address) ?? []), chain]);
  }
  return [...chains].map(([address, names]) => ({
    address,
    label: `${joinList(names.map((chain) => CHAINS[chain].label))} deposit address`,
  }));
}

function recentHtml(rows: readonly PaymentRow[], find: string): string {
  if (rows.length === 0) return '';
  const lines = rows
    .slice(0, RECENT)
    .map(
      (row) =>
        `<li><span class="muted">${dateOf(row.time)}</span>` +
        `<b class="num">${rowAmount(row)}</b>${statusBadge(row)}</li>`,
    );
  const rest =
    rows.length > RECENT
      ? `<p class="hint">Latest ${String(RECENT)} of ${String(rows.length)} payments. ` +
        `<a href="#payments" data-find="${escapeHtml(find)}">See all in Payments</a></p>`
      : '';
  return `<h3>Last payments (UTC)</h3><ul class="recent">${lines.join('')}</ul>${rest}`;
}

const billedText = (units: bigint): string =>
  exactIfRounded(units, formatRounded(units)) === undefined ? usdc(units) : `${exactText(units)} USDC`;

const invoiceList = (title: string, items: readonly PaidInvoice[], note: (item: PaidInvoice) => string): string =>
  items.length === 0
    ? ''
    : `<h3>${title}</h3><ul class="recent">` +
      items
        .map(
          (item) =>
            `<li>${escapeHtml(item.invoice.reference)}<b class="num">${billedText(item.invoice.amount)}</b>${note(item)}</li>`,
        )
        .join('') +
      `</ul>`;

const paidNote = ({ covered }: PaidInvoice): string =>
  `<span class="muted">Paid${covered === undefined ? '' : `, ${MERCHANT_NAME} covered the ${formatUsdc(covered)} USDC transfer fee`}</span>`;

export function customersHtml(
  deployments: Deployments,
  customers: readonly Customer[],
  rows: readonly PaymentRow[],
  saved?: number,
): string {
  const { treasury } = deployments;
  const issued = issuedOf(deployments, customers);
  if (issued.length === 0)
    return `<div class="tbl"><div class="empty">${icon('wallet')}<b>No customers yet</b></div></div>`;
  const body = issued.map((c, i) => {
    const own = rows.filter((row) => row.customerId === c.id).toSorted((a, b) => b.time - a.time);
    const paid = own.filter((row) => SETTLES.has(row.status));
    const total = paid.filter((row) => COUNTED.has(row.status)).reduce((sum, row) => sum + row.amount, 0n);
    const last = Math.max(0, ...paid.map((row) => row.time));
    const addresses = depositDetails(deployments, c.id);
    const stellar = muxedContractAddress(treasury.id, c.id);
    const id = `c${String(i)}`;
    const name = who(c.id, customers);
    const { open: invoices, settled } = customerInvoices(c, own);
    const references = [...invoices, ...settled.map((item) => item.invoice)].map((invoice) => invoice.reference);
    const owed = invoices.reduce((sum, invoice) => sum + invoice.amount, 0n);
    const detail = (label: string, address: string, extra = ''): string =>
      `<dt>${label}</dt><dd class="addr">${copyHtml(address, label)}${extra}</dd>`;
    const search = [`Customer ${String(c.id)}`, c.label, ...addresses.map((a) => a.address), ...references].join(' ');
    return (
      `<tr data-search="${escapeHtml(search)}" data-cid="${String(c.id)}"><td>` +
      `<button class="xb" type="button" aria-expanded="false" aria-controls="${id}">` +
      `${icon('chev')}${customerCell(name)}</button></td><td class="hide-sm mono">${shortId(stellar)}</td><td class="num">` +
      (paid.length === 0 ? '<span class="muted">No payments yet</span>' : `<b>${usdc(total)}</b>`) +
      `</td><td class="hide-sm num">${String(paid.length)}</td><td class="hide-sm num">` +
      (invoices.length === 0 ? 'None' : billedText(owed)) +
      `</td><td class="hide-sm muted">${last > 0 ? dateOf(last) : 'None'}</td></tr><tr class="ex" id="${id}" hidden>` +
      `<td colspan="6">${payLinkButton(String(c.id))}` +
      invoiceList(
        'Open invoices',
        invoices.map((invoice) => ({ invoice })),
        () => '',
      ) +
      (invoices.length > 0 && deployments.sandbox !== undefined
        ? '<p class="hint">Test mode credits are not counted here.</p>'
        : '') +
      invoiceList('Paid invoices', settled, paidNote) +
      recentHtml(own, name.name ?? name.customer) +
      `<h3>Addresses</h3><dl class="kv">` +
      addresses.map((a) => detail(a.label, a.address)).join('') +
      detail(
        'Stellar address',
        stellar,
        `<a href="#treasury" data-go="treasury">Routes into the treasury ${shortId(treasury.id)}</a>`,
      ) +
      `</dl></td></tr>`
    );
  });
  return (
    (saved === undefined ? '' : `<p class="recon">${asOfHtml(saved)} Totals are from the last saved data.</p>`) +
    `<div class="tbl"><table class="cust"><thead><tr><th>Customer</th><th class="hide-sm">Stellar address</th>` +
    `<th>Matched</th><th class="hide-sm">Payments</th><th class="hide-sm">Open invoices</th>` +
    `<th class="hide-sm">Last payment (UTC)</th></tr></thead><tbody>${body.join('')}</tbody></table>` +
    `<div class="empty" data-none hidden><b>No customers match</b>` +
    `<button class="btn" type="button" data-clear-search>Clear search</button></div></div>`
  );
}

export function payLinkDialog({ deployments, customers }: WebConfig): string {
  const choices = issuedOf(deployments, customers)
    .map((c) => {
      const { customer, name } = who(c.id, customers);
      return (
        `<button type="button" data-customer="${String(c.id)}" aria-pressed="false">` +
        `${escapeHtml(name === undefined ? customer : `${name} (${String(c.id)})`)}</button>`
      );
    })
    .join('');
  return (
    `<dialog id="pay-link-dialog" aria-labelledby="pay-link-title"><div class="plink">` +
    `<h2 id="pay-link-title">Create pay link</h2>` +
    `<div class="fld"><span>Customer</span><div class="seg" id="pay-link-customer" role="group" aria-label="Customer">` +
    `${choices}</div></div><div id="pay-link-invoices"></div><div class="fld"><label for="pay-link-amount">Amount (USDC)</label>` +
    `<input id="pay-link-amount" inputmode="decimal" autocomplete="off"></div>` +
    `<div id="pay-link-out" aria-live="polite"></div></div></dialog>`
  );
}

export function payLinkInvoices(
  { customers }: WebConfig,
  rows: readonly PaymentRow[],
  customerId: string,
  picked?: string,
): string {
  const customer = customers.find((c) => String(c.id) === customerId);
  const { open } = customer ? customerInvoices(customer, rows) : { open: [] };
  if (open.length === 0) return '';
  const choices = open
    .filter((invoice, i) => open.findIndex((other) => other.amount === invoice.amount) === i)
    .map(
      ({ reference, amount }) =>
        `<button type="button" data-invoice="${escapeHtml(reference)}" data-amount="${fromStellarUnits(amount)}" ` +
        `aria-pressed="${String(reference === picked)}">${escapeHtml(reference)}, ${exactText(amount)} USDC</button>`,
    )
    .join('');
  return `<div class="fld"><span>Open invoice</span><div class="seg" role="group" aria-label="Open invoice">${choices}</div></div>`;
}

const payLinkFoot = (copy: string): string =>
  `<div class="dfoot"><button class="btn" type="button" id="pay-link-close">Close</button>${copy}</div>`;

const noLink = (tone: string, reason: string): string =>
  `<p class="${tone}" id="pay-link-why">${escapeHtml(reason)}</p>` +
  payLinkFoot(
    '<button class="btn primary" type="button" aria-disabled="true" aria-describedby="pay-link-why">Copy link</button>',
  );

export function payLinkHtml(
  config: WebConfig,
  base: string,
  customerId: string,
  amount: string,
  invoice?: string,
): string {
  const value = amount.trim();
  if (value === '') return noLink('hint', 'Enter an amount to get the link.');
  const problem = linkProblem({ customerId, amount: value }, config, 'The amount');
  if (problem !== undefined) return noLink('res warn', problem);
  const query = new URLSearchParams({ id: customerId, amount: value });
  if (invoice !== undefined) {
    const [first, second] = billed(config, customerId, toStellarUnits(value));
    if (first?.reference !== invoice || second) query.set('invoice', invoice);
  }
  const url = new URL(`pay.html?${query.toString()}`, base).href;
  return (
    `<p class="mono">${escapeHtml(url)}</p>` +
    `<details class="dt"><summary>${icon('chev')}Show QR code</summary>${qrHtml(url, 'QR code for the pay link')}</details>` +
    payLinkFoot(`<button class="btn primary" type="button" data-copy="${escapeHtml(url)}">Copy link</button>`)
  );
}

export function mountPayLink(config: WebConfig, rows: () => readonly PaymentRow[]): void {
  document.body.insertAdjacentHTML('beforeend', payLinkDialog(config));
  const dialog = control('pay-link-dialog', HTMLDialogElement);
  const amount = control('pay-link-amount', HTMLInputElement);
  const choices = [...byId('pay-link-customer').querySelectorAll<HTMLElement>('button')];
  let customer = '';
  let invoice: string | undefined;
  const show = (): void => {
    for (const choice of choices) choice.setAttribute('aria-pressed', String(choice.dataset['customer'] === customer));
    byId('pay-link-invoices').innerHTML = payLinkInvoices(config, rows(), customer, invoice);
    byId('pay-link-out').innerHTML = payLinkHtml(config, location.href, customer, amount.value, invoice);
  };
  amount.addEventListener('input', () => {
    invoice = undefined;
    show();
  });
  byId('pay-link-invoices').addEventListener('click', ({ target }) => {
    if (!(target instanceof HTMLElement) || target.dataset['invoice'] === undefined) return;
    invoice = target.dataset['invoice'];
    amount.value = target.dataset['amount'] ?? '';
    show();
    byId('pay-link-invoices').querySelector<HTMLElement>('[aria-pressed="true"]')?.focus();
  });
  byId('pay-link-out').addEventListener('click', ({ target }) => {
    if (target instanceof Element && target.closest('#pay-link-close')) dialog.close();
  });
  byId('pay-link-customer').addEventListener('click', ({ target }) => {
    if (!(target instanceof HTMLElement) || target.dataset['customer'] === undefined) return;
    customer = target.dataset['customer'];
    if (invoice !== undefined) amount.value = '';
    invoice = undefined;
    show();
  });
  document.addEventListener('click', ({ target }) => {
    const opener = target instanceof Element ? target.closest<HTMLElement>('[data-paylink]') : null;
    if (!opener) return;
    const picked = opener.dataset['paylink'];
    customer = picked === undefined || picked === '' ? (choices[0]?.dataset['customer'] ?? '') : picked;
    amount.value = '';
    invoice = undefined;
    show();
    dialog.showModal();
  });
}
