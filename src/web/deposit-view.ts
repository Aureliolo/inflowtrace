import { formatUnits } from 'viem';
import { CHAINS, STELLAR_EXPLORER, USDC_DECIMALS, chainOfDomain, type ChainName } from '../burn/chains.ts';
import { claimLink } from '../claim/claim.ts';
import { escapeHtml } from '../desk/html.ts';
import { MIN_SWEEP } from '../deposit/sweep.ts';
import { formatUsdc, joinList } from '../recovery/format.ts';
import { attestationUrl } from '../relayer/attestation.ts';
import { EXAMPLE_TX, type Failure, type Found, type State } from './deposit-model.ts';
import { icon, type IconName } from './icons.ts';
import { FOOT, split } from './pay-view.ts';
import { isStellarHash, isTxHash, shortId } from './shared.ts';

const refused = (tx: string): boolean => tx !== '' && !isTxHash(tx) && !isStellarHash(tx);

const findHtml = (tx: string): string =>
  `<form class="find" action="deposit.html" method="get"><div class="fld"><label for="tx">Transaction hash</label>` +
  `<input class="mono" id="tx" name="tx" value="${escapeHtml(tx)}"${tx === '' ? '' : ' autofocus'} ` +
  `required placeholder="0x…" autocomplete="off" spellcheck="false" aria-describedby="tx-hint"${refused(tx) ? ' aria-invalid="true"' : ''}>` +
  (refused(tx) ? badHashHtml : '') +
  `<p class="hint" id="tx-hint">0x and 64 hex digits from the network you paid on, or the hash of its arrival on Stellar.</p></div>` +
  `<button class="btn primary" type="submit">${icon('search')}Find</button></form>` +
  `<p class="hint"><a href="deposit.html?tx=${EXAMPLE_TX}">Try an example</a></p>`;

const beforeSearch = (): string =>
  `<div class="stat"><p class="muted">The payment's status shows here, then each step it has taken.</p><ol class="steps">` +
  ['Sent', 'Signed by Circle', 'Received on Stellar'].map((label) => step('', label)).join('') +
  '</ol></div>';

export const pageHtml = (tx: string): string =>
  `<div class="co">${split('Find a deposit', findHtml(tx), 'Result', `<div id="result">${beforeSearch()}</div>`, FOOT)}</div>`;

export const loadingHtml = '<p class="live"><span class="spin" aria-hidden="true"></span> Looking for the payment.</p>';

export const readingHtml = '<p class="live"><span class="spin" aria-hidden="true"></span> Reading the payment.</p>';

export const badHashHtml = `<div class="res bad" role="alert">${icon('alert')}<span>That is not a transaction hash. It is 64 hex digits, with 0x in front if you did not pay on Stellar.</span></div>`;

type Tone = 'ok' | 'warn' | 'bad' | 'info';

const CHECK_AGAIN = 'Check again';

const again = (label: string): string => `<div class="acts"><a class="btn" href="">${label}</a></div>`;

const status = (tone: Tone, name: IconName, title: string, text: string, body = ''): string =>
  `<div class="stat"><div class="sh"><span class="badge-i ${tone}">${icon(name)}</span><h2>${title}</h2></div>` +
  `<p class="muted">${text}</p>${body}</div>`;

const heldId = (badId: bigint | null | undefined): string => {
  if (badId === undefined) return '';
  return badId === null
    ? 'The payment names no customer ID. '
    : `The payment names customer ID ${String(badId)}, which this treasury never issued. `;
};
const REVIEW = 'A person at the business reviews it, and nothing is lost.';
const REPLACED =
  'This Test mode treasury has been replaced, so these pages cannot settle the payment. ' +
  'The test USDC stays in the old contract, where only its approvers can send it back, directly on chain.';

const paidIntoOf = ({ transfer, into }: Found) => (transfer ? (transfer.target ?? transfer.unbooked) : into);

const isReplaced = (found: Found): boolean => {
  const paidInto = paidIntoOf(found);
  return paidInto?.kind === 'test' && paidInto.past === true;
};

