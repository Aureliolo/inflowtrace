import { CHAINS, STELLAR_EXPLORER } from '../burn/chains.ts';
import { escapeHtml } from '../demo/page.ts';
import { formatRounded, formatUsdc } from '../recovery/format.ts';
import { MERCHANT_NAME, type WebConfig } from './config.ts';
import { icon, type IconName } from './icons.ts';
import { MAX_FAST_BPS } from '../burn/fee.ts';
import { NETWORKS, STELLAR_ISSUER, amountView, clockTime, createdTime, customerLabel, feeOf, fromStellarUnits, headline, networkLabel, restToPay, scanTarget, sourceMatches, timeline, toStellarUnits, type NetworkId, type Progress, type ScanTarget, type StepView } from './pay-model.ts';
import { qrHtml } from './qr.ts';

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
}

export interface PayView {
  config: WebConfig;
  phone: boolean;
  customerId: string;
  amount: string;
  network: NetworkId;
  method: Method;
  wallet: WalletView;
  progress: Progress;
  openedAt: number;
  receivedAt?: number;
  sourceTx?: string;
  sentAt?: number;
  unfound?: true;
  returnUrl?: string;
  lost?: true;
  offline?: true;
  canBack: boolean;
  feeBps?: number;
}

const MARK = (kind: string, shape: string): string => `<svg class="mark ${kind}" viewBox="0 0 20 20" aria-hidden="true"><circle class="bg" cx="10" cy="10" r="10"/>${shape}</svg>`;
const MARKS: Record<NetworkId, string> = {
  'ethereum-sepolia': MARK('eth', '<path class="fg" d="M10 3.5 6 10.2l4 2.3 4-2.3z"/><path class="fg" d="m6 11.2 4 5.3 4-5.3-4 2.3z" opacity=".8"/>'),
  'base-sepolia': MARK('base', '<path class="fg" d="M10 15.5a5.5 5.5 0 1 1 5.4-6.5H8.2v1.9h7.2a5.5 5.5 0 0 1-5.4 4.6z"/>'),
  stellar: MARK('xlm', '<path class="fg" transform="translate(10 10) scale(1.7) translate(-10 -10.4)" d="m10 4.8.9 2.4 2.5.2-1.9 1.6.6 2.5-2.1-1.4-2.1 1.4.6-2.5-1.9-1.6 2.5-.2z"/>'),
};

const FAUCETS: Record<NetworkId, string> = {
  'ethereum-sepolia': 'Also needs a little Sepolia ETH for gas. <a href="https://cloud.google.com/application/web3/faucet/ethereum/sepolia" target="_blank" rel="noreferrer noopener">Get Sepolia ETH</a>',
  'base-sepolia': 'Also needs a little Base Sepolia ETH for gas. <a href="https://www.alchemy.com/faucets/base-sepolia" target="_blank" rel="noreferrer noopener">Get Base Sepolia ETH</a>',
  stellar: 'The wallet needs a USDC trustline and a little XLM for the account reserve. <a href="https://lab.stellar.org/account/create" target="_blank" rel="noreferrer noopener">Get test XLM</a>',
};

const WARNINGS: Record<NetworkId, string> = {
  'ethereum-sepolia': '<b>Only USDC on Ethereum Sepolia.</b> Other assets and networks lose funds.',
  'base-sepolia': '<b>Only USDC on Base Sepolia.</b> Other assets and networks lose funds.',
  stellar: '<b>Only USDC on Stellar.</b> No memo needed.',
};

const brand = (canBack: boolean): string => `<div class="bar-top">${canBack ? `<a class="backb" href="#" data-back aria-label="Back to ${escapeHtml(MERCHANT_NAME)}">${icon('back')}</a>` : ''}<span class="logo" aria-hidden="true">${escapeHtml(MERCHANT_NAME.slice(0, 1))}</span><span class="bn">${escapeHtml(MERCHANT_NAME)}</span><span class="badge warn tm">${icon('flask')}Testnet</span></div>`;

const FOOT = `<span>Powered by Inflowtrace</span><a href="https://faucet.circle.com" target="_blank" rel="noreferrer noopener">Get test USDC</a><a href="mailto:billing@northwindsupply.example">Contact ${escapeHtml(MERCHANT_NAME)}</a>`;



const copyButton = (value: string, what: string): string => `<button class="btn cp" type="button" data-copy="${escapeHtml(value)}" aria-label="${what}">${icon('copy')}<span>Copy</span></button>`;

