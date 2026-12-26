import { CHAINS, STELLAR_EXPLORER, type ChainName } from '../burn/chains.ts';
import { escapeHtml } from '../desk/html.ts';
import { formatRounded, formatUsdc } from '../recovery/format.ts';
import { MERCHANT_NAME, type WebConfig } from './config.ts';
import type { AlreadyPaid } from './pay-paid.ts';
import { LOGO, icon, type IconName } from './icons.ts';
import {
  NETWORKS,
  SCAN_WAIT,
  STELLAR_ISSUER,
  WALLET_WAIT,
  amountView,
  billed,
  clockTime,
  customerLabel,
  exactText,
  expectedMs,
  feeOf,
  fromStellarUnits,
  headline,
  networkLabel,
  partText,
  restToPay,
  scanTarget,
  shortTime,
  sourceMatches,
  timeline,
  toStellarUnits,
  type NetworkId,
  type Progress,
  type ScanTarget,
  type StepView,
} from './pay-model.ts';
import { qrHtml } from './qr.ts';
import { shortId } from './shared.ts';

export type Method = 'scan' | 'wallet';

export interface WalletView {
  done: number;
  busy: boolean;
  connected: boolean;
  missing: boolean;
  error?: string;
  warning?: string;
  approved?: boolean;
  paying?: boolean;
  stuck?: boolean;
  account?: string;
  balance?: bigint;
}

export interface PayView {
  config: WebConfig;
  phone: boolean;
  customerId: string;
  amount: string;
  invoice?: string;
  part?: true;
  network: NetworkId;
  method: Method;
  wallet: WalletView;
  progress: Progress;
  openedAt: number;
  sourceTx?: string;
  sentAt?: number;
  unfound?: true;
  returnUrl?: string;
  lost?: 'failed' | 'unfound';
  offline?: true;
  now?: number;
  startedAt?: number;
  checkedAt?: number;
  here?: string;
  canBack: boolean;
  feeBps?: number;
  paid?: AlreadyPaid & { anyway?: true };
  checking?: true;
}

const MARK = (letters: string): string =>
  '<svg class="mark letter" viewBox="0 0 20 20" aria-hidden="true"><circle class="bg" cx="10" cy="10" r="10"/>' +
  `<text class="fg" x="10" y="10" text-anchor="middle" dominant-baseline="central">${letters}</text></svg>`;
const MARKS: Record<NetworkId, string> = {
  'ethereum-sepolia':
    '<svg class="mark eth" viewBox="0 0 1920 1920" aria-hidden="true"><circle cx="960" cy="960" r="960" class="disc"/>' +
    '<path class="c1" d="m959.8 80.7-539.7 895.6 539.7-245.3z"/>' +
    '<path class="c2" d="m959.8 731-539.7 245.3 539.7 319.1z"/>' +
    '<path class="c2" d="m1499.6 976.3-539.8-895.6v650.3z"/>' +
    '<path class="c3" d="m959.8 1295.4 539.8-319.1-539.8-245.3z"/>' +
    '<path class="c1" d="m420.1 1078.7 539.7 760.6v-441.7z"/>' +
    '<path class="c2" d="m959.8 1397.6v441.7l540.1-760.6z"/>' +
    '</svg>',
  'base-sepolia': MARK('B'),
  'arbitrum-sepolia': MARK('Ar'),
  'op-sepolia':
    '<svg class="mark op" viewBox="841 529 817 817" aria-hidden="true">' +
    '<rect width="817" height="817" x="841" y="529" class="bg" rx="80"/>' +
    '<path class="fg" d="M1249.77 576.871c156.99 0 284.3 127.309 284.3 284.304 0 156.995-127.31 284.305-284.3 284.305v152.63c-157 0-284.304-127.31-284.304-284.31 0-156.994 127.304-284.301 284.304-284.301V576.871Zm-1.32 219.963c-30.88 62.008-77.33 108.452-139.34 139.337v2.635c62.01 30.884 108.46 77.334 139.34 139.334h2.64c30.88-62 77.33-108.45 139.33-139.334v-2.635c-62-30.885-108.45-77.329-139.33-139.337h-2.64Z"/>' +
    '</svg>',
  'avalanche-fuji': MARK('Av'),
  stellar:
    '<svg class="mark xlm" viewBox="0 -12.7 186.54 186.54" aria-hidden="true">' +
    '<path d="M93.29,0C103.93,0,114.23,2.1,123.97,6.22c5.17,2.19,10.13,4.98,14.74,8.24l-.98.52-12.65,6.48c-9.66-5.41-20.64-8.24-31.79-8.24h-.51c-8.59.09-16.97,1.8-24.87,5.11-7.91,3.35-15,8.11-21.07,14.21-12.39,12.49-19.23,29.06-19.23,46.65,0,2.88.17,5.75.56,8.63l.13.9.81-.43,109.19-55.92,22.61-11.59,25.6-13.13v14.85l-26.37,13.52-12.95,6.61-115.09,59.02-.51.3-5.9,3.01-5.98,3.05v-.04l-.56.26L0,118.03v-14.85l6.5-3.3c5.43-2.79,8.68-8.54,8.21-14.68-.13-2.02-.21-4.03-.21-6.05,0-10.69,2.09-21.07,6.2-30.86,3.97-9.44,9.66-17.9,16.88-25.19,7.22-7.25,15.64-13,25.04-17C72.31,2.1,82.65,0,93.29,0Z"/>' +
    '<path d="M186.54,42.36v14.85l-6.5,3.3c-5.43,2.79-8.68,8.54-8.21,14.68.17,2.02.21,4.08.21,6.09,0,10.69-2.09,21.07-6.2,30.86-3.97,9.44-9.66,17.9-16.88,25.19-7.22,7.3-15.68,13.01-25.04,17-9.7,4.12-20.04,6.22-30.68,6.22s-20.94-2.1-30.68-6.22c-5.21-2.23-10.17-5.02-14.79-8.28l13.08-6.7.51-.26c9.66,5.41,20.68,8.28,31.88,8.28h.47c8.59-.04,16.97-1.76,24.87-5.11,7.91-3.35,15-8.11,21.07-14.21,12.39-12.45,19.23-29.06,19.23-46.65,0-2.88-.17-5.79-.56-8.67l-.13-.9-.81.43-109.27,55.84-22.61,11.59L0,152.75v-14.85l26.28-13.48,12.95-6.61L186.54,42.36Z"/>' +
    '</svg>',
};