function headline(state: State, replaced: boolean): [Tone, IconName, string, string] {
  switch (state.kind) {
    case 'not-found':
      return [
        'info',
        'clock',
        'Not found yet',
        'A transfer can take a few minutes to show. Check the hash, then check again.',
      ];
    case 'elsewhere':
      return ['warn', 'alert', 'This transfer did not go to this business.', 'Check the hash, or ask who you paid.'];
    case 'forwarded':
      return [
        'info',
        'info',
        "Sent through Circle's forwarder",
        'This page cannot tell where the forwarder sends it. Ask the business.',
      ];
    case 'no-usdc':
      return [
        'warn',
        'alert',
        'No USDC moved in this transaction',
        'It failed, or it sent something else. Check the hash.',
      ];
    case 'foreign':
      return ['warn', 'alert', 'This payment did not go to an Inflowtrace address.', 'Check where you sent it.'];
    case 'waiting':
      if (state.unread)
        return [
          'warn',
          'clock',
          'May still be waiting at the deposit address',
          `The address holds less than ${formatUnits(MIN_SWEEP, USDC_DECIMALS)} USDC, too little to move on. ` +
            'Your payment may be part of that, or it may have moved on already.',
        ];
      return state.low
        ? [
            'warn',
            'clock',
            'Waiting at the deposit address',
            `It moves on once the address holds at least ${formatUnits(MIN_SWEEP, USDC_DECIMALS)} USDC.`,
          ]
        : ['info', 'clock', 'Received at the deposit address', 'It has not moved on to Stellar yet.'];
    case 'received':
      return [
        'info',
        'info',
        'Received at the deposit address',
        'This page cannot tell whether it has moved on. Ask the business.',
      ];
    case 'stellar-unknown':
      return [
        'info',
        'info',
        'No arrival with this Stellar hash',
        `A Stellar hash works only once the payment has arrived. Or paste the hash, with 0x in front, from the network you paid on: ${joinList(Object.values(CHAINS).map((c) => c.label))}.`,
      ];
    case 'swept':
      return [
        'info',
        'clock',
        'Left the deposit address, on its way to Stellar',
        'It has left the deposit address and not arrived yet.',
      ];
    case 'confirming':
      return ['info', 'clock', 'Confirming on the source network', 'The payment is seen and not yet final.'];
    case 'on-the-way':
      return ['info', 'clock', 'On its way to Stellar', 'The payment is confirmed and has not arrived yet.'];
    case 'arrived':
      return [
        'info',
        'info',
        'Arrived on Stellar',
        'This page cannot read what happened next. Check again, or ask the business.',
      ];
    case 'credited':
      return ['ok', 'check', `Credited to customer ID ${escapeHtml(state.customerId)}`, 'Nothing more to do.'];
    case 'held':
      return replaced
        ? ['warn', 'alert', 'Held on a replaced treasury', heldId(state.badId) + REPLACED]
        : ['warn', 'alert', 'Held for review', heldId(state.badId) + REVIEW];
    case 'by-hand':
      return [
        'ok',
        'user',
        `Credited to customer ID ${escapeHtml(state.customerId)}`,
        'Matched by hand. A person at the business approved this credit.',
      ];
    case 'minted':
      return state.of === undefined
        ? [
            'info',
            'info',
            'This transaction brought USDC to a wallet',
            'It is not a payment to this business. Paste the hash of your payment.',
          ]
        : [
            'ok',
            'back',
            'This is a refund',
            `It sent back the USDC of deposit ${shortId(state.of)}. This transaction is not a payment.`,
          ];
    case 'paid-out':
      return ['ok', 'check', 'Paid out', 'The business paid this money out of its treasury.'];
    case 'refunded':
      return ['ok', 'back', 'Refunded to the sender', 'The business sent the money back to the paying wallet.'];
  }
}

const row = (label: string, value: string): string => `<div class="row"><dt>${label}</dt><dd>${value}</dd></div>`;

const txLink = (base: string, tx: string): string =>
  `<a class="mono" href="${escapeHtml(base + tx)}" target="_blank" rel="noreferrer noopener">${escapeHtml(shortId(tx))}</a>`;

const sourceOf = ({ transfer, deposit }: Found): { from?: ChainName | undefined; burn?: string | undefined } =>
  transfer
    ? { from: transfer.chain, burn: transfer.tx }
    : {
        from: chainOfDomain(deposit?.chain?.cctp?.sourceDomain ?? deposit?.sourceChain),
        burn: deposit?.chain?.cctp?.burnTx,
      };