const row = (label: string, value: string, extra = ''): string => `<div class="row${extra}"><dt>${label}</dt><dd>${value}</dd></div>`;

const usdc = (text: string): string => `${text} USDC`;

const grouped = (units: bigint): string => amountView(fromStellarUnits(units)).text;

const shortId = (id: string): string => (id.length > 14 ? `${id.slice(0, 6)}…${id.slice(-4)}` : id);

const LEAVE = '<p class="muted">You can close this page. The credit happens without it.</p>';

const MINUS = '−';

type FeeKind = 'actual' | 'estimate' | 'max';

const FEE_PREFIX: Record<FeeKind, string> = { actual: '', estimate: 'About ', max: 'Up to ' };

function feeView(v: PayView): { fee: bigint; kind: FeeKind } | undefined {
  const { progress: p } = v;
  if (v.network === 'stellar' || p.stage === 'underpaid') return undefined;
  if (p.stage === 'credited' || p.stage === 'overpaid') return { fee: p.received > p.credited ? p.received - p.credited : 0n, kind: 'actual' };
  if (v.sourceTx !== undefined || (p.stage === 'waiting' && v.method === 'wallet')) return { fee: 0n, kind: 'actual' };
  const units = toStellarUnits(v.amount);
  return v.feeBps === undefined ? { fee: feeOf(units, MAX_FAST_BPS), kind: 'max' } : { fee: feeOf(units, v.feeBps), kind: 'estimate' };
}

function summary(v: PayView): string {
  const { progress: p } = v;
  const requested = amountView(v.amount).text;
  const fee = feeView(v);
  const paid = p.stage === 'credited' || p.stage === 'overpaid';
  const heading = p.stage === 'underpaid' ? 'Still to pay' : p.stage !== 'waiting' && p.stage !== 'sent' ? `Paid to ${MERCHANT_NAME}` : `Top up your ${MERCHANT_NAME} account`;
  const big = p.stage === 'overpaid' ? formatRounded(p.received) : p.stage === 'underpaid' ? formatRounded(p.remaining) : requested;
  const toBe = fee ? grouped(toStellarUnits(v.amount) - fee.fee) : requested;
  const total =
    p.stage === 'credited' || p.stage === 'overpaid'
      ? row('Credited', usdc(grouped(p.credited)), ' tot')
      : p.stage === 'underpaid'
        ? row('Remaining', usdc(formatRounded(p.remaining)), ' tot')
        : row('To be credited', usdc((fee ? FEE_PREFIX[fee.kind] : '') + toBe), ' tot');
  const feeRow = fee ? row('Network fee', fee.fee === 0n ? 'None' : usdc(`${FEE_PREFIX[fee.kind]}${MINUS}${formatUsdc(fee.fee)}`)) : '';
  return `<section class="left" aria-label="Order summary"><div class="lin">${brand(v.canBack)}
<div><h1 class="label">${heading}</h1><div class="big">${big}<small>USDC</small></div></div>
<details class="sum"${v.phone ? '' : ' open'}><summary>${icon('chev')}Order details</summary>
<dl class="ot"><div class="row th"><dt>Description</dt><dd>Amount</dd></div>
${row(paid ? 'Paid' : 'Account top-up', usdc(p.stage === 'overpaid' ? formatRounded(p.received) : requested))}${p.stage === 'underpaid' ? row('Received so far', usdc(formatRounded(p.received))) : ''}${feeRow}${total}</dl>
<dl class="ot">${row('Reference', escapeHtml(customerLabel(v.customerId)))}${p.stage === 'credited' || p.stage === 'overpaid' ? row('Credited at', clockTime(p.at)) : ''}${row('Created', createdTime(v.openedAt))}</dl></details>
<div class="next"><span class="label">What happens next</span><ol><li>${v.network === 'stellar' ? 'You send USDC on Stellar.' : `You pay on ${networkLabel(v.network)}.`}</li><li>${v.network === 'stellar' ? 'It arrives within seconds.' : 'Circle moves it to Stellar, usually under 5 minutes.'}</li><li>This page says when it is credited.</li></ol></div>
<div class="lfoot d">${FOOT}</div></div></section>`;
}