const TAB = 'target="_blank" rel="noreferrer noopener"';
const faucetNote = (token: string, url: string): string =>
  `Your wallet also needs a little ${token} for the network fee. <a href="${url}" ${TAB}>Get ${token}</a>`;
const EVM_FAUCETS: Record<ChainName, string> = {
  'ethereum-sepolia': faucetNote('Sepolia ETH', 'https://cloud.google.com/application/web3/faucet/ethereum/sepolia'),
  'base-sepolia': faucetNote('Base Sepolia ETH', 'https://www.alchemy.com/faucets/base-sepolia'),
  'arbitrum-sepolia': faucetNote('Arbitrum Sepolia ETH', 'https://www.alchemy.com/faucets/arbitrum-sepolia'),
  'op-sepolia': faucetNote('OP Sepolia ETH', 'https://www.alchemy.com/faucets/optimism-sepolia'),
  'avalanche-fuji': faucetNote('Fuji AVAX', 'https://core.app/tools/testnet-faucet/?subnet=c&token=c'),
};
const faucetOf = (network: NetworkId): string =>
  network === 'stellar'
    ? `Your Stellar wallet must hold USDC and a little XLM. <a href="https://lab.stellar.org/account/create" ${TAB}>Get test XLM</a>`
    : EVM_FAUCETS[network];
const warningOf = (network: NetworkId): string =>
  network === 'stellar'
    ? '<b>Only USDC on Stellar.</b> No memo needed.'
    : `<b>Only USDC on ${CHAINS[network].label}.</b> Money sent as another token, or on the wrong network, may not be credited.`;

export const FOOT =
  `<span>Powered by Inflowtrace. ${MERCHANT_NAME} is a demo business.</span>` +
  `<a href="https://faucet.circle.com" target="_blank" rel="noreferrer noopener">Get test USDC</a>` +
  `<a href="./">See the demo desk</a>`;

const brand = (back: string): string =>
  `<div class="bar-top">${back}${LOGO}<span class="bn">${escapeHtml(MERCHANT_NAME)}</span>` +
  `<span class="badge">Demo</span><span class="badge tm">` +
  `${icon('flask')}Testnet</span></div>`;

const backLink = (returnUrl: string | undefined, canBack: boolean): string =>
  returnUrl
    ? `<a class="backb" href="${escapeHtml(returnUrl)}" aria-label="Back to ${escapeHtml(MERCHANT_NAME)}">${icon('back')}</a>`
    : canBack
      ? `<a class="backb" href="#" data-back aria-label="Back">${icon('back')}</a>`
      : '';

const footer = (inner: string): string => `<footer class="lf"><div class="lfoot">${inner}</div></footer>`;

export const split = (title: string, side: string, label: string, body: string, foot: string): string =>
  `<section class="left" aria-labelledby="page-title"><div class="lin">${brand('')}<h1 id="page-title">${title}</h1>${side}</div></section>` +
  `<main class="right" id="main" aria-label="${label}"><div class="rin">${body}</div></main>${footer(foot)}`;

const copyButton = (value: string, what: string): string =>
  `<button class="btn cp" type="button" data-copy="${escapeHtml(value)}" aria-label="${what}">${icon('copy')}<span>Copy</span></button>`;

