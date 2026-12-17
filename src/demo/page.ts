import { compactId, formatUsdc, short } from '../recovery/format.ts';
import type { Settled, Treasury } from '../recovery/types.ts';
import { HAND_WRITTEN, type ChainLink, type DeskItem, type DeskState } from './demo.ts';

const ESCAPES: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
/** Deposit data is untrusted, so every value goes through this. */
export const escapeHtml = (value: string): string => value.replace(/[&<>"']/g, (c) => ESCAPES[c] ?? c);

export const STYLE = `
:root{color-scheme:light;--ink:#1b2430;--muted:#5b6674;--line:#d6dce4;--bg:#f4f6f9;--card:#fff;--review:#b42318;--hold:#9a6700;--credit:#067647;--refund:#175cd3}
*{box-sizing:border-box}
body{margin:0;background:var(--bg);color:var(--ink);font:16px/1.5 system-ui,-apple-system,"Segoe UI",sans-serif}
main{max-width:1100px;margin:0 auto;padding:24px 16px 48px;overflow-wrap:anywhere}
h1{margin:0 0 4px;font-size:1.6rem}
h2{margin:32px 0 12px;font-size:1.15rem}
p{margin:4px 0}
.muted{color:var(--muted)}
.note{color:var(--muted);font-size:.9rem}
.totals{display:grid;grid-template-columns:repeat(var(--half),1fr);gap:12px;margin:20px 0}
@media(min-width:1000px){.totals{grid-template-columns:repeat(var(--n),1fr)}}
@media(max-width:560px){.totals{grid-template-columns:repeat(2,1fr)}}
.total{background:var(--card);border:1px solid var(--line);border-radius:8px;padding:12px 14px}
.total b{display:block;font-size:1.6rem}
.total.credit b{color:var(--credit)}
.total.approved b{color:var(--ink)}
.total.done b{color:var(--muted)}
.total.refund b{color:var(--refund)}
.total.review b{color:var(--review)}
.total.hold b{color:var(--hold)}
.cards{display:grid;grid-template-columns:repeat(auto-fill,minmax(min(100%,480px),1fr));gap:16px}
.card{--c:var(--muted);background:var(--card);border:1px dashed var(--c);border-left:6px dashed var(--c);border-radius:8px;padding:14px 16px;break-inside:avoid;overflow-wrap:anywhere;display:flex;flex-direction:column}
.card.review{--c:var(--review)}
.card.credit{--c:var(--credit)}
.card.refund{--c:var(--refund)}
.card.hold{--c:var(--hold)}
.card.approved{border-style:solid;box-shadow:inset 0 0 0 1px var(--c)}
.card.alert{border:2px solid var(--review);border-left-width:6px;background:#fef3f2}
.alert .tag{color:#fff;background:var(--review);border-color:var(--review)}
.card.done{border:1px solid var(--line);border-left:6px solid var(--c);background:#e9edf1;color:var(--muted)}
.card h3{margin:0 0 6px;font-size:1.1rem}
.tag{display:inline-block;margin-left:6px;padding:1px 8px;border:1px solid var(--c);border-radius:999px;font-size:.75rem;font-weight:600;color:var(--c);background:transparent;vertical-align:middle}
.approved .tag{color:#fff;background:var(--c)}
.done .tag{color:#fff;background:var(--muted);border-color:var(--muted)}
.card ol,.card ul{margin:4px 0;padding-left:22px}
.hash{font-family:ui-monospace,Consolas,monospace;font-size:.85rem;white-space:nowrap}
.full{margin-top:6px;font-size:.8rem;color:var(--muted)}
.full code{display:block;white-space:normal;overflow-wrap:anywhere;word-break:break-all}
.decision{margin-top:auto;padding-top:8px;border-top:1px solid var(--line)}
.detail{color:var(--muted);font-size:.8rem}
.bad{color:var(--review);font-weight:600}
.table-wrap{overflow-x:auto}
table{width:100%;border-collapse:collapse;background:var(--card);border:1px solid var(--line)}
th,td{padding:6px 10px;border-bottom:1px solid var(--line);text-align:left;vertical-align:top;overflow-wrap:break-word}
th{background:#eaeef3;font-size:.85rem;white-space:nowrap}
@media(max-width:600px){thead{position:absolute;left:-9999px}tr,td{display:block}tr{border-bottom:2px solid var(--line)}td::before{content:attr(data-label) ": ";font-weight:600}}
@media print{body{background:#fff}.card,.total{border-color:#999}a{color:inherit}}
`;

const shown = (value: string): string => {
  const id = compactId(value);
  return id.length > 20 ? short(id) : id;
};

const link = (l: ChainLink): string => {
  const text = `<span class="hash" title="${escapeHtml(l.value)}">${escapeHtml(shown(l.value))}</span>`;
  return `<li>${escapeHtml(l.label)}: ${l.url === undefined ? text : `<a href="${escapeHtml(l.url)}">${text}</a>`}</li>`;
};

/** The values are shortened, so the whole of each is one click to select and copy. */
function links(item: DeskItem): string {
  const full = item.links.length ? item.links.map((l) => [l.label, l.value] as const) : [['Deposit hash', item.deposit.txHash] as const];
  return `${item.links.length ? `<ul>${item.links.map(link).join('')}</ul>` : `<p class="muted">${escapeHtml(HAND_WRITTEN)}</p>`}
<details class="full"><summary>Full values</summary>${full.map(([label, value]) => `<code class="hash">${escapeHtml(label)}: ${escapeHtml(value)}</code>`).join('')}</details>`;
}

const deployment = (item: DeskItem): string => (item.deployment === undefined ? '' : `<p class="muted">${escapeHtml(item.deployment)}</p>`);

function memo(item: DeskItem): string {
  const { memo: m } = item.deposit;
  return m ? `<p>Memo (${escapeHtml(m.type)}): ${escapeHtml(m.value)}</p>` : '';
}

const TAGS = { credit: 'Suggested credit', refund: 'Suggested refund', hold: 'Held', review: 'Needs review' };
const APPROVED_TAGS = { credit: 'Approved credit', refund: 'Approved refund', hold: 'Approved hold', review: 'Approved' };
const DONE_TAGS = { credit: 'Done: credited', refund: 'Done: refunded', hold: 'Done: held', review: 'Done', release: 'Done: credited and released', payout: 'Done: paid out' };

/** What the card shows: the signed decision once there is one, else the suggestion. */
const shownKind = (item: StrayItem): keyof typeof DONE_TAGS => (item.state === 'done' ? (item.deposit.chain?.settled?.kind ?? 'refund') : item.state === 'alert' ? 'refund' : item.approval?.signature === 'valid' ? item.approval.choice.kind : item.choice.kind);

const ALERT_TAGS = { credit: 'Refunded, not approved', refund: 'Refunded, not approved', hold: 'Refunded, not approved', review: 'Refunded, not approved' };

const TAG_OF = { suggested: TAGS, approved: APPROVED_TAGS, done: DONE_TAGS, alert: ALERT_TAGS };
const tagOf = (state: keyof typeof TAG_OF, kind: keyof typeof DONE_TAGS): string => (kind === 'release' || kind === 'payout' ? DONE_TAGS[kind] : TAG_OF[state][kind]);
const USDC_LABEL = 'USDC (Stellar testnet)';
export const DESK_TITLE = '<h1>Inflowtrace stray desk</h1>';

/** A deposit with no chain record is a made-up example, so it never claims to be on testnet. */
const assetLabel = (asset: string, treasury: Treasury, handWritten: boolean): string =>
  treasury.assets.includes(asset) ? (handWritten ? 'USDC (Hand-written example)' : 'USDC') : escapeHtml(asset);

function settledText({ kind, customerId }: Settled): string {
  const customer = escapeHtml(customerId ?? '');
  const text = {
    refund: 'Refunded on chain by the treasury.',
    credit: `Credited on chain by the treasury to customer ${customer}.`,
    release: `Credited to customer ${customer} and released on chain by the treasury.`,
    payout: 'Paid out on chain by an approver, since no arrival record held it.',
  };
  return text[kind];
}

export type StrayItem = DeskItem & { status: 'stray' };

function stray(item: StrayItem, treasury: Treasury, extra: (item: StrayItem) => string): string {
  const { deposit: d, exception: e, approval, state } = item;
  const owners = item.candidates.length
    ? `<ol>${item.candidates.map((c) => `<li>${escapeHtml(c.label)} (id ${String(c.customerId)}), score ${String(c.score)}: ${escapeHtml(c.evidence.join(' '))}</li>`).join('')}</ol>`
    : '<p>No likely owner.</p>';
  const settled = d.chain?.settled;
  const approved = settled
    ? `<p>${settledText(settled)}</p>`
    : approval
    ? approval.signature === 'valid'
      ? `<p>Approved by ${escapeHtml(approval.by)} at ${escapeHtml(approval.at)}. Signature valid.</p>\n<p>Approved decision: ${escapeHtml(approval.verdict)}.</p>`
      : `<p><span class="bad">${approval.signature === 'unlisted' ? 'Signed by a key not on the approvers list.' : 'Signature does not match.'}</span> Not approved. Signed by ${escapeHtml(approval.by)}.</p>`
    : '<p class="muted">Not approved yet.</p>';
  const kind = shownKind(item);
  return `<article class="card ${kind} ${state}">
<h3>${escapeHtml(formatUsdc(d.amount))} ${assetLabel(d.asset, treasury, item.links.length === 0)}<span class="tag">${tagOf(state, kind)}</span></h3>
<p>From ${escapeHtml(item.sender)}</p>
${deployment(item)}${memo(item)}${links(item)}
<p><b>${escapeHtml(e.reason)}</b>: ${escapeHtml(e.explanation)}</p>
<p>Likely owners</p>
${owners}
<p class="decision">Suggested decision: ${escapeHtml(item.verdict)}.</p>
${approved}
${extra(item)}</article>`;
}

function chainCell(item: DeskItem): string {
  const linked = item.links.flatMap((l) => (l.url === undefined ? [] : [`<a href="${escapeHtml(l.url)}">${escapeHtml(l.label)}</a>`]));
  return linked.length ? linked.join('<br>') : escapeHtml(HAND_WRITTEN);
}

function paidTable(items: readonly (DeskItem & { status: 'paid' })[]): string {
  if (!items.length) return '<p class="muted">No paid arrivals.</p>';
  const named = items.some((i) => i.deployment !== undefined);
  const rows = items.map((i) => `<tr><td data-label="From">${escapeHtml(i.sender)}</td><td data-label="USDC">${escapeHtml(formatUsdc(i.deposit.amount))}</td><td data-label="Customer">${escapeHtml(i.customer)} (${String(i.customerId)})</td><td data-label="Attributed by">${escapeHtml(i.via)}</td><td data-label="Chain record">${chainCell(i)}</td>${named ? `<td data-label="Deployment">${escapeHtml(i.deployment ?? '')}</td>` : ''}</tr>`);
  return `<div class="table-wrap"><table><thead><tr><th>From</th><th>USDC</th><th>Customer</th><th>Attributed by</th><th>Chain record</th>${named ? '<th>Deployment</th>' : ''}</tr></thead><tbody>${rows.join('')}</tbody></table></div>`;
}

function ownTable(items: readonly (DeskItem & { status: 'own' })[]): string {
  if (!items.length) return '';
  const rows = items.map((i) => `<tr><td data-label="From">${escapeHtml(i.sender)}</td><td data-label="USDC">${escapeHtml(formatUsdc(i.deposit.amount))}</td><td data-label="Chain record">${chainCell(i)}</td></tr>`);
  return `<h2>Treasury's own transfers</h2>
<p class="muted">Moves between the treasury's own accounts. They are not deposits and need no decision.</p>
<div class="table-wrap"><table><thead><tr><th>From</th><th>USDC</th><th>Chain record</th></tr></thead><tbody>${rows.join('')}</tbody></table></div>`;
}

/** Only deposits in a treasury asset add up, since a stray token's amount says nothing about USDC. */
const sum = (items: readonly DeskItem[], treasury: Treasury): string =>
  formatUsdc(items.reduce((total, i) => (treasury.assets.includes(i.deposit.asset) ? total + i.deposit.amount : total), 0n));

/** The desk itself, from its first note to its last, without the title, for a page that is not the whole document. */
export function deskBody(items: readonly DeskItem[], treasury: Treasury, intro: readonly string[], extra: (item: StrayItem) => string = () => ''): string {
  const paid = items.filter((i) => i.status === 'paid');
  // Open strays come first, then the finished ones, and the paid arrivals follow below.
  const strays = items.filter((i) => i.status === 'stray').sort((a, b) => Number(a.state === 'done') - Number(b.state === 'done'));
  const own = items.filter((i) => i.status === 'own');
  const inState = (state: DeskState): DeskItem[] => strays.filter((i) => i.state === state);
  const only = (kind: string): DeskItem[] => inState('suggested').filter((i) => i.status === 'stray' && i.choice.kind === kind);
  const total = (cls: string, name: string, list: readonly DeskItem[]): string =>
    `<div class="total ${cls}"><span>${name}</span><b>${String(list.length)}</b><span class="muted">${sum(list, treasury)} USDC</span></div>`;
  const tiles = [
    total('paid', 'Paid', paid),
    total('credit', 'To credit', only('credit')),
    total('refund', 'To refund', only('refund')),
    total('hold', 'Held', only('hold')),
    total('review', 'Needs review', only('review')),
    total('approved', 'Approved', inState('approved')),
    total('done', 'Done', inState('done')),
    ...(inState('alert').length ? [total('review', 'Refunded, not approved', inState('alert'))] : []),
  ].filter((tile) => !tile.includes('<b>0</b>'));
  return `<p class="muted">Suggestions only until a listed approver signs. Treasury asset: ${USDC_LABEL}.</p>
<section class="totals" style="--n:${String(tiles.length)};--half:${String(Math.ceil(tiles.length / 2))}">${tiles.join('')}</section>
<h2>Strays</h2>
<section class="cards">${strays.length ? strays.map((i) => stray(i, treasury, extra)).join('\n') : '<p class="muted">No strays.</p>'}</section>
<h2>Paid arrivals</h2>
${paidTable(paid)}
${ownTable(own)}
<h2>About this page</h2>
<p class="muted">Smallest amount attributed: ${formatUsdc(treasury.minAmount)} USDC.</p>
<p class="detail">Asset ids: ${treasury.assets.map(escapeHtml).join(' / ')}</p>
${intro.map((line) => `<p class="note">${escapeHtml(line)}</p>`).join('\n')}`;
}

/** One self-contained page: inline CSS, no scripts, nothing fetched. */
export function renderPage(items: readonly DeskItem[], treasury: Treasury, intro: readonly string[]): string {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Inflowtrace stray desk</title>
<style>${STYLE}</style>
</head>
<body>
<main>
${DESK_TITLE}
${deskBody(items, treasury, intro)}
</main>
</body>
</html>
`;
}