function scanPane(v: PayView, target: ScanTarget, waiting: boolean): string {
  if (target.kind === 'unavailable') return '';
  const label = target.kind === 'evm' ? networkLabel(target.chain) : 'Stellar';
  const more =
    target.kind === 'evm'
      ? `<dt>USDC contract</dt><dd>${target.usdc}</dd><dt>Chain ID</dt><dd>${String(target.chainId)}</dd><dt>Payment link</dt><dd>${escapeHtml(target.uri)}</dd>`
      : `<dt>Asset</dt><dd>USDC, ${STELLAR_ISSUER.slice(0, 8)}…${STELLAR_ISSUER.slice(-5)}</dd>`;
  return `${waiting ? '<div class="live"><span><span class="d"></span>Waiting for payment</span></div>' : ''}
<div class="sg"><details class="qrd"${v.phone ? '' : ' open'}><summary>${icon('chev')}Show QR code</summary>${qrHtml(target.kind === 'evm' ? target.uri : target.address, `QR code for the ${label} payment`)}<p class="hint cap">Scan with your phone</p></details>
<div class="kvl"><div class="kr"><div><span class="fl">Amount</span><span class="fv">${amountView(target.amount).text} <small>USDC</small></span></div>${copyButton(target.amount, 'Copy amount')}</div>
<div class="kr"><div><span class="fl">Deposit address</span><span class="fv a${target.kind === 'evm' ? ' e' : ''}">${target.address}</span></div>${copyButton(target.address, 'Copy address')}</div></div></div>
<div class="res warn o-warn" role="note">${icon('alert')}<span>${WARNINGS[v.network]}${target.kind === 'stellar' ? ` Works with Freighter. If your wallet rejects this address, use ${waiting ? '<a href="#" data-method="wallet">Connect wallet</a>' : 'Connect wallet'}.` : ''}</span></div>
<p class="hint o-hint">${FAUCETS[v.network]}</p>
<div class="acts o-acts">${waiting ? `<button class="pay dk" type="button" data-method="wallet">${icon('wallet')}Connect wallet</button>` : ''}</div>
${waiting ? `<details class="more"><summary>${icon('chev')}Details</summary><dl class="kv">${more}</dl></details>` : ''}`;
}

const WALLET_STEPS: Record<'evm' | 'stellar', string[]> = { evm: ['Connect your wallet', 'Approve USDC spending', 'Confirm payment'], stellar: ['Connect Freighter', 'Confirm payment'] };

const STUCK = '<b>Still waiting on your wallet.</b> Do not pay again. If you rejected it there, reload this page.';

const REQUEST_OPEN = 'Finish or reject the request in your wallet first.';

function walletPane(v: PayView): string {
  const { wallet: w, network } = v;
  const label = w.connected ? `Pay ${amountView(v.amount).text} USDC` : network === 'stellar' ? 'Connect Freighter' : 'Connect wallet';
  const steps = WALLET_STEPS[network === 'stellar' ? 'stellar' : 'evm'].map((s) => (w.approved && s === 'Approve USDC spending' ? 'Send USDC' : s));
  const list = steps.map((s, i) => {
    const active = i === w.done && w.busy;
    return `<li class="${i < w.done ? 'done' : active ? 'active' : ''}"><span class="n">${i < w.done ? icon('check') : String(i + 1)}</span><div>${s}${active ? '<span class="wait">Confirm the request in your wallet</span>' : ''}</div></li>`;
  }).join('');
  const note = (tone: string, name: IconName, html: string): string => `<div class="res ${tone}" role="alert">${icon(name)}<span>${html}</span></div>`;
  return `${w.missing ? note('bad', 'x', `<b>No wallet found.</b> Pay by <a href="#" data-method="scan">scan or copy</a> instead.${network === 'stellar' ? ' <a href="https://www.freighter.app" target="_blank" rel="noreferrer noopener">Install Freighter</a>' : ''}`) : ''}${w.error ? note('bad', 'x', escapeHtml(w.error)) : ''}${w.warning ? note('warn', 'alert', escapeHtml(w.warning)) : ''}${w.stuck && w.busy ? note('warn', 'alert', STUCK) : ''}
${w.missing ? '' : `<ol class="how">${list}</ol>
<button class="pay" type="button" data-act="${w.connected ? 'pay' : 'connect'}"${w.busy ? ' disabled' : ''}>${w.busy ? '<span class="spin" aria-hidden="true"></span>' : icon('wallet')}${label}</button>`}
<p class="hint">${FAUCETS[network]}</p><p class="hint">Payments cannot be undone once sent.</p>`;
}

function rest(v: PayView, remaining: bigint): string {
  const units = restToPay(remaining, v.config.treasury.minAmount, v.network);
  const target = scanTarget(v.network, v.customerId, units, v.config);
  const why = units > remaining ? `<p class="hint">Send at least ${grouped(units)} USDC. Anything above what is still owed is credited too.</p>` : '';
  if (target.kind !== 'unavailable') return why + scanPane(v, target, false);
  return `${why}<p class="hint">${escapeHtml(target.reason)}</p>${walletPane({ ...v, amount: fromStellarUnits(units) })}`;
}