const row = (label: string, value: string, extra = ''): string =>
  `<div class="row${extra}"><dt>${label}</dt><dd>${value}</dd></div>`;

const usdc = (text: string): string => `${text} USDC`;

const roundedDown = (units: bigint): string => formatRounded(units - (units % 100_000n));

const alertNote = (tone: string, name: IconName, html: string, role?: 'note'): string =>
  `<div class="res ${tone}"${role ? ` role="${role}"` : ''}>${icon(name)}<span>${html}</span></div>`;

const isInTransit = (p: Progress): boolean =>
  p.stage === 'sent' || p.stage === 'received' || p.stage === 'delayed' || (p.stage === 'underpaid' && p.sent === true);

const plannedFee = (v: PayView): bigint | undefined =>
  v.feeBps === undefined ? undefined : feeOf(toStellarUnits(v.amount), v.feeBps);

function offer(v: PayView, method: Method): string {
  if (v.network === 'stellar') return 'Arrives in seconds';
  if (method === 'wallet') return 'Takes 15 to 20 min';
  const fee = plannedFee(v);
  if (v.part && fee !== 0n) return 'Under 5 min';
  const price =
    fee === 0n
      ? 'No transfer fee'
      : invoiced(v)
        ? 'Fee covered'
        : fee === undefined
          ? 'Small fee'
          : `Up to ${exactText(fee)} USDC fee`;
  return `${price}, under 5 min`;
}

type Billed = Pick<PayView, 'config' | 'customerId' | 'amount' | 'invoice'>;

const invoiceOf = ({ config, customerId, amount, invoice }: Billed): string | undefined =>
  billed(config, customerId, toStellarUnits(amount), invoice)[0]?.reference;

export const invoiced = (v: Billed): boolean => invoiceOf(v) !== undefined;

function feeWarning(v: PayView): string {
  if (v.part || v.network === 'stellar' || (plannedFee(v) ?? 1n) === 0n) return '';
  if (invoiced(v)) return `<p class="hint">Circle's transfer fee is covered by ${MERCHANT_NAME}.</p>`;
  return (
    `<p class="hint">The fee comes out of your payment, so slightly less than ${amountView(v.amount).text} USDC ` +
    'is credited.</p>'
  );
}

const COVERED = `Covered by ${MERCHANT_NAME}`;

function planned(v: PayView, method: Method | 'wallet'): { fee: string; credited: string } {
  const units = toStellarUnits(v.amount);
  if (v.network === 'stellar' || method === 'wallet') return { fee: 'None', credited: usdc(exactText(units)) };
  if (invoiced(v) && plannedFee(v) !== 0n)
    return { fee: COVERED, credited: `${usdc(amountView(v.amount).text)} in full` };
  if (v.feeBps === undefined) return { fee: 'Calculating', credited: 'Calculating' };
  const fee = feeOf(units, v.feeBps);
  if (fee === 0n) return { fee: 'None', credited: usdc(exactText(units)) };
  return { fee: usdc(`Up to ${exactText(fee)}`), credited: usdc(`At least ${exactText(units - fee)}`) };
}

const viaWallet = (v: PayView): boolean =>
  v.method === 'wallet' || v.sourceTx !== undefined || v.progress.stage === 'sent';

const fit = (text: string): string =>
  text.length > 20 ? ' s3' : text.length > 16 ? ' s2' : text.length > 12 ? ' s1' : '';

function feeNote(v: PayView): string {
  const { progress: p } = v;
  if ((p.stage !== 'credited' && p.stage !== 'overpaid') || p.fee === undefined || p.loose !== undefined) return '';
  return invoiced(v)
    ? `<p class="fee-note">Paid in full. ${MERCHANT_NAME} covers the ${exactText(toStellarUnits(v.amount) - p.credited)} USDC transfer fee.</p>`
    : '';
}

