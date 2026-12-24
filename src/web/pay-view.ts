import { CHAINS, STELLAR_EXPLORER, type ChainName } from '../burn/chains.ts';
import { escapeHtml } from '../demo/page.ts';
import { formatRounded, formatUsdc } from '../recovery/format.ts';
import { MERCHANT_NAME, type WebConfig } from './config.ts';
import { icon, type IconName } from './icons.ts';
import {
  NETWORKS,
  SCAN_WAIT,
  STELLAR_ISSUER,
  WALLET_WAIT,
  amountView,
  clockTime,
  customerLabel,
  exactText,
  expectedMs,
  feeOf,
  fromStellarUnits,
  headline,
  networkLabel,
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
}

const MARK = (kind: string, shape: string): string =>
  `<svg class="mark ${kind}" viewBox="0 0 20 20" aria-hidden="true"><circle class="bg" cx="10" cy="10" r="10"/>${shape}</svg>`;
const MARKS: Record<NetworkId, string> = {
  'ethereum-sepolia': MARK(
    'eth',
    '<path class="fg" d="M10 3.5 6 10.2l4 2.3 4-2.3z"/><path class="fg" d="m6 11.2 4 5.3 4-5.3-4 2.3z" opacity=".8"/>',
  ),
  'base-sepolia': MARK(
    'base',
    '<path class="fg" d="M10 15.5a5.5 5.5 0 1 1 5.4-6.5H8.2v1.9h7.2a5.5 5.5 0 0 1-5.4 4.6z"/>',
  ),
  'arbitrum-sepolia': MARK('arb', '<path class="fg" d="m10 4 5 3v6l-5 3-5-3V7z" opacity=".9"/>'),
  'op-sepolia': MARK(
    'op',
    '<path class="fg" fill-rule="evenodd" d="M10 4.5a5.5 5.5 0 1 1 0 11 5.5 5.5 0 0 1 0-11zm0 2.2a3.3 3.3 0 1 0 0 6.6 3.3 3.3 0 0 0 0-6.6z"/>',
  ),
  'avalanche-fuji': MARK('avax', '<path class="fg" d="M10 4 16 15H4z"/>'),
  stellar: MARK(
    'xlm',
    '<path class="fg" transform="translate(10 10) scale(1.7) translate(-10 -8.15)" ' +
      'd="m10 4.8.9 2.4 2.5.2-1.9 1.6.6 2.5-2.1-1.4-2.1 1.4.6-2.5-1.9-1.6 2.5-.2z"/>',
  ),
};

const TAB = 'target="_blank" rel="noreferrer noopener"';
const faucetNote = (token: string, url: string): string =>
  `Your wallet also needs a little ${token} for gas. <a href="${url}" ${TAB}>Get ${token}</a>`;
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

export const brand = (back: string): string =>
  `<div class="bar-top">${back}<span class="logo" aria-hidden="true">${escapeHtml(MERCHANT_NAME.slice(0, 1))}` +
  `</span><span class="bn">${escapeHtml(MERCHANT_NAME)}</span><span class="badge warn tm">` +
  `${icon('flask')}Testnet</span></div>`;

const backLink = (returnUrl: string | undefined, canBack: boolean): string =>
  returnUrl
    ? `<a class="backb" href="${escapeHtml(returnUrl)}" aria-label="Back to ${escapeHtml(MERCHANT_NAME)}">${icon('back')}</a>`
    : canBack
      ? `<a class="backb" href="#" data-back aria-label="Back">${icon('back')}</a>`
      : '';

export const footer = (inner: string): string => `<footer class="lf"><div class="lfoot">${inner}</div></footer>`;

const copyButton = (value: string, what: string): string =>
  `<button class="btn cp" type="button" data-copy="${escapeHtml(value)}" aria-label="${what}">${icon('copy')}<span>Copy</span></button>`;

const row = (label: string, value: string, extra = ''): string =>
  `<div class="row${extra}"><dt>${label}</dt><dd>${value}</dd></div>`;

const usdc = (text: string): string => `${text} USDC`;

const roundedDown = (units: bigint): string => formatRounded(units - (units % 100_000n));