function picker(v: PayView, target: ScanTarget): string {
  const method: Method = target.kind === 'unavailable' ? 'wallet' : v.method;
  const open = v.wallet.paying === true;
  const nets = NETWORKS.map((n) => `<button type="button" data-net="${n}" aria-pressed="${String(n === v.network)}"${open ? ' disabled' : ''}>${MARKS[n]}${networkLabel(n)}</button>`).join('');
  const tab = (id: Method, text: string, name: IconName): string =>
    `<button role="tab" type="button" data-method="${id}" aria-selected="${String(method === id)}" tabindex="${method === id ? '0' : '-1'}"${id === 'scan' && (open || target.kind === 'unavailable') ? ' disabled' : ''}>${icon(name)}${text}</button>`;
  const dropped = v.lost ? `${alertNote('bad', 'x', 'Your payment did not go through. You can pay again.')}<p class="muted">If your wallet sped up or replaced this payment, check it before paying again.</p>` : '';
  if (v.offline && !open) return alertNote('warn', 'alert', OFFLINE);
  return `${dropped}<span class="label" id="pf">Pay from</span><div class="tabs" role="group" aria-labelledby="pf">${nets}</div>
<div class="mt" role="tablist" aria-label="Payment method">${tab('scan', 'Scan or copy', 'qr')}${tab('wallet', 'Connect wallet', 'wallet')}</div>
${open ? `<p class="hint">${REQUEST_OPEN}</p>` : ''}${target.kind === 'unavailable' ? `<p class="hint">${escapeHtml(target.reason)}</p>` : ''}
${v.progress.stage === 'waiting' && v.progress.earlier ? `<div class="res info" role="note">${icon('info')}<span>A payment of ${formatUsdc(v.progress.earlier)} USDC for this customer arrived. It was sent before this link opened, so it is not counted here.</span></div>` : ''}
<div class="pane">${v.offline ? alertNote('warn', 'alert', OFFLINE) : ''}${method === 'scan' ? scanPane(v, target, true) : walletPane(v)}</div>`;
}

const stepHtml = (s: StepView): string =>
  `<li class="step ${s.state === 'todo' ? '' : s.state}"><span class="sd">${s.state === 'done' ? icon('check') : ''}</span><div class="st"><b>${s.label}</b>${s.detail ? `<span>${escapeHtml(s.detail)}</span>` : ''}</div><span class="tm2">${s.at === undefined ? '' : clockTime(s.at)}</span></li>`;

const OFFLINE = '<b>Cannot check for payments right now.</b> Retrying. Do not pay again if you already sent it.';

const alertNote = (tone: string, name: IconName, html: string): string => `<div class="res ${tone}" role="alert">${icon(name)}<span>${html}</span></div>`;