function summary(v: PayView): string {
  const { progress: p } = v;
  const requested = amountView(v.amount).text;
  const paid = p.stage === 'credited' || p.stage === 'overpaid';
  const reference = v.paid?.reference ?? invoiceOf(v);
  const invoice = reference === undefined ? undefined : `Invoice ${escapeHtml(reference)}`;
  const heading =
    isInTransit(p) && v.unfound !== true
      ? `On its way to ${MERCHANT_NAME}`
      : p.stage === 'underpaid'
        ? 'Still to pay'
        : paid
          ? `Paid to ${MERCHANT_NAME}`
          : invoice === undefined
            ? `Top up your ${MERCHANT_NAME} account`
            : `${invoice} from ${MERCHANT_NAME}`;
  const big =
    p.stage === 'overpaid'
      ? formatRounded(p.received)
      : p.stage === 'underpaid' && !p.sent
        ? partText(p.remaining)
        : requested;
  const total =
    p.stage === 'credited' || p.stage === 'overpaid'
      ? row('Credited', usdc(exactText(p.credited)), ' tot')
      : p.stage === 'underpaid'
        ? row('Remaining', usdc(partText(p.remaining)), ' tot')
        : row('To be credited', planned(v, viaWallet(v) ? 'wallet' : v.method).credited, ' tot');
  const known = (p.stage === 'credited' || p.stage === 'overpaid') && p.burnKnown === true;
  const feeRow = paid
    ? !known
      ? ''
      : v.network === 'stellar'
        ? ''
        : row(
            'Transfer fee',
            p.received <= p.credited
              ? 'None'
              : invoiced(v) && p.loose === undefined
                ? COVERED
                : usdc(exactText(p.received - p.credited)),
          )
    : p.stage === 'waiting'
      ? row('Transfer fee', planned(v, v.method).fee)
      : '';
  return (
    `<section class="left" aria-label="Order summary"><div class="lin">${brand(backLink(v.returnUrl, v.canBack))}
<div><h1 class="label">${heading}</h1><div class="big${fit(big)}">${big}<small>USDC</small></div></div>
<details id="pay-order" class="sum"${v.phone && !paid ? '' : ' open'}><summary>${icon('chev')}Order details</summary>
<dl class="ot"><div class="row th"><dt>Description</dt><dd>Amount</dd></div>
` +
    (paid && !known
      ? ''
      : row(paid ? 'Paid' : (invoice ?? 'Account top-up'), usdc(paid ? exactText(p.received) : requested))) +
    (p.stage === 'underpaid' ? row('Received so far', usdc(partText(p.received))) : '') +
    `${feeRow}${total}</dl>` +
    feeNote(v) +
    `
<dl class="ot">${row('Reference', escapeHtml(customerLabel(v.customerId)))}` +
    `${paid ? row('Date', new Date(p.at).toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'long' })) : ''}</dl></details>
` +
    (p.stage !== 'waiting' || (v.paid !== undefined && !v.paid.anyway)
      ? ''
      : `<div class="next"><span class="label">What happens next</span><ol><li>` +
        (v.network === 'stellar' ? 'You send USDC on Stellar.' : `You pay on ${networkLabel(v.network)}.`) +
        `</li><li>${MERCHANT_NAME} receives it, ` +
        (v.network === 'stellar' ? 'usually within seconds' : viaWallet(v) ? WALLET_WAIT : SCAN_WAIT) +
        `.</li><li>This page confirms when it is credited.</li></ol></div>`) +
    `
</div></section>`
  );
}

const kvRow = (label: string, value: string): string =>
  `<dt>${label}</dt><dd>${escapeHtml(value)} ${copyButton(value, `Copy ${label.toLowerCase()}`)}</dd>`;

function grouped4(address: string): string {
  const prefix = address.startsWith('0x') ? '0x' : '';
  const groups = address.slice(prefix.length).match(/.{1,4}/g) ?? [];
  const last = groups.at(-1) ?? '';
  if (last.length === 1 && groups.length > 1)
    groups.splice(-2, 2, `${groups.at(-2) ?? ''}${last}`.slice(0, 3), `${groups.at(-2) ?? ''}${last}`.slice(3));
  return [...(prefix ? [prefix] : []), ...groups].map((g) => `<span>${g}</span>`).join('');
}

const offlineNote = (v: PayView): string =>
  alertNote(
    'warn',
    'alert',
    '<b>Cannot check right now.</b> ' +
      (v.checkedAt === undefined ? '' : `Last checked ${shortTime(v.checkedAt)}. `) +
      'Do not pay again if you already sent it. <button class="btn" type="button" data-act="check">Check now</button>',
  );

function scanPane(v: PayView, target: ScanTarget, waiting: boolean): string {
  if (target.kind === 'unavailable') return '';
  const label = target.kind === 'evm' ? networkLabel(target.chain) : 'Stellar';
  const more =
    target.kind === 'evm'
      ? `${kvRow('USDC contract', target.usdc)}${kvRow('Chain ID', String(target.chainId))}${kvRow('Payment link', target.uri)}`
      : kvRow('USDC issuer', STELLAR_ISSUER);
  const amount = amountView(target.amount).text;
  const note =
    `<div class="res warn o-warn" role="note">${icon('alert')}<span>${warningOf(v.network)}` +
    (target.kind === 'stellar'
      ? ' Works with Varial (formerly Freighter). If your wallet rejects this address, use <a href="#" data-method="wallet">Connect wallet</a>.'
      : '') +
    ` ${faucetOf(v.network)}</span></div>`;
  return (
    `
<div class="sg"><details id="pay-qr" class="qrd"${v.phone ? '' : ' open'}><summary>${icon('chev')}Show QR code</summary>` +
    qrHtml(target.kind === 'evm' ? target.uri : target.address, `QR code for the ${label} payment`) +
    `<p class="hint cap">Scan with your phone</p></details>
<div class="kvl"><div class="kr"><div><span class="fl">Amount</span><span class="fv${fit(amount)}">` +
    `${amount} <small>USDC</small></span></div>${copyButton(target.amount, 'Copy amount')}</div>
<div class="kr ad"><div><span class="fl">Deposit address</span>` +
    `<span class="fv a${target.kind === 'evm' ? ' e' : ''}">${grouped4(target.address)}</span>` +
    (target.kind === 'stellar' ? '<p class="hint">Your customer number is part of this address.</p>' : '') +
    `</div>${copyButton(target.address, 'Copy address')}</div></div></div>
` +
    (waiting && !v.offline ? '<div class="live"><span><span class="d"></span>Waiting for payment</span></div>' : '') +
    (v.offline
      ? `<details id="pay-before" class="more net"><summary>${icon('chev')}Before you send</summary>${note}</details>`
      : note) +
    (waiting
      ? `<details id="pay-more" class="more"><summary>${icon('chev')}Details</summary><dl class="kv">${more}</dl></details>`
      : '')
  );
}

