import { compactId, formatRounded, formatUsdc, short } from '../recovery/format.ts';
import { CREDIT_AT } from '../recovery/policy.ts';
import type { Settled, Treasury } from '../recovery/types.ts';
import { HAND_WRITTEN, SCANNED_LABELS, type ChainLink, type DeskItem, type DeskState } from './demo.ts';

const ESCAPES: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
export const escapeHtml = (value: string): string => value.replace(/[&<>"']/g, (c) => ESCAPES[c] ?? c);

const shown = (value: string): string => {
  const id = compactId(value);
  return id.length > 20 ? short(id) : id;
};

const link = (l: ChainLink): string => {
  const text = `<span class="hash" title="${escapeHtml(l.value)}">${escapeHtml(shown(l.value))}</span>`;
  return `<li>${escapeHtml(l.label)}: ${l.url === undefined ? text : `<a href="${escapeHtml(l.url)}">${text}</a>`}</li>`;
};

function links(item: DeskItem): string {
  const full = item.links.length ? item.links.map((l) => [l.label, l.value] as const) : [['Deposit hash', item.deposit.txHash] as const];
  const shownLinks = item.links.filter((l) => !SCANNED_LABELS.has(l.label));
  return `${item.links.length ? (shownLinks.length ? `<ul>${shownLinks.map(link).join('')}</ul>` : '') : `<p class="muted">${escapeHtml(HAND_WRITTEN)}</p>`}
<details class="full"><summary>Full values</summary>${full.map(([label, value]) => `<code class="hash">${escapeHtml(label)}: ${escapeHtml(value)}</code>`).join('')}</details>`;
}

const deployment = (item: DeskItem): string => (item.deployment === undefined ? '' : `<dt>Deployment</dt><dd>${escapeHtml(item.deployment)}</dd>`);

function memo(item: DeskItem): string {
  const { memo: m } = item.deposit;
  return m ? `<dt>Memo (${escapeHtml(m.type)})</dt><dd>${escapeHtml(m.value)}</dd>` : '';
}

const TAGS = { credit: 'Suggested credit', refund: 'Suggested refund', hold: 'Held', review: 'Needs review' };
const APPROVED_TAGS = { credit: 'Approved credit', refund: 'Approved refund', hold: 'Approved hold', review: 'Approved' };
const DONE_TAGS = { credit: 'Settled: credited', refund: 'Settled: refunded', hold: 'Settled: held', review: 'Settled', release: 'Settled: credited', payout: 'Settled: paid out' };

const decided = (item: StrayItem): StrayItem['choice'] => (item.approval?.signature === 'valid' ? item.approval.choice : item.choice);

const shownKind = (item: StrayItem): keyof typeof DONE_TAGS => (item.state === 'done' ? (item.deposit.chain?.settled?.kind ?? 'refund') : item.state === 'alert' ? 'refund' : decided(item).kind);

const filterKind = (item: StrayItem): string => (shownKind(item) === 'release' ? 'credit' : shownKind(item));

const ALERT_TAGS = { credit: 'Refunded, not approved', refund: 'Refunded, not approved', hold: 'Refunded, not approved', review: 'Refunded, not approved' };

const TAG_OF = { suggested: TAGS, approved: APPROVED_TAGS, done: DONE_TAGS, alert: ALERT_TAGS };
const tagOf = (state: keyof typeof TAG_OF, kind: keyof typeof DONE_TAGS): string => (kind === 'release' || kind === 'payout' ? DONE_TAGS[kind] : TAG_OF[state][kind]);
const TONE: Record<keyof typeof DONE_TAGS, string> = { credit: 'ok', refund: 'info', hold: 'warn', review: 'warn', release: 'ok', payout: '' };
const toneOf = (state: keyof typeof TAG_OF, kind: keyof typeof DONE_TAGS): string => (state === 'alert' ? 'bad' : state === 'done' && (kind === 'hold' || kind === 'review' || kind === 'payout') ? '' : TONE[kind]);
const badge = (item: StrayItem): string => {
  const kind = shownKind(item);
  return `<span class="${`badge ${toneOf(item.state, kind)}`.trim()}">${tagOf(item.state, kind)}</span>`;
};
const USDC_LABEL = 'USDC (Stellar testnet)';
export const DESK_TITLE = '<h1>Inflowtrace stray desk</h1>';

const assetLabel = (asset: string, treasury: Treasury, handWritten: boolean): string =>
  treasury.assets.includes(asset) ? (handWritten ? 'USDC (Hand-written example)' : 'USDC') : escapeHtml(asset);

function settledText({ kind, customerId }: Settled, approval: StrayItem['approval']): string {
  const customer = escapeHtml(customerId ?? '');
  const text = {
    refund: 'Refunded on chain by the treasury.',
    credit: `Credited on chain by the treasury to customer ${customer}.`,
    release: `Credited to customer ${customer} on chain by the treasury.`,
    payout: 'Paid out on chain by an approver, since no arrival record held it.',
  };
  const signed = approval?.signature === 'valid' ? approval.choice : undefined;
  const matches = signed && (kind === 'refund' ? signed.kind === 'refund' : (kind === 'credit' || kind === 'release') && signed.kind === 'credit' && String(signed.customerId) === customerId);
  return approval && matches ? `${text[kind]} Approved by ${escapeHtml(approval.by)}.` : text[kind];
}

export type StrayItem = DeskItem & { status: 'stray' };

const VIA_WORDS: Record<string, string> = { hook: 'Customer id in the transfer', muxed: 'Customer id in the address', memo: 'Memo on the transfer', 'hook, via deposit address': 'Deposit address' };
const viaWords = (via: string): string => VIA_WORDS[via] ?? via;

export function amountHtml(units: bigint): string {
  const rounded = formatRounded(units);
  return `<span title="${formatUsdc(units)}">${rounded === '0.00' && units > 0n ? formatUsdc(units) : rounded}</span>`;
}

const strayAmount = ({ deposit, exception }: StrayItem): string => (exception.belowMinimum ? `<span>${formatUsdc(deposit.amount)}</span>` : amountHtml(deposit.amount));

const owner = (c: StrayItem['candidates'][number], named: bigint | undefined): string => {
  const strong = c.score >= CREDIT_AT && c.customerId === named;
  return `<li><b>${escapeHtml(c.label)}</b> (id ${String(c.customerId)}) <span class="badge${strong ? ' ok' : ''}">${strong ? 'Strong' : 'Possible'} match</span> ${escapeHtml(c.evidence.join(' '))}</li>`;
};

const searchText = ({ deposit: d, sender, exception, candidates }: StrayItem): string =>
  [d.txHash, sender, formatUsdc(d.amount), exception.explanation, d.memo?.value ?? '', ...candidates.flatMap((c) => [c.label, String(c.customerId)])].join(' ');

function stray(item: StrayItem, treasury: Treasury, extra: (item: StrayItem) => string, back = false, banner: (item: StrayItem) => string = () => ''): string {
  const { deposit: d, exception: e, approval, state } = item;
  const choice = decided(item);
  const named = choice.kind === 'credit' ? choice.customerId : undefined;
  const owners = item.candidates.length
    ? `<ol class="owners">${item.candidates.map((c) => owner(c, named)).join('')}</ol>`
    : '<p>No likely owner.</p>';
  const settled = d.chain?.settled;
  const approved = settled
    ? ''
    : approval
    ? approval.signature === 'valid'
      ? `<p>Approved by ${escapeHtml(approval.by)} at ${escapeHtml(approval.at)}. Signature valid.</p>\n<p>Approved decision: ${escapeHtml(approval.verdict)}.</p>`
      : `<p><span class="bad">${approval.signature === 'unlisted' ? 'Signed by a key not on the approvers list.' : 'Signature does not match.'}</span> Not approved. Signed by ${escapeHtml(approval.by)}.</p>`
    : '<p class="muted">Not approved yet.</p>';
  const kind = shownKind(item);
  return `<article class="stray ${kind} ${state}" data-kind="${filterKind(item)}" data-tx="${escapeHtml(d.txHash)}">
${back ? '<button class="btn back" type="button" data-back>Back to the list</button>\n' : ''}<div class="det-h"><h3 class="amt">${strayAmount(item)} ${assetLabel(d.asset, treasury, item.links.length === 0)}</h3>${badge(item)}</div>
${banner(item)}${settled ? `<p>${settledText(settled, approval)}</p>\n` : ''}<p class="lead">${escapeHtml(e.explanation)}</p>
<dl class="kv sec"><dt>From</dt><dd>${escapeHtml(item.sender)}</dd>${deployment(item)}${memo(item)}</dl>
<h4>Likely owners</h4>
${owners}
${links(item)}
<p class="decision">${settled ? 'Suggested at the time' : 'Suggested decision'}: ${escapeHtml(item.verdict)}.</p>
${approved}
${extra(item)}</article>`;
}

export const when = ({ ledgerTime }: { ledgerTime: number }): string => (ledgerTime > 1e9 ? new Date(ledgerTime * 1000).toLocaleString('en-GB', { timeZone: 'UTC', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) : '');

function strayRow(item: StrayItem, index: number, treasury: Treasury): string {
  const { deposit: d } = item;
  return `<button class="row" type="button" data-kind="${filterKind(item)}" data-search="${escapeHtml(searchText(item))}" data-p="${String(index)}"><span class="amt">${strayAmount(item)} ${assetLabel(d.asset, treasury, item.links.length === 0)}</span>${badge(item)}<span class="sub"><span>${escapeHtml(item.exception.explanation)}</span><span class="when">${when(d)}</span></span></button>`;
}

export const straySplit = (strays: readonly StrayItem[], treasury: Treasury, extra: (item: StrayItem) => string, none: string, banner?: (item: StrayItem) => string): string =>
  strays.length
    ? `<div class="split" data-m="list"><div class="list">${strays.map((i, n) => strayRow(i, n, treasury)).join('')}</div><div class="det-wrap">${strays.map((i) => stray(i, treasury, extra, true, banner)).join('\n')}</div></div>`
    : `<p class="muted">${none}</p>`;

function chainCell(item: DeskItem): string {
  const linked = item.links.flatMap((l) => (l.url === undefined ? [] : [`<a href="${escapeHtml(l.url)}">${escapeHtml(l.label)}</a>`]));
  return linked.length ? linked.join('<br>') : escapeHtml(HAND_WRITTEN);
}

export function paidTable(items: readonly (DeskItem & { status: 'paid' })[]): string {
  if (!items.length) return '<p class="muted">No paid arrivals.</p>';
  const named = items.some((i) => i.deployment !== undefined);
  const rows = [...items].sort((a, b) => b.deposit.ledgerTime - a.deposit.ledgerTime).map((i) => `<tr><td class="when" data-label="Date">${when(i.deposit)}</td><td data-label="Amount">${amountHtml(i.deposit.amount)}</td><td data-label="Status"><span class="badge ok">Paid</span></td><td data-label="Customer">${escapeHtml(i.customer)} (${String(i.customerId)})</td><td data-label="From">${escapeHtml(i.sender)}</td><td data-label="Attributed by">${escapeHtml(viaWords(i.via))}</td><td data-label="Chain record">${chainCell(i)}</td>${named ? `<td data-label="Deployment">${escapeHtml(i.deployment ?? '')}</td>` : ''}</tr>`);
  return `<div class="table-wrap"><table class="ledger"><thead><tr><th>Date</th><th>Amount (USDC)</th><th>Status</th><th>Customer</th><th>From</th><th>Attributed by</th><th>Chain record</th>${named ? '<th>Deployment</th>' : ''}</tr></thead><tbody>${rows.join('')}</tbody></table></div>`;
}

export function ownTable(items: readonly (DeskItem & { status: 'own' })[]): string {
  if (!items.length) return '';
  const rows = items.map((i) => `<tr><td data-label="From">${escapeHtml(i.sender)}</td><td data-label="Amount">${amountHtml(i.deposit.amount)}</td><td data-label="Chain record">${chainCell(i)}</td></tr>`);
  return `<h2>Treasury's own transfers</h2>
<p class="muted">Moves between the treasury's own accounts. They are not deposits and need no decision.</p>
<div class="table-wrap"><table><thead><tr><th>From</th><th>Amount (USDC)</th><th>Chain record</th></tr></thead><tbody>${rows.join('')}</tbody></table></div>`;
}

const sum = (items: readonly DeskItem[], treasury: Treasury): bigint => items.reduce((total, i) => (treasury.assets.includes(i.deposit.asset) ? total + i.deposit.amount : total), 0n);

export const strayCards = (strays: readonly StrayItem[], treasury: Treasury, extra: (item: StrayItem) => string, none: string): string =>
  `<section class="cards">${strays.length ? strays.map((i) => stray(i, treasury, extra)).join('\n') : `<p class="muted">${none}</p>`}</section>`;

export function groupDesk(items: readonly DeskItem[]): { paid: (DeskItem & { status: 'paid' })[]; own: (DeskItem & { status: 'own' })[]; open: StrayItem[]; done: StrayItem[] } {
  const strays = items.filter((i): i is StrayItem => i.status === 'stray');
  return {
    paid: items.filter((i) => i.status === 'paid'),
    own: items.filter((i) => i.status === 'own'),
    open: strays.filter((i) => i.state !== 'done'),
    done: strays.filter((i) => i.state === 'done'),
  };
}

function totalsHtml(items: readonly DeskItem[], treasury: Treasury): string {
  const { paid, open, done } = groupDesk(items);
  const inState = (state: DeskState): StrayItem[] => open.filter((i) => i.state === state);
  const only = (kind: string): StrayItem[] => inState('suggested').filter((i) => i.choice.kind === kind);
  const total = (cls: string, name: string, list: readonly DeskItem[]): string =>
    `<div class="total ${cls}"><span>${name}</span><b>${String(list.length)}</b><span class="muted" title="${formatUsdc(sum(list, treasury))} USDC">${formatRounded(sum(list, treasury))} USDC</span></div>`;
  const tiles = [
    total('paid', 'Paid', paid),
    total('credit', 'To credit', only('credit')),
    total('refund', 'To refund', only('refund')),
    total('hold', 'Held', only('hold')),
    total('review', 'Needs review', only('review')),
    total('approved', 'Approved', inState('approved')),
    total('done', 'Settled', done),
    ...(inState('alert').length ? [total('review', 'Refunded, not approved', inState('alert'))] : []),
  ].filter((tile) => !tile.includes('<b>0</b>'));
  return `<section class="totals" style="--n:${String(tiles.length)};--half:${String(Math.ceil(tiles.length / 2))}">${tiles.join('')}</section>`;
}

const SUGGESTIONS = `Suggestions only until a listed approver signs. Treasury asset: ${USDC_LABEL}.`;

const aboutHtml = (treasury: Treasury, intro: readonly string[]): string => `<p class="muted">Smallest amount attributed: ${formatUsdc(treasury.minAmount)} USDC.</p>
<p class="detail">Asset ids: ${treasury.assets.map(escapeHtml).join(' / ')}</p>
${intro.map((line) => `<p class="note">${escapeHtml(line)}</p>`).join('\n')}`;

export function deskBody(items: readonly DeskItem[], treasury: Treasury, intro: readonly string[], extra: (item: StrayItem) => string = () => ''): string {
  const { paid, own, open, done } = groupDesk(items);
  return `<p class="muted">${SUGGESTIONS}</p>
${totalsHtml(items, treasury)}
<h2>Strays</h2>
${strayCards([...open, ...done], treasury, extra, 'No strays.')}
<h2>Paid arrivals</h2>
${paidTable(paid)}
${ownTable(own)}
<h2>About this page</h2>
${aboutHtml(treasury, intro)}`;
}