function status(v: PayView): string {
  const { progress: p, network } = v;
  const base = headline(p, toStellarUnits(v.amount), network, v.receivedAt);
  if (!base) return '';
  const requested = amountView(v.amount).text;
  const credited = p.stage === 'credited' || p.stage === 'overpaid';
  const inTransit = p.stage === 'sent' || p.stage === 'delayed' || (p.stage === 'underpaid' && p.sent);
  const head = inTransit && v.unfound ? { tone: 'warn', icon: 'clock', title: 'Checking your payment', sub: `Your payment from ${networkLabel(network)} has not shown up yet.` } as const : base;
  const offline = v.offline ? alertNote('warn', 'alert', OFFLINE) : '';
  const leave = (inTransit || p.stage === 'received') && !v.unfound ? LEAVE : '';
  const notes =
    inTransit && v.unfound
      ? alertNote('warn', 'alert', '<b>We cannot find this payment.</b> If your wallet sped it up or replaced it, it may still arrive. Check your wallet before paying again.')
      : inTransit
      ? alertNote('warn', 'alert', `<b>Do not pay again.</b> It is credited automatically once the transfer clears.${p.stage === 'sent' ? ` This can take a few minutes on ${networkLabel(network)}.` : ''} If it takes much longer, contact ${MERCHANT_NAME}.`)
      : p.stage === 'underpaid'
        ? alertNote('warn', 'alert', p.received >= v.config.treasury.minAmount ? `<b>Part paid.</b> ${formatRounded(p.received)} USDC will be credited and ${formatRounded(p.remaining)} USDC is still owed.` : `<b>Not credited yet.</b> ${formatRounded(p.received)} USDC is below the ${formatRounded(v.config.treasury.minAmount)} USDC minimum.`)
        : p.stage === 'overpaid'
          ? `<div class="res info">${icon('info')}<span><b>You sent ${formatRounded(p.received)} USDC and ${requested} USDC was requested.</b> The whole amount${network === 'stellar' ? '' : ', less the network fee,'} is credited.</span></div>`
          : '';
  const again = p.stage === 'underpaid' && !p.sent ? `<div class="pane">${rest(v, p.remaining)}</div>` : '';
  const sourceTx = sourceMatches(p, v.sentAt) ? v.sourceTx : undefined;
  const explorer = network === 'stellar' ? STELLAR_EXPLORER : CHAINS[network].explorer;
  const explorerName = network === 'stellar' ? 'Stellar Expert' : network === 'base-sepolia' ? 'BaseScan' : 'Etherscan';
  const source = sourceTx && (p.stage === 'sent' || (credited && network !== 'stellar')) ? `<a class="${v.returnUrl ? 'lnk' : 'btn'}" href="${explorer}${escapeHtml(sourceTx)}" target="_blank" rel="noreferrer noopener">${icon('ext')}View on ${explorerName}</a>` : '';
  const back = v.returnUrl ? `<a class="btn primary" href="${escapeHtml(v.returnUrl)}">Return to ${escapeHtml(MERCHANT_NAME)}</a>` : '';
  const close = credited && !v.returnUrl && network !== 'stellar' ? '<p class="muted close">You can close this page.</p>' : '';
  const viewTx = credited ? `<a class="${v.returnUrl ? 'lnk' : 'btn primary'}" href="${STELLAR_EXPLORER}${escapeHtml(p.txHash)}" target="_blank" rel="noreferrer noopener">${icon('ext')}${v.returnUrl ? 'View on Stellar Expert' : 'View payment'}</a>` : '';
  const copy = inTransit && sourceTx ? `<button class="btn" type="button" data-copy="${escapeHtml(sourceTx)}" aria-label="Copy transaction ID">${icon('copy')}<span>Copy transaction ID</span></button>` : '';
  const links = credited ? `<div class="acts">${back}${viewTx}${source}</div>` : source || copy ? `<div class="acts">${source}${copy}</div>` : '';
  const ids: [string, string][] = [...(sourceTx ? [['Source transaction', sourceTx] as [string, string]] : []), ...(credited ? [['Stellar transaction', p.txHash] as [string, string]] : [])];
  const details = ids.length ? `<details class="more"${p.stage === 'sent' ? ' open' : ''}><summary>${icon('chev')}Details</summary><dl class="kv">${ids.map(([k, id]) => `<dt>${k}</dt><dd>${escapeHtml(shortId(id))} ${copyButton(id, `Copy ${k.toLowerCase()}`)}</dd>`).join('')}</dl>${credited && network === 'stellar' ? '<p class="hint">The payment is matched to your account by the customer id in the address. It is not booked on chain.</p>' : ''}</details>` : '';
  return `<div class="stat"><div class="sh"><span class="badge-i ${head.tone}">${icon(head.icon)}</span><div><h2>${escapeHtml(head.title)}</h2><p class="muted">${escapeHtml(head.sub)}</p></div></div>${offline}${notes}${leave}${again}
<ol class="steps">${timeline(p, network, v.openedAt, v.receivedAt, v.unfound).map(stepHtml).join('')}</ol>${links}${close}${details}</div>`;
}

export function payHtml(v: PayView): string {
  const target = scanTarget(v.network, v.customerId, toStellarUnits(v.amount), v.config);
  const body = v.progress.stage === 'waiting' ? picker(v, target) : status(v);
  return `${summary(v)}<main class="right" id="main" aria-label="Payment"><div class="rin">${body}<div class="lfoot m">${FOOT}</div></div></main>`;
}

export const invalidHtml = (reason: string, canBack: boolean): string =>
  `<main class="right" id="main" aria-label="Payment"><div class="rin">${brand(canBack)}<div class="stat"><div class="sh"><span class="badge-i bad">${icon('x')}</span><h2>This link is not valid</h2></div><p class="muted">${escapeHtml(reason)} It cannot take payments. Ask the sender for the correct link.</p>${canBack ? '<div class="acts"><a class="btn primary" href="#" data-back>Go back</a></div>' : ''}</div><div class="lfoot m">${FOOT}</div></div></main>`;