const WALLET_STEPS: Record<'evm' | 'stellar', string[]> = {
  evm: ['Connect your wallet', 'Approve USDC spending', 'Confirm payment'],
  stellar: ['Connect Varial', 'Confirm payment'],
};

const STUCK = '<b>Still waiting on your wallet.</b> Do not pay again. If you rejected it there, reload this page.';

const REQUEST_OPEN = 'Finish or reject the request in your wallet first.';

function missingWallet(v: PayView): string {
  const stellar = v.network === 'stellar';
  const link = (cls: string, href: string, text: string): string =>
    `<a class="${cls}" href="${escapeHtml(href)}" ${TAB}>${text}</a>`;
  return (
    alertNote(
      'info',
      'info',
      '<b>No wallet found.</b> Pay by <a href="#" data-method="scan">scan or copy</a> instead.',
      'note',
    ) +
    '<div class="acts">' +
    (stellar
      ? link('btn primary', 'https://varialwallet.com', 'Install Varial')
      : (v.here === undefined
          ? ''
          : link('btn primary', `https://metamask.app.link/dapp/${v.here}`, 'Open in MetaMask')) +
        link(
          v.here === undefined ? 'btn primary' : 'btn',
          'https://ethereum.org/en/wallets/find-wallet/',
          'Get a wallet',
        )) +
    '<button class="btn" type="button" data-act="connect">Try again</button></div>'
  );
}

function walletPane(v: PayView): string {
  const { wallet: w, network } = v;
  const short = w.connected && w.balance !== undefined && w.balance < toStellarUnits(v.amount);
  const who =
    w.connected && w.account
      ? `<p class="who">${shortId(w.account)}` +
        (w.balance === undefined ? '' : `, ${roundedDown(w.balance)} USDC`) +
        (w.paying ? '' : ' <a href="#" data-act="change">Change</a>') +
        '</p>'
      : '';
  const label = w.connected
    ? `Pay ${amountView(v.amount).text} USDC`
    : network === 'stellar'
      ? 'Connect Varial'
      : 'Connect wallet';
  const steps = WALLET_STEPS[network === 'stellar' ? 'stellar' : 'evm'].map((s) =>
    w.approved && s === 'Approve USDC spending' ? 'Send USDC' : s,
  );
  const list = steps
    .map((s, i) => {
      const active = i === w.done && w.busy;
      return (
        `<li class="${i < w.done ? 'done' : active ? 'active' : ''}"${active ? ' aria-current="step"' : ''}><span class="n">` +
        `${i < w.done ? `<span class="sr">Done</span>${icon('check')}` : String(i + 1)}</span><div>` +
        `${active ? '<span class="sr">In progress. </span>' : ''}${s}` +
        (active ? ' <span class="wait">Confirm the request in your wallet</span>' : '') +
        `</div></li>`
      );
    })
    .join('');
  return (
    (w.missing ? missingWallet(v) : '') +
    who +
    (short && w.balance !== undefined
      ? alertNote(
          'warn',
          'alert',
          `Your wallet holds ${roundedDown(w.balance)} USDC, less than this payment. Add USDC, then press Pay.`,
        )
      : '') +
    (w.error ? alertNote('bad', 'x', escapeHtml(w.error)) : '') +
    (w.warning ? alertNote('warn', 'alert', escapeHtml(w.warning)) : '') +
    `${w.stuck && w.busy ? alertNote('warn', 'alert', STUCK) : ''}
` +
    (w.missing
      ? ''
      : `<ol class="how">${list}` +
        `</ol>
<button class="pay" type="button" ` +
        `data-act="${w.connected ? 'pay' : 'connect'}"${w.busy || short ? ' aria-disabled="true"' : ''}>` +
        (w.busy ? '<span class="spin" aria-hidden="true"></span>' : icon('wallet')) +
        `${label}</button>`) +
    `
<p class="hint">${w.missing ? '' : `${faucetOf(network)} `}Payments cannot be undone once sent.</p>`
  );
}