const shortId = (id: string): string => (id.length > 14 ? `${id.slice(0, 6)}…${id.slice(-4)}` : id);

const alertNote = (tone: string, name: IconName, html: string, role = 'alert'): string =>
  `<div class="res ${tone}" role="${role}">${icon(name)}<span>${html}</span></div>`;

const isInTransit = (p: Progress): boolean =>
  p.stage === 'sent' || p.stage === 'received' || p.stage === 'delayed' || (p.stage === 'underpaid' && p.sent === true);

const plannedFee = (v: PayView): bigint | undefined =>
  v.feeBps === undefined ? undefined : feeOf(toStellarUnits(v.amount), v.feeBps);

function offer(v: PayView, method: Method): string {
  if (v.network === 'stellar') return 'No fee, in seconds';
  if (method === 'wallet') return 'No fee, 15 to 20 min';
  const fee = plannedFee(v);
  const price = fee === undefined ? 'Small fee' : fee === 0n ? 'No fee' : `Up to ${exactText(fee)} USDC fee`;
  return `${price}, under 5 min`;
}

function feeWarning(v: PayView): string {
  if (v.network === 'stellar' || (plannedFee(v) ?? 1n) === 0n) return '';
  return (
    `<p class="hint">The fee comes out of your payment, so slightly less than ${amountView(v.amount).text} USDC ` +
    'is credited.</p>'
  );
}

function planned(v: PayView, method: Method | 'wallet'): { fee: string; credited: string } {
  const units = toStellarUnits(v.amount);
  if (v.network === 'stellar' || method === 'wallet') return { fee: 'None', credited: usdc(exactText(units)) };
  if (v.feeBps === undefined) return { fee: 'Calculating', credited: 'Calculating' };
  const fee = feeOf(units, v.feeBps);
  if (fee === 0n) return { fee: 'None', credited: usdc(exactText(units)) };
  return { fee: usdc(`Up to ${exactText(fee)}`), credited: usdc(`At least ${exactText(units - fee)}`) };
}

const viaWallet = (v: PayView): boolean =>
  v.method === 'wallet' || v.sourceTx !== undefined || v.progress.stage === 'sent';

const fit = (text: string): string =>
  text.length > 20 ? ' s3' : text.length > 16 ? ' s2' : text.length > 12 ? ' s1' : '';

