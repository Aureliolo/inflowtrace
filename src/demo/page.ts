import { formatUsdc } from '../recovery/format.ts';
import type { Treasury } from '../recovery/types.ts';
import type { DeskItem } from './demo.ts';

const ESCAPES: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
/** Deposit data is untrusted, so every value goes through this. */
export const escapeHtml = (value: string): string => value.replace(/[&<>"']/g, (c) => ESCAPES[c] ?? c);

const STYLE = `
:root{color-scheme:light;--ink:#1b2430;--muted:#5b6674;--line:#d6dce4;--bg:#f4f6f9;--card:#fff;--review:#b42318;--hold:#9a6700;--credit:#067647;--refund:#175cd3}
*{box-sizing:border-box}
body{margin:0;background:var(--bg);color:var(--ink);font:16px/1.5 system-ui,-apple-system,"Segoe UI",sans-serif}
main{max-width:1100px;margin:0 auto;padding:24px 16px 48px;overflow-wrap:anywhere}
h1{margin:0 0 4px;font-size:1.6rem}
h2{margin:32px 0 12px;font-size:1.15rem}
p{margin:4px 0}
.muted{color:var(--muted)}
.note{color:var(--muted);font-size:.9rem}
.totals{display:grid;grid-template-columns:repeat(auto-fit,minmax(150px,1fr));gap:12px;margin:20px 0}
.total{background:var(--card);border:1px solid var(--line);border-radius:8px;padding:12px 14px}
.total b{display:block;font-size:1.6rem}
.total.credit b{color:var(--credit)}
.total.refund b{color:var(--refund)}
.total.review b{color:var(--review)}
.total.hold b{color:var(--hold)}
.cards{display:grid;grid-template-columns:repeat(auto-fill,minmax(min(100%,480px),1fr));gap:16px}
.card{background:var(--card);border:1px solid var(--line);border-left:6px solid var(--line);border-radius:8px;padding:14px 16px;break-inside:avoid;overflow-wrap:anywhere}
.card.review{border-color:var(--review);border-left-color:var(--review);background:#fff6f5}
.card.credit{border-left-color:var(--credit)}
.card.refund{border-color:var(--refund);border-left-color:var(--refund);background:#f3f7ff}
.card.hold{border-color:var(--hold);border-left-color:var(--hold);background:#fffaf0}
.card h3{margin:0 0 6px;font-size:1.1rem}
.tag{display:inline-block;margin-left:6px;padding:1px 8px;border-radius:999px;font-size:.75rem;font-weight:600;color:#fff;background:var(--muted);vertical-align:middle}
.credit .tag{background:var(--credit)}
.refund .tag{background:var(--refund)}
.review .tag{background:var(--review)}
.hold .tag{background:var(--hold)}
.card ol,.card ul{margin:4px 0;padding-left:22px}
.hash{font-family:ui-monospace,Consolas,monospace;font-size:.85rem}
.decision{margin-top:10px;padding-top:8px;border-top:1px solid var(--line)}
.detail{color:var(--muted);font-size:.8rem}
.bad{color:var(--review);font-weight:600}
.table-wrap{overflow-x:auto}
table{width:100%;min-width:560px;border-collapse:collapse;background:var(--card);border:1px solid var(--line)}
th,td{padding:6px 10px;border-bottom:1px solid var(--line);text-align:left;vertical-align:top;overflow-wrap:anywhere}
th{background:#eaeef3;font-size:.85rem}
@media print{body{background:#fff}.card,.total{border-color:#999}a{color:inherit}}
`;

const link = (l: { label: string; hash: string; url: string }): string =>
  `<li>${escapeHtml(l.label)}: <a class="hash" href="${escapeHtml(l.url)}">${escapeHtml(l.hash)}</a></li>`;

function links(item: DeskItem, noRecord: string): string {
  return item.links.length
    ? `<ul>${item.links.map(link).join('')}</ul>`
    : `<p class="muted">${escapeHtml(noRecord)} Hash <span class="hash">${escapeHtml(item.deposit.txHash)}</span></p>`;
}

function memo(item: DeskItem): string {
  const { memo: m } = item.deposit;
  return m ? `<p>Memo (${escapeHtml(m.type)}): ${escapeHtml(m.value)}</p>` : '';
}

const TAGS = { credit: 'Suggested credit', refund: 'Suggested refund', hold: 'Held', review: 'Needs review' };
const USDC_LABEL = 'USDC (Stellar testnet)';

const assetLabel = (asset: string, treasury: Treasury): string => (treasury.assets.includes(asset) ? USDC_LABEL : escapeHtml(asset));

function stray(item: DeskItem & { status: 'stray' }, treasury: Treasury, noRecord: string): string {
  const { deposit: d, exception: e, approval } = item;
  const owners = item.candidates.length
    ? `<ol>${item.candidates.map((c) => `<li>${escapeHtml(c.label)} (id ${String(c.customerId)}), score ${String(c.score)}: ${escapeHtml(c.evidence.join(' '))}</li>`).join('')}</ol>`
    : '<p>No likely owner.</p>';
  const approved = approval
    ? approval.signature === 'valid'
      ? `<p>Approved by ${escapeHtml(approval.by)} at ${escapeHtml(approval.at)}. Signature valid.</p>`
      : `<p><span class="bad">Signature INVALID.</span> Not approved. Signed by ${escapeHtml(approval.by)}.</p>`
    : '<p class="muted">Not approved yet.</p>';
  return `<article class="card ${item.choice.kind}">
<h3>${escapeHtml(formatUsdc(d.amount))} ${assetLabel(d.asset, treasury)}<span class="tag">${TAGS[item.choice.kind]}</span></h3>
<p>From ${escapeHtml(item.sender)}</p>
${memo(item)}${links(item, noRecord)}
<p><b>${escapeHtml(e.reason)}</b>: ${escapeHtml(e.explanation)}</p>
<p>Likely owners</p>
${owners}
<p class="decision">Suggested decision: ${escapeHtml(item.verdict)}.</p>
${approved}
</article>`;
}

function paidTable(items: readonly (DeskItem & { status: 'paid' })[]): string {
  if (!items.length) return '<p class="muted">No paid arrivals.</p>';
  const rows = items.map((i) => `<tr><td>${escapeHtml(i.sender)}</td><td>${escapeHtml(formatUsdc(i.deposit.amount))}</td><td>${escapeHtml(i.customer)} (${String(i.customerId)})</td><td>${escapeHtml(i.via)}</td><td>${i.links.length ? i.links.map((l) => `<a href="${escapeHtml(l.url)}">${escapeHtml(l.label)}</a>`).join('<br>') : 'hand-written'}</td></tr>`);
  return `<div class="table-wrap"><table><thead><tr><th>From</th><th>USDC</th><th>Customer</th><th>Attributed by</th><th>Chain record</th></tr></thead><tbody>${rows.join('')}</tbody></table></div>`;
}

/** Only deposits in a treasury asset add up, since a stray token's amount says nothing about USDC. */
const sum = (items: readonly DeskItem[], treasury: Treasury): string =>
  formatUsdc(items.reduce((total, i) => (treasury.assets.includes(i.deposit.asset) ? total + i.deposit.amount : total), 0n));

/** One self-contained page: inline CSS, no scripts, nothing fetched. */
export function renderPage(items: readonly DeskItem[], treasury: Treasury, intro: readonly string[], noRecord: string): string {
  const paid = items.filter((i) => i.status === 'paid');
  const strays = items.filter((i) => i.status === 'stray');
  const only = (kind: string): DeskItem[] => strays.filter((i) => i.choice.kind === kind);
  const total = (cls: string, name: string, list: readonly DeskItem[]): string =>
    `<div class="total ${cls}"><span>${name}</span><b>${String(list.length)}</b><span class="muted">${sum(list, treasury)} USDC</span></div>`;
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
<h1>Inflowtrace stray desk</h1>
<p class="muted">Treasury asset: ${USDC_LABEL}. Smallest amount attributed: ${formatUsdc(treasury.minAmount)} USDC.</p>
<p class="detail">Asset ids: ${treasury.assets.map(escapeHtml).join(' / ')}</p>
${intro.map((line) => `<p class="note">${escapeHtml(line)}</p>`).join('\n')}
<section class="totals">${total('paid', 'Paid', paid)}${total('credit', 'To credit', only('credit'))}${total('refund', 'To refund', only('refund'))}${total('hold', 'Held', only('hold'))}${total('review', 'Needs review', only('review'))}</section>
<h2>Strays and suggested decisions</h2>
<section class="cards">${strays.length ? strays.map((i) => stray(i, treasury, noRecord)).join('\n') : '<p class="muted">No strays.</p>'}</section>
<h2>Paid arrivals</h2>
${paidTable(paid)}
</main>
</body>
</html>
`;
}