function methodTabs(v: PayView, target: ScanTarget): string {
  const open = v.wallet.paying === true;
  const tab = (id: Method, text: string, name: IconName): string =>
    `<button role="tab" type="button" data-method="${id}" aria-selected="${String(v.method === id)}" ` +
    `tabindex="${v.method === id ? '0' : '-1'}"` +
    (id === 'scan' && (open || target.kind === 'unavailable') ? ' disabled' : '') +
    `>${icon(name)}<span><b>${text}</b><small>${offer(v, id)}</small></span></button>`;
  return (
    `<div class="mt" role="tablist" aria-label="Payment method">` +
    `${tab('scan', 'Scan or copy', 'qr')}${tab('wallet', 'Connect wallet', 'wallet')}</div>` +
    (v.method === 'scan' ? feeWarning(v) : '')
  );
}

function lostNote(v: PayView): string {
  return v.lost === 'failed'
    ? alertNote('bad', 'x', 'This payment failed. No USDC left your wallet. You can pay again.')
    : v.lost === 'unfound'
      ? alertNote(
          'warn',
          'alert',
          'We could not find your payment. If your wallet sped it up or replaced it, it may still arrive. ' +
            'Check your wallet before paying again.',
        )
      : '';
}

function rest(v: PayView, remaining: bigint): string {
  const units = restToPay(remaining, v.config.treasury.minAmount, v.network);
  const target = scanTarget(v.network, v.customerId, units, v.config);
  const due: PayView = {
    ...v,
    amount: fromStellarUnits(units),
    method: target.kind === 'unavailable' ? 'wallet' : v.method,
    ...(invoiced(v) && { part: true as const }),
  };
  const why =
    units > remaining
      ? `<p class="hint">Send at least ${exactText(units)} USDC. Anything above what is still owed is credited too.</p>`
      : '';
  return (
    lostNote(v) +
    why +
    (due.part ? `<p class="hint">${MERCHANT_NAME} will match your payments to this invoice.</p>` : '') +
    (target.kind === 'unavailable' ? `<p class="hint">${escapeHtml(target.reason)}</p>` : '') +
    methodTabs(due, target) +
    (due.method === 'scan' ? scanPane(due, target, false) : walletPane(due))
  );
}

function paidNotice({ reference, date }: AlreadyPaid): string {
  return alertNote(
    'info',
    'info',
    `<b>Invoice ${escapeHtml(reference)} is already paid.</b> Paid on ${date} (UTC).`,
    'note',
  );
}

const elsewhereNote = ({ progress: p }: PayView): string =>
  (p.stage === 'waiting' || p.stage === 'underpaid') && p.elsewhere
    ? `<p class="hint" role="status">A payment of ${exactText(p.elsewhere.amount)} USDC arrived for invoice ` +
      `${escapeHtml(p.elsewhere.reference)}. It is not counted here.</p>`
    : '';

function picker(v: PayView, target: ScanTarget): string {
  const { method, paid } = v;
  if (paid && !paid.anyway)
    return (
      `${lostNote(v)}${paidNotice(paid)}` +
      '<div class="acts"><button class="btn" type="button" data-act="anyway">Pay anyway</button></div>'
    );
  if (v.checking) return `${lostNote(v)}<p class="hint" role="status">Checking this invoice.</p>`;
  const open = v.wallet.paying === true;
  const nets = NETWORKS.map(
    (n) =>
      `<button type="button" data-net="${n}" aria-pressed="${String(n === v.network)}"${open ? ' disabled' : ''}>` +
      `${MARKS[n]}${networkLabel(n)}${n === v.network ? icon('check') : ''}</button>`,
  ).join('');
  return (
    `${lostNote(v)}${paid ? paidNotice(paid) : ''}<span class="label" id="pf">Pay from</span><details class="netd"${v.phone ? '' : ' open'}>` +
    `<summary>${MARKS[v.network]}${networkLabel(v.network)}<span>Change</span></summary>` +
    `<div class="nets" role="group" aria-labelledby="pf">${nets}</div></details>
${methodTabs(v, target)}
${open ? `<p class="hint">${REQUEST_OPEN}</p>` : ''}` +
    (target.kind === 'unavailable' ? `<p class="hint">${escapeHtml(target.reason)}</p>` : '') +
    `
` +
    (v.progress.stage === 'waiting' && v.progress.earlier
      ? `<div class="res info" role="note">${icon('info')}` +
        `<span>A payment of ${formatUsdc(v.progress.earlier)} USDC for this customer arrived. ` +
        `It was sent before this link opened, so it is not counted here.</span></div>`
      : '') +
    elsewhereNote(v) +
    `
<div class="pane">` +
    (v.offline ? offlineNote(v) : '') +
    `${method === 'scan' ? scanPane(v, target, true) : walletPane(v)}</div>`
  );
}