function summary(v: PayView): string {
  const { progress: p } = v;
  const requested = amountView(v.amount).text;
  const paid = p.stage === 'credited' || p.stage === 'overpaid';
  const heading =
    isInTransit(p) && v.unfound !== true
      ? `On its way to ${MERCHANT_NAME}`
      : p.stage === 'underpaid'
        ? 'Still to pay'
        : paid
          ? `Paid to ${MERCHANT_NAME}`
          : `Top up your ${MERCHANT_NAME} account`;
  const big =
    p.stage === 'overpaid'
      ? formatRounded(p.received)
      : p.stage === 'underpaid' && !p.sent
        ? formatRounded(p.remaining)
        : requested;
  const total =
    p.stage === 'credited' || p.stage === 'overpaid'
      ? row('Credited', usdc(exactText(p.credited)), ' tot')
      : p.stage === 'underpaid'
        ? row('Remaining', usdc(formatRounded(p.remaining)), ' tot')
        : row('To be credited', planned(v, viaWallet(v) ? 'wallet' : v.method).credited, ' tot');
  const known = (p.stage === 'credited' || p.stage === 'overpaid') && p.burnKnown === true;
  const feeRow = paid
    ? !known
      ? ''
      : v.network === 'stellar'
        ? ''
        : row('Network fee', p.received > p.credited ? usdc(exactText(p.received - p.credited)) : 'None')
    : p.stage === 'waiting'
      ? row('Network fee', planned(v, v.method).fee)
      : '';
  return (
    `<section class="left" aria-label="Order summary"><div class="lin">${brand(backLink(v.returnUrl, v.canBack))}
<div><h1 class="label">${heading}</h1><div class="big${fit(big)}">${big}<small>USDC</small></div></div>
<details class="sum"${v.phone && !paid ? '' : ' open'}><summary>${icon('chev')}Order details</summary>
<dl class="ot"><div class="row th"><dt>Description</dt><dd>Amount</dd></div>
` +
    (paid && !known ? '' : row(paid ? 'Paid' : 'Account top-up', usdc(paid ? exactText(p.received) : requested))) +
    (p.stage === 'underpaid' ? row('Received so far', usdc(formatRounded(p.received))) : '') +
    `${feeRow}${total}</dl>
<dl class="ot">${row('Reference', escapeHtml(customerLabel(v.customerId)))}` +
    `${paid ? row('Date', new Date(p.at).toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'long' })) : ''}</dl></details>
` +
    (p.stage !== 'waiting'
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
<div class="sg"><details class="qrd"${v.phone ? '' : ' open'}><summary>${icon('chev')}Show QR code</summary>` +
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
      ? `<details class="more net"><summary>${icon('chev')}Before you send</summary>${note}</details>`
      : note) +
    (waiting
      ? `<details class="more"><summary>${icon('chev')}Details</summary><dl class="kv">${more}</dl></details>`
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
        `<li class="${i < w.done ? 'done' : active ? 'active' : ''}"><span class="n">` +
        `${i < w.done ? icon('check') : String(i + 1)}</span><div>${s}` +
        (active ? '<span class="wait">Confirm the request in your wallet</span>' : '') +
        `</div></li>`
      );
    })
    .join('');
  return (
    (w.missing ? missingWallet(v) : '') +
    who +
    (short && w.balance !== undefined
      ? alertNote('warn', 'alert', `Your wallet holds ${roundedDown(w.balance)} USDC, less than this payment.`)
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
  };
  const why =
    units > remaining
      ? `<p class="hint">Send at least ${exactText(units)} USDC. Anything above what is still owed is credited too.</p>`
      : '';
  return (
    lostNote(v) +
    why +
    (target.kind === 'unavailable' ? `<p class="hint">${escapeHtml(target.reason)}</p>` : '') +
    methodTabs(due, target) +
    (due.method === 'scan' ? scanPane(due, target, false) : walletPane(due))
  );
}

function picker(v: PayView, target: ScanTarget): string {
  const { method } = v;
  const open = v.wallet.paying === true;
  const nets = NETWORKS.map(
    (n) =>
      `<button type="button" data-net="${n}" aria-pressed="${String(n === v.network)}"${open ? ' disabled' : ''}>` +
      `${MARKS[n]}${networkLabel(n)}${n === v.network ? icon('check') : ''}</button>`,
  ).join('');
  return (
    `${lostNote(v)}<span class="label" id="pf">Pay from</span><details class="netd"${v.phone ? '' : ' open'}>` +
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
    `
<div class="pane">` +
    (v.offline ? offlineNote(v) : '') +
    `${method === 'scan' ? scanPane(v, target, true) : walletPane(v)}</div>`
  );
}

const stepHtml = (s: StepView): string =>
  `<li class="step ${s.state === 'todo' ? '' : s.state}"><span class="sd">` +
  `${s.state === 'done' ? icon('check') : ''}</span><div class="st"><b>${s.label}</b>` +
  `${s.detail ? `<span>${escapeHtml(s.detail)}</span>` : ''}</div><span class="tm2">` +
  `${s.at === undefined ? '' : clockTime(s.at)}</span></li>`;

function status(v: PayView): string {
  const { progress: p, network } = v;
  const base = headline(p, toStellarUnits(v.amount), network);
  if (!base) return '';
  const requested = amountView(v.amount).text;
  const credited = p.stage === 'credited' || p.stage === 'overpaid';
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
  const notes = unfound
    ? alertNote(
        'warn',
        'alert',
        'If your wallet sped it up or replaced it, it may still arrive. Check your wallet before paying again.',
      ) + '<div class="acts"><button class="btn primary" type="button" data-act="check">Check again</button></div>'
    : p.stage === 'underpaid' && !p.sent
      ? `<svg class="paid" aria-hidden="true"><rect width="${String((p.received * 100n) / (p.received + p.remaining))}%" height="100%"/></svg>` +
        (p.received < v.config.treasury.minAmount
          ? alertNote(
              'warn',
              'alert',
              `<b>Not credited yet.</b> ${formatRounded(p.received)} USDC is below the ${formatRounded(v.config.treasury.minAmount)} USDC minimum.`,
            )
          : '')
      : p.stage === 'overpaid'
        ? `<div class="res info">${icon('info')}<span>` +
          `<b>You sent ${exactText(p.received)} USDC and ${requested} USDC was requested.</b> The whole ` +
          `amount${network === 'stellar' ? '' : ', less the network fee,'} is credited.</span></div>`
        : '';
  const again = p.stage === 'underpaid' && !p.sent ? `<div class="pane">${rest(v, p.remaining)}</div>` : '';
  const sourceTx = sourceMatches(p, v.sentAt) ? v.sourceTx : undefined;
  const { explorer, explorerName } =
    network === 'stellar' ? { explorer: STELLAR_EXPLORER, explorerName: 'Stellar Expert' } : CHAINS[network];
  const view = (href: string, cls: string, name: string): string =>
    `<a class="${cls}" href="${escapeHtml(href)}" target="_blank" rel="noreferrer noopener">${icon('ext')}View on ${name}</a>`;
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
  const links = credited
    ? `<div class="acts">${back}${receipt}</div>`
    : source || copy
      ? `<div class="acts">${source}${copy}</div>`
      : '';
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
              ['Network fee, exact', p.received > p.credited ? p.received - p.credited : 0n],
            ]
          : []),
        ['Credited, exact', p.credited],
      ]
        .map(([k, n]) => `<dt>${String(k)}</dt><dd>${exactText(n as bigint)} USDC</dd>`)
        .join('')
    : '';
  const details = ids.length
    ? `<details class="more"${p.stage === 'sent' ? ' open' : ''}><summary>${icon('chev')}Details</summary>` +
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
        ? '<p class="hint">The payment is matched to your account by the customer ID in the address. ' +
          'It is not booked on chain.</p>'
        : '') +
      `</details>`
    : '';
  return (
    `<div class="stat"><div class="sh"><span class="badge-i ${head.tone}${credited ? ' tick' : ''}">${icon(head.icon)}</span><div><h2>` +
    `${escapeHtml(head.title)}</h2><p class="muted">${escapeHtml(head.sub)}</p></div></div>` +
    `${offline}${notes}${eta}${leave}${again}
<ol class="steps">` +
    timeline(p, network, v.openedAt, v.unfound).map(stepHtml).join('') +
    `</ol>${links}${close}${details}</div>`
  );
}

export function payHtml(v: PayView): string {
  const target = scanTarget(v.network, v.customerId, toStellarUnits(v.amount), v.config);
  const shown: PayView = target.kind === 'unavailable' ? { ...v, method: 'wallet' } : v;
  const body = v.progress.stage === 'waiting' ? picker(shown, target) : status(shown);
  return `${summary(shown)}<main class="right" id="main" aria-label="Payment"><div class="rin">${body}</div></main>${footer(FOOT)}`;
}

const EXAMPLE_LINK = 'pay.html?id=43&amount=2';

export function demoHtml(): string {
  return (
    `<main class="right" id="main" aria-label="Payment"><div class="rin">${brand('')}<div class="stat">` +
    `<div class="sh"><h2>Demo business checkout</h2></div><p class="muted">` +
    `${MERCHANT_NAME} is a demo business. This is its checkout, run by Inflowtrace. ` +
    `A payment link carries a customer ID and an amount.</p><div class="acts">` +
    `<a class="btn primary" href="${escapeHtml(EXAMPLE_LINK)}">Pay 2 USDC as an example</a>` +
    `<a class="btn" href="./">Back to the desk</a></div></div></div></main>` +
    footer('<span>Powered by Inflowtrace</span>')
  );
}

export function invalidHtml(): string {
  return (
    `<main class="right" id="main" aria-label="Payment"><div class="rin">${brand('')}<div class="stat">` +
    `<div class="sh"><span class="badge-i bad">${icon('x')}</span><h2>This payment link does not work</h2></div>` +
    `<p class="muted">Ask ${MERCHANT_NAME} for a new one.</p></div></div></main>` +
    footer('<span>Powered by Inflowtrace</span>')
  );
}
