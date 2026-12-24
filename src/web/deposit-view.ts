import { CHAINS, STELLAR_EXPLORER } from '../burn/chains.ts';
import { escapeHtml } from '../demo/page.ts';
import { formatUsdc } from '../recovery/format.ts';
import { EXAMPLE_TX, type Failure, type Found, type State } from './deposit-model.ts';
import { icon, type IconName } from './icons.ts';
import { FOOT, brand, footer } from './pay-view.ts';
import { dateOf } from './payments.ts';
import { shortId } from './shared.ts';

export const pageHtml = (tx: string): string =>
  `<div class="co inv"><main class="right"><div class="rin">${brand('')}` +
  `<div class="sh"><h1>Find a deposit</h1></div><p class="muted">Paid and cannot see the money? Look it up here.</p>` +
  `<form class="find" action="deposit.html" method="get"><div class="fld"><label for="tx">Source transaction hash</label>` +
  `<input class="mono" id="tx" name="tx" value="${escapeHtml(tx)}" required pattern="\\s*0x[0-9a-fA-F]{64}\\s*" ` +
  `title="0x and 64 hex digits" placeholder="0x…" autocomplete="off" spellcheck="false" aria-describedby="tx-hint">` +
  `<p class="hint" id="tx-hint">0x and 64 hex digits, from the wallet or network you paid on.</p></div>` +
  `<button class="btn primary" type="submit">${icon('search')}Find</button></form>` +
  `<p class="hint"><a href="deposit.html?tx=${EXAMPLE_TX}">Try an example</a></p>` +
  `<div id="result" role="status"></div></div></main>${footer(FOOT)}</div>`;

export const loadingHtml = '<p class="live"><span class="spin" aria-hidden="true"></span> Looking for the payment.</p>';

export const badHashHtml = `<div class="res bad" role="alert">${icon('alert')}<span>That is not a transaction hash. It is 0x and 64 hex digits.</span></div>`;

type Tone = 'ok' | 'warn' | 'bad' | 'info';

const CHECK_AGAIN = 'Check again';

const again = (label: string): string => `<div class="acts"><a class="btn" href="">${label}</a></div>`;

const status = (tone: Tone, name: IconName, title: string, text: string, body = ''): string =>
  `<div class="stat"><div class="sh"><span class="badge-i ${tone}">${icon(name)}</span><h2>${title}</h2></div>` +
  `<p class="muted">${text}</p>${body}</div>`;

const HELD_ID = 'The payment named no ID, or an ID that does not exist. ';
const REVIEW = 'A person at the business reviews it, and nothing is lost.';

function headline(state: State): [Tone, IconName, string, string] {
  switch (state.kind) {
    case 'not-found':
      return [
        'info',
        'clock',
        'Not found yet',
        'A transfer can take a few minutes to show. A payment to a deposit address or from an exchange is not found ' +
          'by your own hash, so contact the business.',
      ];
    case 'elsewhere':
      return ['warn', 'alert', 'This transfer did not go to this business.', 'Check the hash, or ask who you paid.'];
    case 'confirming':
      return ['info', 'clock', 'Confirming on the source network', 'The payment is seen and not yet final.'];
    case 'on-the-way':
      return ['info', 'clock', 'On its way to Stellar', 'The payment is confirmed and has not arrived yet.'];
    case 'arrived':
      return [
        'info',
        'info',
        'Arrived on Stellar',
        'This page can no longer read what happened next. Ask the business.',
      ];
    case 'credited':
      return ['ok', 'check', `Credited to customer ID ${escapeHtml(state.customerId)}`, 'Nothing more to do.'];
    case 'held':
      return ['warn', 'alert', 'Held for review', (state.unknownId ? HELD_ID : '') + REVIEW];
    case 'by-hand':
      return ['ok', 'check', 'Credited by hand', 'A person at the business credited this payment.'];
    case 'refunded':
      return ['ok', 'back', 'Refunded to the sender', 'The business sent the money back to the paying wallet.'];
  }
}

const row = (label: string, value: string): string => `<div class="row"><dt>${label}</dt><dd>${value}</dd></div>`;

const txLink = (base: string, tx: string): string =>
  `<a class="mono" href="${escapeHtml(base + tx)}" target="_blank" rel="noreferrer noopener">${escapeHtml(shortId(tx))}</a>`;

function details({ state, transfer, deposit, time }: Found): string {
  if (!transfer) return '';
  const chain = CHAINS[transfer.chain];
  const source = row('Source transaction', txLink(chain.explorer, transfer.tx));
  const network = row('Source network', chain.label);
  if (state.kind === 'elsewhere') return `<dl class="ot">${network}${source}</dl>`;
  const amount = deposit?.amount ?? transfer.amount;
  const named = deposit?.hookCustomerId ?? transfer.customerId;
  const stellar = deposit?.txHash ?? transfer.arrivedTx;
  return (
    '<dl class="ot">' +
    (amount === undefined ? '' : row('Amount', `${formatUsdc(amount)} USDC`)) +
    network +
    row('Customer ID on the payment', named === undefined ? 'None' : String(named)) +
    (time === undefined ? '' : row('Time', `${dateOf(time)} UTC`)) +
    (transfer.target
      ? row('Paid into', transfer.target.kind === 'test' ? 'Test mode treasury' : 'Main treasury')
      : '') +
    source +
    (stellar === undefined ? '' : row('Stellar transaction', txLink(STELLAR_EXPLORER, stellar))) +
    (state.kind === 'refunded' && state.refund
      ? row('Refund transaction', txLink(state.refund.url.slice(0, -state.refund.tx.length), state.refund.tx))
      : '') +
    '</dl>'
  );
}

const WAITING: readonly State['kind'][] = ['not-found', 'confirming', 'on-the-way', 'arrived'];

export function resultHtml(found: Found): string {
  const { kind } = found.state;
  return status(...headline(found.state), details(found) + (WAITING.includes(kind) ? again(CHECK_AGAIN) : ''));
}

const FAILURES: Record<Failure, string> = {
  'iris-down': "Circle's transfer service did not answer.",
  'rate-limited': "Circle's transfer service is limiting requests. Wait a minute.",
  'rpc-down': 'The Stellar testnet did not answer.',
};

export const failureHtml = (failure: Failure): string =>
  `<div class="res bad" role="alert">${icon('alert')}<span>${FAILURES[failure]}</span></div>` + again('Try again');