const stamp = (time: number | 'reading' | undefined): string => {
  if (time === undefined) return 'Time not read.';
  if (time === 'reading') return 'Reading the time.';
  const parts = { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', second: '2-digit' } as const;
  return `${new Date(time * 1000).toLocaleString('en-GB', { ...parts, timeZone: 'UTC' })} UTC`;
};

const STEP_MARKS = {
  done: `<span class="sr">Done</span>${icon('check')}`,
  warn: `<span class="sr">In progress</span>${icon('alert')}`,
  '': '',
};

const step = (mark: keyof typeof STEP_MARKS, label: string, ...lines: string[]): string =>
  `<li class="step ${mark}"${mark === 'warn' ? ' aria-current="step"' : ''}><span class="sd">${STEP_MARKS[mark]}</span>` +
  `<div class="st"><b>${label}</b>${lines.map((line) => line && `<span>${line}</span>`).join('')}</div></li>`;

function outcome(found: Found, from: ChainName): string {
  const { state, settled } = found;
  const two = settled?.firstApprover === undefined ? '' : 'Two approvers signed. This is the time of the second.';
  const done = (label: string, time: number | undefined, tx: string | undefined): string =>
    step('done', label, stamp(time), tx === undefined ? '' : txLink(STELLAR_EXPLORER, tx), two);
  switch (state.kind) {
    case 'credited': {
      const to = `customer ID ${escapeHtml(state.customerId)}`;
      const credit = step('done', `Credited to ${to}`, 'In the same transaction.');
      return settled ? credit + done(`Released for ${to}`, settled.at, settled.txHash) : credit;
    }
    case 'by-hand':
      return done(
        `Matched by hand to customer ID ${escapeHtml(state.customerId)}`,
        settled?.creditTx === undefined ? settled?.at : settled.creditAt,
        settled?.creditTx ?? settled?.txHash,
      );
    case 'paid-out':
      return done('Paid out', settled?.at, state.tx);
    case 'held':
      return step('warn', isReplaced(found) ? 'Held' : 'Held for review');
    case 'refunded': {
      const { refund } = state;
      const label = `Refund received on ${CHAINS[refund?.chain ?? from].label}`;
      return (
        done('Refund sent from Stellar', settled?.at, settled?.txHash) +
        (refund
          ? step('done', label, stamp(refund.at), txLink(CHAINS[refund.chain].explorer, refund.tx))
          : step('', label, state.unread ? "Circle's answer could not be read." : 'Not found yet.'))
      );
    }
    default:
      return '';
  }
}

const ARRIVED: readonly State['kind'][] = ['arrived', 'credited', 'by-hand', 'paid-out', 'held', 'refunded'];

export function stepsHtml(found: Found): string {
  const { state, transfer, deposit, burnAt } = found;
  const { from, burn } = sourceOf(found);
  if (!from || !ARRIVED.includes(state.kind)) return '';
  const { label, explorer, domain } = CHAINS[from];
  const stellar = deposit?.txHash ?? transfer?.arrivedTx;
  const answer =
    burn === undefined
      ? ''
      : `<a href="${escapeHtml(attestationUrl(domain, burn))}" target="_blank" rel="noreferrer noopener">See Circle's answer</a>`;
  return (
    `<div class="steps-of"><h3>Circle's transfer, step by step</h3><ol class="steps">` +
    step(
      'done',
      `Sent from ${label}`,
      ...(burn === undefined
        ? [burnAt === 'reading' ? stamp(burnAt) : 'Sending transaction not known.']
        : [stamp(burnAt), txLink(explorer, burn)]),
    ) +
    step('done', 'Signed by Circle', 'Circle publishes no time for this step.', answer) +
    step(
      'done',
      'Received on Stellar',
      stamp(deposit?.ledgerTime),
      stellar === undefined ? '' : txLink(STELLAR_EXPLORER, stellar),
    ) +
    outcome(found, from) +
    '</ol></div>'
  );
}

function details(found: Found): string {
  const { state, transfer, deposit, burnAt, payment } = found;
  const own = payment
    ? (payment.amount === undefined ? '' : row('Your amount', `${formatUsdc(payment.amount)} USDC`)) +
      row('Your transaction', txLink(CHAINS[payment.chain].explorer, payment.tx))
    : '';
  if (!transfer && !deposit)
    return payment ? `<dl class="ot">${row('Source network', CHAINS[payment.chain].label)}${own}</dl>` : '';
  const { from, burn } = sourceOf(found);
  const chain = from && CHAINS[from];
  const source =
    chain && burn !== undefined
      ? row(payment ? 'Onward transaction' : 'Source transaction', txLink(chain.explorer, burn))
      : '';
  const network = row('Source network', chain?.label ?? 'Stellar');
  if (state.kind === 'elsewhere' || state.kind === 'forwarded') return `<dl class="ot">${network}${source}</dl>`;
  const paid = state.kind === 'paid-out' ? state.amount : undefined;
  const amount = paid !== undefined && !deposit ? undefined : (deposit?.amount ?? transfer?.amount);
  const named = deposit?.hookCustomerId ?? transfer?.customerId;
  const stellar = deposit?.txHash ?? transfer?.arrivedTx;
  const paidInto = paidIntoOf(found);
  const unread = transfer && !transfer.complete;
  const steps = stepsHtml(found);
  const links =
    source +
    (stellar === undefined ? '' : row('Stellar transaction', txLink(STELLAR_EXPLORER, stellar))) +
    (state.kind === 'refunded' && state.refund
      ? row('Refund transaction', txLink(state.refund.url.slice(0, -state.refund.tx.length), state.refund.tx))
      : '') +
    (state.kind === 'paid-out' ? row('Payout transaction', txLink(STELLAR_EXPLORER, state.tx)) : '');
  return (
    steps +
    '<dl class="ot">' +
    (amount === undefined ? '' : row(payment ? 'Amount moved on' : 'Amount', `${formatUsdc(amount)} USDC`)) +
    network +
    own +
    row('Customer ID on the payment', named === undefined ? (unread ? 'Cannot be read yet' : 'None') : String(named)) +
    (steps === ''
      ? row(payment ? 'Moved on' : 'Sent', stamp(burnAt ?? (from ? undefined : deposit?.ledgerTime)))
      : '') +
    (paidInto ? row('Paid into', paidInto.kind === 'test' ? 'Test mode treasury' : 'Main treasury') : '') +
    (paid === undefined || paid === amount ? '' : row('Paid out amount', `${formatUsdc(paid)} USDC`)) +
    (steps === '' ? links : '') +
    '</dl>'
  );
}

const CONTACT =
  'A contract wallet, an exchange withdrawal or a payment to a deposit address cannot sign this way. ' +
  'Contact the business instead.';

function claimHtml({ payer }: Found): string {
  if (payer === undefined) return '';
  if (payer === 'contract') return `<p class="muted">${CONTACT}</p>`;
  if (payer === 'unchecked')
    return `<p class="muted">We could not check the paying wallet. Contact the business, or try again.</p>${again('Try again')}`;
  return (
    '<form class="find" id="claim"><h3>This is my payment</h3>' +
    '<p class="muted">Sign a text message with the wallet that paid. No transaction, no fee, nothing sent to a server.</p>' +
    '<div class="fld"><label for="customer">Your customer ID</label>' +
    '<input class="mono" id="customer" required inputmode="numeric" pattern="0|[1-9][0-9]{0,19}" autocomplete="off"></div>' +
    '<button class="btn primary" type="submit">Connect wallet and sign</button>' +
    '<p class="hint">This proves that the holder of the paying wallet asks for it. ' +
    'A person at the business still decides.</p>' +
    `<p class="hint">${CONTACT}</p><div id="claimed" role="status"></div></form>`
  );
}

export const claimNoteHtml = (tone: 'warn' | 'bad', text: string): string =>
  `<div class="res ${tone}" role="alert">${icon('alert')}<span>${escapeHtml(text)}</span></div>`;

export const wrongWalletHtml = (connected: string, sender: string): string =>
  claimNoteHtml(
    'warn',
    `This wallet (${shortId(connected)}) did not send the payment. Switch to ${shortId(sender)} and try again.`,
  );

export function claimedHtml(code: string, page: string): string {
  const link = escapeHtml(new URL(claimLink(code), page).href);
  return (
    `<p><b>Send this link to the business.</b></p><p class="mono claim-link">${link}</p>` +
    `<button class="btn" type="button" data-copy="${link}" aria-label="Copy the link">${icon('copy')}Copy</button>`
  );
}

const WAITING: readonly State['kind'][] = [
  'not-found',
  'confirming',
  'on-the-way',
  'arrived',
  'waiting',
  'received',
  'swept',
  'stellar-unknown',
];

const SWEPT =
  '<p class="muted">Your transfer reached the deposit address and moved on to Stellar. Everything the address held moved together, so the amount can be higher than yours.</p>';

const MORE =
  '<p class="muted">This transaction holds more than one payment to this business. This page shows only one of them.</p>';

const refundedLink = (of: string): string =>
  `<div class="acts"><a class="btn" href="deposit.html?tx=${escapeHtml(of)}">See that deposit</a></div>`;

export function resultHtml(found: Found): string {
  const { kind } = found.state;
  const more = found.payment?.more ?? found.transfer?.more;
  return (
    status(
      ...headline(found.state, isReplaced(found)),
      (found.state.kind === 'minted' && found.state.of !== undefined ? refundedLink(found.state.of) : '') +
        (found.payment && found.transfer ? SWEPT : '') +
        (more ? MORE : '') +
        details(found) +
        (WAITING.includes(kind) || (found.state.kind === 'refunded' && !found.state.refund) ? again(CHECK_AGAIN) : ''),
    ) + claimHtml(found)
  );
}

const FAILURES: Record<Failure, string> = {
  'iris-down': "Circle's transfer service did not answer.",
  'rate-limited': "Circle's transfer service is limiting requests. Wait a minute.",
  'rpc-down': 'The Stellar testnet did not answer.',
  'source-down': 'A source network did not answer, so your hash could not be checked.',
};

export const failureHtml = (failure: Failure): string =>
  `<div class="res bad" role="alert">${icon('alert')}<span>${FAILURES[failure]}</span></div>` + again('Try again');
