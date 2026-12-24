import { compactId, formatRounded, formatUsdc, short } from "../recovery/format.js";
import { CREDIT_AT } from "../recovery/policy.js";
import { HAND_WRITTEN, decidedDifferently, SCANNED_LABELS, } from "./demo.js";
const ESCAPES = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
export const escapeHtml = (value) => value.replace(/[&<>"']/g, (c) => ESCAPES[c] ?? c);
const shown = (value) => {
    const id = compactId(value);
    return id.length > 20 ? short(id) : id;
};
const link = (l) => {
    const text = `<span class="hash" title="${escapeHtml(l.value)}">${escapeHtml(shown(l.value))}</span>`;
    return `<li>${escapeHtml(l.label)}: ${l.url === undefined ? text : `<a href="${escapeHtml(l.url)}">${text}</a>`}</li>`;
};
function links(item) {
    const full = item.links.length
        ? item.links.map((l) => [l.label, l.value])
        : [['Deposit hash', item.deposit.txHash]];
    const shownLinks = item.links.filter((l) => !SCANNED_LABELS.has(l.label));
    return ((item.links.length
        ? shownLinks.length
            ? `<ul>${shownLinks.map(link).join('')}</ul>`
            : ''
        : `<p class="muted">${escapeHtml(HAND_WRITTEN)}</p>`) +
        `
<details class="full"><summary>Full values</summary>` +
        full.map(([label, value]) => `<code class="hash">${escapeHtml(label)}: ${escapeHtml(value)}</code>`).join('') +
        `</details>`);
}
const deployment = (item) => item.deployment === undefined ? '' : `<dt>Deployment</dt><dd>${escapeHtml(item.deployment)}</dd>`;
function memo(item) {
    const { memo: m } = item.deposit;
    return m ? `<dt>Memo (${escapeHtml(m.type)})</dt><dd>${escapeHtml(m.value)}</dd>` : '';
}
const TAGS = { credit: 'Suggested credit', refund: 'Suggested refund', hold: 'Held', review: 'Needs review' };
const APPROVED_TAGS = {
    credit: 'Approved credit',
    refund: 'Approved refund',
    hold: 'Approved hold',
    review: 'Approved',
};
const DONE_TAGS = {
    credit: 'Settled: credited',
    refund: 'Settled: refunded',
    hold: 'Settled: held',
    review: 'Settled',
    release: 'Settled: credited',
    payout: 'Settled: paid out',
};
const decided = (item) => item.approval?.signature === 'valid' ? item.approval.choice : item.choice;
const shownKind = (item) => item.state === 'done'
    ? (item.deposit.chain?.settled?.kind ?? 'refund')
    : item.state === 'alert'
        ? 'refund'
        : decided(item).kind;
const filterKind = (item) => (shownKind(item) === 'release' ? 'credit' : shownKind(item));
const ALERT_TAGS = {
    credit: 'Refunded, not approved',
    refund: 'Refunded, not approved',
    hold: 'Refunded, not approved',
    review: 'Refunded, not approved',
};
const TAG_OF = { suggested: TAGS, approved: APPROVED_TAGS, done: DONE_TAGS, alert: ALERT_TAGS };
const tagOf = (state, kind) => kind === 'release' || kind === 'payout' ? DONE_TAGS[kind] : TAG_OF[state][kind];
const TONE = {
    credit: 'ok',
    refund: 'info',
    hold: 'warn',
    review: 'warn',
    release: 'ok',
    payout: '',
};
const toneOf = (state, kind) => state === 'alert'
    ? 'bad'
    : state === 'done' && (kind === 'hold' || kind === 'review' || kind === 'payout')
        ? ''
        : TONE[kind];
const badge = (item) => {
    const kind = shownKind(item);
    return `<span class="${`badge ${toneOf(item.state, kind)}`.trim()}">${tagOf(item.state, kind)}</span>`;
};
const USDC_LABEL = 'USDC (Stellar testnet)';
export const DESK_TITLE = '<h1>Inflowtrace desk</h1>';
const assetLabel = (asset, treasury, handWritten) => treasury.assets.includes(asset) ? (handWritten ? 'USDC (Hand-written example)' : 'USDC') : escapeHtml(asset);
function settledText({ kind, customerId }, approval) {
    const customer = escapeHtml(customerId ?? '');
    const text = {
        refund: 'Refunded on chain by the treasury.',
        credit: `Credited on chain by the treasury to customer ${customer}.`,
        release: `Credited to customer ${customer} on chain by the treasury.`,
        payout: 'Paid out on chain by an approver, since no arrival record held it.',
    };
    const signed = approval?.signature === 'valid' ? approval.choice : undefined;
    const matches = signed &&
        (kind === 'refund'
            ? signed.kind === 'refund'
            : (kind === 'credit' || kind === 'release') &&
                signed.kind === 'credit' &&
                String(signed.customerId) === customerId);
    return approval && matches ? `${text[kind]} Approved by ${escapeHtml(approval.by)}.` : text[kind];
}
const VIA_WORDS = {
    hook: 'Customer id in the transfer',
    muxed: 'Customer id in the address',
    memo: 'Memo on the transfer',
    'hook, via deposit address': 'Deposit address',
};
const viaWords = (via) => VIA_WORDS[via] ?? via;
export function amountHtml(units) {
    const rounded = formatRounded(units);
    return `<span title="${formatUsdc(units)}">${rounded === '0.00' && units > 0n ? formatUsdc(units) : rounded}</span>`;
}
const strayAmount = ({ deposit, exception }) => exception.belowMinimum ? `<span>${formatUsdc(deposit.amount)}</span>` : amountHtml(deposit.amount);
const owner = (c, named) => {
    const strong = c.score >= CREDIT_AT && c.customerId === named;
    return (`<li><b>${escapeHtml(c.label)}</b> (id ${String(c.customerId)}) <span class="badge${strong ? ' ok' : ''}">` +
        `${strong ? 'Strong' : 'Possible'} match</span> ${escapeHtml(c.evidence.join(' '))}</li>`);
};
function stray(item, treasury, extra) {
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
                ? `<p>Approved by ${escapeHtml(approval.by)} at ${escapeHtml(approval.at)}. Signature valid.</p>\n` +
                    `<p>Approved decision: ${escapeHtml(approval.verdict)}.</p>`
                : `<p><span class="bad">` +
                    (approval.signature === 'unlisted'
                        ? 'Signed by a key not on the approvers list.'
                        : 'Signature does not match.') +
                    `</span> Not approved. Signed by ${escapeHtml(approval.by)}.</p>`
            : '<p class="muted">Not approved yet.</p>';
    const changedText = decidedDifferently(item);
    const kind = shownKind(item);
    return (`<article class="stray ${kind} ${state}" data-kind="${filterKind(item)}" data-tx="${escapeHtml(d.txHash)}">
<div class="det-h"><h3 class="amt">` +
        `${strayAmount(item)} ${assetLabel(d.asset, treasury, item.links.length === 0)}</h3>${badge(item)}</div>
${settled ? `<p>${settledText(settled, approval)}</p>\n` : ''}<p class="lead">${escapeHtml(e.explanation)}</p>
<dl class="kv sec"><dt>From</dt><dd>${escapeHtml(item.sender)}</dd>${deployment(item)}${memo(item)}</dl>
<h4>Likely owners</h4>
${owners}
${links(item)}
<p class="decision">` +
        (changedText === null
            ? `${settled ? 'Suggested at the time' : 'Suggested decision'}: ${escapeHtml(item.verdict)}.`
            : escapeHtml(changedText)) +
        ` Today the desk suggests ${escapeHtml(item.verdict)}.</p>
${approved}
${extra(item)}</article>`);
}
export const when = ({ ledgerTime }) => ledgerTime > 1e9
    ? new Date(ledgerTime * 1000).toLocaleString('en-GB', {
        timeZone: 'UTC',
        day: 'numeric',
        month: 'short',
        hour: '2-digit',
        minute: '2-digit',
    })
    : '';
function chainCell(item) {
    const linked = item.links.flatMap((l) => l.url === undefined ? [] : [`<a href="${escapeHtml(l.url)}">${escapeHtml(l.label)}</a>`]);
    return linked.length ? linked.join('<br>') : escapeHtml(HAND_WRITTEN);
}
export function paidTable(items) {
    if (!items.length)
        return '<p class="muted">No paid arrivals.</p>';
    const named = items.some((i) => i.deployment !== undefined);
    const rows = [...items]
        .sort((a, b) => b.deposit.ledgerTime - a.deposit.ledgerTime)
        .map((i) => `<tr><td class="when" data-label="Date">${when(i.deposit)}</td><td data-label="Amount">` +
        `${amountHtml(i.deposit.amount)}</td><td data-label="Status"><span class="badge ok">Paid</span></td>` +
        `<td data-label="Customer">${escapeHtml(i.customer)} (${String(i.customerId)})</td><td data-label="From">` +
        `${escapeHtml(i.sender)}</td><td data-label="Attributed by">${escapeHtml(viaWords(i.via))}</td>` +
        `<td data-label="Chain record">${chainCell(i)}</td>` +
        (named ? `<td data-label="Deployment">${escapeHtml(i.deployment ?? '')}</td>` : '') +
        `</tr>`);
    return (`<div class="table-wrap"><table class="ledger"><thead><tr><th>Date</th><th>Amount (USDC)</th><th>Status</th>` +
        `<th>Customer</th><th>From</th><th>Attributed by</th><th>Chain record</th>${named ? '<th>Deployment</th>' : ''}` +
        `</tr></thead><tbody>${rows.join('')}</tbody></table></div>`);
}
export function ownTable(items) {
    if (!items.length)
        return '';
    const rows = items.map((i) => `<tr><td data-label="From">${escapeHtml(i.sender)}</td><td data-label="Amount">${amountHtml(i.deposit.amount)}` +
        `</td><td data-label="Chain record">${chainCell(i)}</td></tr>`);
    return `<h2>Treasury's own transfers</h2>
<p class="muted">Moves between the treasury's own accounts. They are not deposits and need no decision.</p>
<div class="table-wrap"><table><thead><tr><th>From</th><th>Amount (USDC)</th><th>Chain record</th></tr></thead><tbody>${rows.join('')}</tbody></table></div>`;
}
const sum = (items, treasury) => items.reduce((total, i) => (treasury.assets.includes(i.deposit.asset) ? total + i.deposit.amount : total), 0n);
export const strayCards = (strays, treasury, extra, none) => `<section class="cards">${strays.length ? strays.map((i) => stray(i, treasury, extra)).join('\n') : `<p class="muted">${none}</p>`}</section>`;
export function groupDesk(items) {
    const strays = items.filter((i) => i.status === 'stray');
    return {
        paid: items.filter((i) => i.status === 'paid'),
        own: items.filter((i) => i.status === 'own'),
        open: strays.filter((i) => i.state !== 'done'),
        done: strays.filter((i) => i.state === 'done'),
    };
}
function totalsHtml(items, treasury) {
    const { paid, open, done } = groupDesk(items);
    const inState = (state) => open.filter((i) => i.state === state);
    const only = (kind) => inState('suggested').filter((i) => i.choice.kind === kind);
    const total = (cls, name, list) => `<div class="total ${cls}"><span>${name}</span><b>${String(list.length)}</b>` +
        `<span class="muted" title="${formatUsdc(sum(list, treasury))} USDC">` +
        `${formatRounded(sum(list, treasury))} USDC</span></div>`;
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
const aboutHtml = (treasury, intro) => `<p class="muted">Smallest amount attributed: ${formatUsdc(treasury.minAmount)} USDC.</p>
<p class="detail">Asset ids: ${treasury.assets.map(escapeHtml).join(' / ')}</p>
${intro.map((line) => `<p class="note">${escapeHtml(line)}</p>`).join('\n')}`;
export function deskBody(items, treasury, intro, extra = () => '') {
    const { paid, own, open, done } = groupDesk(items);
    return `<p class="muted">${SUGGESTIONS}</p>
${totalsHtml(items, treasury)}
<h2>Unmatched deposits</h2>
${strayCards([...open, ...done], treasury, extra, 'No unmatched deposits.')}
<h2>Paid arrivals</h2>
${paidTable(paid)}
${ownTable(own)}
<h2>About this page</h2>
${aboutHtml(treasury, intro)}`;
}