const stepHtml = (s: StepView): string => {
  const current = s.state === 'active' || s.state === 'warn';
  const said = s.state === 'done' ? 'Done' : current ? 'In progress' : '';
  return (
    `<li class="step ${s.state === 'todo' ? '' : s.state}"${current ? ' aria-current="step"' : ''}><span class="sd">` +
    `${said && `<span class="sr">${said}</span>`}${s.state === 'done' ? icon('check') : ''}</span><div class="st"><b>${s.label}</b>` +
    `${s.detail ? `<span>${escapeHtml(s.detail)}</span>` : ''}</div><span class="tm2">` +
    `${s.at === undefined ? '' : clockTime(s.at)}</span></li>`
  );
};

const isCredited = (p: Progress): p is Extract<Progress, { txHash: string }> =>
  p.stage === 'credited' || p.stage === 'overpaid';

const explorerOf = (network: NetworkId): { explorer: string; explorerName: string } =>
  network === 'stellar' ? { explorer: STELLAR_EXPLORER, explorerName: 'Stellar Expert' } : CHAINS[network];

const view = (href: string, cls: string, name: string): string =>
  `<a class="${cls}" href="${escapeHtml(href)}" target="_blank" rel="noreferrer noopener">${icon('ext')}View on ${name}</a>`;

function notes(v: PayView, unfound: boolean): string {
  const { progress: p, network } = v;
  if (unfound)
    return (
      alertNote(
        'warn',
        'alert',
        'If your wallet sped it up or replaced it, it may still arrive. Check your wallet before paying again.',
      ) + '<div class="acts"><button class="btn primary" type="button" data-act="check">Check again</button></div>'
    );
  if (p.stage === 'underpaid' && !p.sent)
    return (
      `<svg class="paid" aria-hidden="true"><rect width="${String((p.received * 100n) / (p.received + p.remaining))}%" height="100%"/></svg>` +
      (p.received < v.config.treasury.minAmount
        ? alertNote(
            'warn',
            'alert',
            `<b>Not credited yet.</b> ${formatRounded(p.received)} USDC is below the ${formatRounded(v.config.treasury.minAmount)} USDC minimum.`,
          )
        : '')
    );
  if (p.stage === 'overpaid')
    return (
      `<div class="res info">${icon('info')}<span>` +
      `<b>You sent ${exactText(p.received)} USDC and ${amountView(v.amount).text} USDC was requested.</b> The whole ` +
      `amount${network === 'stellar' ? '' : ', less the transfer fee,'} is credited.</span></div>`
    );
  return '';
}

function details(p: Progress, network: NetworkId, sourceTx: string | undefined): string {
  const credited = isCredited(p);
  const { explorer, explorerName } = explorerOf(network);
  const ids: [string, string, string][] = [
    ...(sourceTx
      ? [['Source transaction', sourceTx, credited ? view(`${explorer}${sourceTx}`, 'lnk', explorerName) : '']]
      : []),
    ...(credited
      ? [['Stellar transaction', p.txHash, view(`${STELLAR_EXPLORER}${p.txHash}`, 'lnk', 'Stellar Expert')]]
      : []),
  ] as [string, string, string][];
  const exact = credited
    ? [
        ...(p.burnKnown
          ? [
              ['Paid, exact', p.received],
              ['Transfer fee, exact', p.received > p.credited ? p.received - p.credited : 0n],
            ]
          : []),
        ['Credited, exact', p.credited],
      ]
        .map(([k, n]) => `<dt>${String(k)}</dt><dd>${exactText(n as bigint)} USDC</dd>`)
        .join('')
    : '';
  return ids.length
    ? `<details id="pay-record" class="more"${p.stage === 'sent' ? ' open' : ''}><summary>${icon('chev')}Details</summary>` +
        `<dl class="kv">${exact}` +
        ids
          .map(
            ([k, id, link]) =>
              `<dt>${k}</dt><dd><span class="scr">${escapeHtml(shortId(id))}</span>` +
              `<span class="prn">${escapeHtml(id)}</span> ${copyButton(id, `Copy ${k.toLowerCase()}`)}${link}</dd>`,
          )
          .join('') +
        `</dl>` +
        (credited && network === 'stellar'
          ? '<p class="hint">The payment is matched to your account by the customer ID in the address.</p>'
          : '') +
        `</details>`
    : '';
}

function status(v: PayView): string {
  const { progress: p, network } = v;
  const base = headline(p, toStellarUnits(v.amount), network, invoiced(v));
  if (!base) return '';
  const credited = isCredited(p);
  const inTransit = isInTransit(p) && p.stage !== 'received';
  const unfound = inTransit && v.unfound === true;
  const head = unfound
    ? ({
        tone: 'warn',
        icon: 'clock',
        title: 'We cannot find this payment',
        sub: `Your payment from ${networkLabel(network)} has not shown up yet.`,
      } as const)
    : base;
  const offline = v.offline ? offlineNote(v) : '';
  const due =
    isInTransit(p) && !unfound && v.startedAt !== undefined
      ? v.startedAt + expectedMs(network, v.sourceTx !== undefined)
      : undefined;
  const late = p.stage === 'delayed' || (due !== undefined && v.now !== undefined && v.now > due);
  const expected =
    due === undefined
      ? ''
      : `<div class="eta">Expected by ${shortTime(due)}<span class="track" aria-hidden="true"><i></i></span></div>`;
  const eta = late && !unfound ? '<div class="eta">Taking longer than usual.</div>' : expected;
  const leave =
    isInTransit(p) && !unfound
      ? `<p class="muted">${inTransit ? '<b>Do not pay again.</b> ' : ''}You can close this page. ` +
        `The credit happens without it.${late ? ` If it takes much longer, contact ${MERCHANT_NAME}.` : ''}</p>`
      : '';
  const again = p.stage === 'underpaid' && !p.sent ? `<div class="pane">${rest(v, p.remaining)}</div>` : '';
  const sourceTx = sourceMatches(p, v.sentAt) ? v.sourceTx : undefined;
  const { explorer, explorerName } = explorerOf(network);
  const source = sourceTx && p.stage === 'sent' ? view(`${explorer}${sourceTx}`, 'btn', explorerName) : '';
  const back = v.returnUrl
    ? `<a class="btn primary" href="${escapeHtml(v.returnUrl)}">Return to ${escapeHtml(MERCHANT_NAME)}</a>`
    : '';
  const close = credited && !v.returnUrl ? '<p class="muted close">You can close this page.</p>' : '';
  const receipt = `<button class="btn${v.returnUrl ? '' : ' primary'}" type="button" data-act="receipt">Save receipt</button>`;
  const copy =
    inTransit && sourceTx
      ? `<button class="btn" type="button" data-copy="${escapeHtml(sourceTx)}" aria-label="Copy transaction ID">` +
        `${icon('copy')}<span>Copy transaction ID</span></button>`
      : '';
  const bill = billed(v.config, v.customerId, toStellarUnits(v.amount), v.invoice)[0];
  const repeat = !bill || bill.recurring ? '<button class="btn" type="button" data-act="again">Pay again</button>' : '';
  const links = credited
    ? `<div class="acts">${back}${receipt}${repeat}</div>`
    : source || copy
      ? `<div class="acts">${source}${copy}</div>`
      : '';
  return (
    `<div class="stat"><div class="sh"><span class="badge-i ${head.tone}${credited ? ' tick' : ''}">${icon(head.icon)}</span><div><h2>` +
    `${escapeHtml(head.title)}</h2><p class="muted">${escapeHtml(head.sub)}</p></div></div>` +
    `${elsewhereNote(v)}${offline}${notes(v, unfound)}${eta}${leave}${again}
<ol class="steps">` +
    timeline(p, network, v.openedAt, v.unfound).map(stepHtml).join('') +
    `</ol>${links}${close}${details(p, network, sourceTx)}</div>`
  );
}

export function payHtml(v: PayView): string {
  const target = scanTarget(v.network, v.customerId, toStellarUnits(v.amount), v.config);
  const shown: PayView = target.kind === 'unavailable' ? { ...v, method: 'wallet' } : v;
  const body = v.progress.stage === 'waiting' ? picker(shown, target) : status(shown);
  return `${summary(shown)}<main class="right" id="main" aria-label="Payment"><div class="rin">${body}</div></main>${footer(FOOT)}`;
}

const EXAMPLE_LINK = 'pay.html?id=43&amount=2';

const unpaid = (body: string): string =>
  split(`Pay ${escapeHtml(MERCHANT_NAME)}`, '', 'Payment', body, '<span>Powered by Inflowtrace</span>');

export function demoHtml(): string {
  return unpaid(
    `<div class="stat">` +
      `<div class="sh"><h2>Demo business checkout</h2></div><p class="muted">` +
      `${MERCHANT_NAME} is a demo business. This is its checkout, run by Inflowtrace. ` +
      `A payment link carries a customer ID and an amount.</p><div class="acts">` +
      `<a class="btn primary" href="${escapeHtml(EXAMPLE_LINK)}">Pay 2 USDC as an example</a>` +
      `<a class="btn" href="./">Back to the desk</a></div></div>`,
  );
}

export function invalidHtml(why?: string): string {
  return unpaid(
    `<div class="stat">` +
      `<div class="sh"><span class="badge-i bad">${icon('x')}</span><h2>This payment link does not work</h2></div>` +
      `<p class="muted">${escapeHtml(why ?? '')}` +
      (why?.endsWith('new link.') ? '' : `${why ? ' ' : ''}Ask ${MERCHANT_NAME} for a new one.`) +
      `</p><div class="acts"><a class="btn" href="pay.html">Go to the checkout</a></div></div>`,
  );
}
