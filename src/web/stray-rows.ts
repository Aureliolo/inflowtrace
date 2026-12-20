import { STELLAR_EXPLORER } from '../burn/chains.ts';
import { sameAddress, displayAddress, parseDestination } from '../recovery/address.ts';
import { namedId } from '../recovery/classify.ts';
import { chainLabel, formatRounded, moneyText } from '../recovery/format.ts';
import type { Customer, Deposit, Treasury } from '../recovery/types.ts';
import { escapeHtml, when, type StrayItem } from '../demo/page.ts';
import type { DeskItem } from '../demo/demo.ts';
import { actionsOf, suggestsFirst, type StrayAction } from './actions.ts';
import type { Wallet } from './freighter.ts';
import { amountFacet, applyFacets, chipsHtml, dateFacet, type Facet, type Picks } from './filters.ts';
import { icon } from './icons.ts';
import { shortId } from './shared.ts';
import { refundRefusal } from '../recovery/decide.ts';

export type PaidItem = DeskItem & { status: 'paid' };

export const IRREVERSIBLE = 'Settles on Stellar. Cannot be undone.';

export const keyOf = (action: StrayAction): string => (action.kind === 'refund' ? 'refund' : `credit:${String(action.customerId)}`);

export const decided = (item: StrayItem): StrayItem['choice'] => (item.approval?.signature === 'valid' ? item.approval.choice : item.choice);

export function statusOf(item: StrayItem): { label: string; tone: string; glyph: 'check' | 'return' | 'alert' } {
  if (item.state === 'alert') return { label: 'Refunded, not approved', tone: 'bad', glyph: 'alert' };
  const { kind } = decided(item);
  const approved = item.state === 'approved';
  if (kind === 'credit') return { label: approved ? 'Credit approved' : 'Credit suggested', tone: 'info', glyph: 'check' };
  if (kind === 'refund') return { label: approved ? 'Refund approved' : 'Refund suggested', tone: 'info', glyph: 'return' };
  return { label: 'Needs review', tone: 'warn', glyph: 'alert' };
}

export function reasonOf({ exception, deposit }: StrayItem, { minAmount }: Treasury): string {
  const id = namedId(deposit);
  if (exception.belowMinimum === true) return `Below ${formatRounded(minAmount)} minimum`;
  if (id !== null && (exception.reason === 'UNKNOWN_MEMO' || exception.reason === 'UNKNOWN_MUXED_ID' || exception.reason === 'HOOK_RECIPIENT_INVALID')) return `Unknown customer ID ${String(id)}`;
  const plain: Record<string, string> = {
    NO_MEMO: 'No customer ID',
    PLAIN_TREASURY_ADDRESS: 'No customer ID',
    UNKNOWN_MEMO: 'Unknown memo',
    MEMO_WRONG_TYPE: 'Memo of the wrong type',
    UNKNOWN_MUXED_ID: 'Unknown customer ID',
    HOOK_RECIPIENT_INVALID: 'Unknown customer ID',
    HOOK_MALFORMED: 'Malformed customer ID',
    WRONG_ASSET: 'Not USDC',
    AMOUNT_DUST: 'Below the minimum',
  };
  return plain[exception.reason] ?? exception.explanation;
}

export const customerOf = (deposit: Deposit): string => {
  const id = namedId(deposit);
  if (id === null) return '—';
  const destination = parseDestination(deposit.destination);
  const how = deposit.hookCustomerId !== null ? 'from the payment' : destination !== null && 'id' in destination ? 'address' : 'memo';
  return `Customer ${String(id)} (${how})`;
};

export const PAYOUT_LABEL = 'Unrecorded funds paid out';

export function who(id: bigint | string | null | undefined, customers: readonly Customer[]): { customer: string; customerId?: bigint } {
  if (id === null || id === undefined) return { customer: '—' };
  const known = customers.find((c) => String(c.id) === String(id));
  return known ? { customer: `Customer ${String(id)}`, customerId: known.id } : { customer: `Unknown ID ${String(id)}` };
}

function evidenceOf(item: StrayItem, candidate: StrayItem['candidates'][number], paid: readonly PaidItem[]): string {
  const earlier = paid.filter((p) => p.customerId === candidate.customerId && sameAddress(p.deposit.sender, item.deposit.sender)).length;
  if (earlier > 0) return `${String(earlier)} earlier ${earlier === 1 ? 'payment' : 'payments'} to ${customerName(candidate.customerId)}`;
  return candidate.evidence.join(' ');
}

export interface Panel {
  treasury: Treasury;
  paid: readonly PaidItem[];
  wallet: Wallet | undefined;
  chosen: ReadonlyMap<string, string>;
  refused: ReadonlySet<string>;
  trials: ReadonlyMap<string, string>;
  sandbox?: boolean;
  register: (item: StrayItem) => (action: StrayAction) => string;
}

const refusedKey = (item: StrayItem, key: string): string => `${item.deposit.txHash}:${key}`;

function refundBlock(item: StrayItem): string | undefined {
  if (item.viaDepositAddress) return 'it arrived through a deposit address.';
  const { deposit } = item;
  return refundRefusal(deposit.sourceChain, deposit.sender, deposit.amount) === undefined ? undefined : 'the sender cannot be refunded.';
}

function selectedOf(item: StrayItem, chosen: ReadonlyMap<string, string>, refused: ReadonlySet<string> = new Set()): StrayAction | undefined {
  const all = actionsOf(item);
  const actions = all.filter((a) => !refused.has(refusedKey(item, keyOf(a))));
  const wanted = chosen.get(item.deposit.txHash);
  const picked = actions.find((a) => keyOf(a) === wanted);
  if (picked !== undefined || !suggestsFirst(item)) return picked;
  const top = all[0];
  return top !== undefined && refused.has(refusedKey(item, keyOf(top))) ? actions.find((a) => a.kind === 'refund') : actions[0];
}

export const customerName = (id: bigint): string => `Customer ${String(id)}`;

const optionLabel = (action: StrayAction): string => (action.kind === 'refund' ? 'Refund sender' : `Credit ${customerName(action.customerId)}`);

function decisionGroup(item: StrayItem, chosen: ReadonlyMap<string, string>, refused: ReadonlySet<string> = new Set()): string {
  const actions = actionsOf(item);
  if (actions.length === 0) return '';
  const selected = selectedOf(item, chosen, refused);
  const blocked = refundBlock(item);
  const credits = actions.filter((a) => a.kind === 'credit');
  const hints: string[] = [];
  const options = [...credits, ...(actions.some((a) => a.kind === 'refund') ? [{ kind: 'refund' } as const] : [])].map((a) => {
    const key = keyOf(a);
    const off = refused.has(refusedKey(item, key));
    if (off) hints.push('Not available: the check refused this credit.');
    return `<button type="button" aria-pressed="${String(selected !== undefined && keyOf(selected) === key)}" data-pick="${escapeHtml(item.deposit.txHash)}" data-key="${key}"${off ? ' aria-disabled="true" disabled' : ''}>${off ? icon('lock') : ''}${escapeHtml(optionLabel(a))}</button>`;
  });
  if (blocked !== undefined && !actions.some((a) => a.kind === 'refund')) {
    options.push(`<button type="button" aria-pressed="false" aria-disabled="true" disabled>${icon('lock')}Refund sender</button>`);
    hints.push(`Not available: ${blocked}`);
  }
  return `<div class="sec"><h2>Decision</h2><div class="opt" role="group" aria-label="Decision">${options.join('')}</div>${[...new Set(hints)].map((h) => `<div class="hint">${escapeHtml(h)}</div>`).join('')}</div>`;
}

export function ownersBlock(item: StrayItem, paid: readonly PaidItem[], refused: ReadonlySet<string>): string {
  const rows = item.candidates.map((c) => {
    const strong = item.choice.kind === 'credit' && item.choice.customerId === c.customerId;
    const refusedHere = refused.has(refusedKey(item, `credit:${String(c.customerId)}`));
    const badge = refusedHere ? '<span class="badge bad">Credit refused</span>' : `<span class="badge${strong ? ' ok' : ''}">${strong ? 'Strong' : 'Possible'} match</span>`;
    return `<div class="own"><b>${customerName(c.customerId)}</b>${badge}<span class="muted">${escapeHtml(evidenceOf(item, c, paid))}</span></div>`;
  });
  return `<div class="sec"><h2>Likely owners</h2>${rows.length ? rows.join('') : '<div class="muted">None found</div>'}</div>`;
}

function whyText(wallet: Wallet | undefined): string | undefined {
  if (wallet?.status === 'approver') return undefined;
  if (wallet?.status === 'missing') return 'Install a wallet to approve.';
  if (wallet?.status === 'outsider') return 'This account is not a listed approver.';
  return 'Connect a wallet to approve.';
}

const why = (text: string, extra = ''): string => `<div class="res warn why">${icon('lock')}<span>${escapeHtml(text)}${extra}</span></div>`;

const SANDBOX_LINK = ' <a href="#sandbox" data-go="sandbox">Try it in the Sandbox</a>';

export const reasonSentence = ({ exception }: StrayItem): string => `<p class="sentence">${escapeHtml(exception.explanation)}</p>`;

const kind = (action: StrayAction): string => action.kind;

function actionColumn(item: StrayItem, panel: Panel, selected: StrayAction | undefined): { column: string; reason: string | undefined } {
  const { wallet } = panel;
  const reason = whyText(wallet);
  const noun = selected === undefined ? 'decision' : kind(selected);
  const register = panel.register(item);
  const check = selected === undefined ? '' : ` data-try="${register(selected)}"`;
  const approve = selected === undefined || wallet?.status !== 'approver' ? '' : ` data-action="${register(selected)}"`;
  const column = `<div class="actcol"><div class="acts"><button class="btn chk" type="button"${check}${selected === undefined ? ' disabled' : ''}>Check ${noun}</button><button class="btn primary w pri" type="button"${approve}${approve === '' ? ' disabled' : ''}>Approve ${noun}</button></div><div class="hint">${selected === undefined ? 'Pick a decision to check it.' : IRREVERSIBLE}</div></div>`;
  return { column, reason };
}

export function kvBlock(item: StrayItem): string {
  const { deposit } = item;
  const sender = displayAddress(deposit.sender);
  return `<dl class="kv sec"><dt>Sender</dt><dd><span class="mono" title="${escapeHtml(sender)}">${escapeHtml(shortId(sender))}</span></dd><dt>Network</dt><dd>${escapeHtml(chainLabel(deposit.sourceChain))}</dd><dt>Received</dt><dd>${when(deposit)} UTC</dd></dl>`;
}

const unitOf = ({ deposit }: StrayItem, treasury: Treasury): string => (treasury.assets.includes(deposit.asset) ? 'USDC' : deposit.asset);

export const amountText = (item: StrayItem, treasury: Treasury): string => `${moneyText(item.deposit.amount, treasury.minAmount)} ${unitOf(item, treasury)}`;

export const amountBlock = (item: StrayItem, treasury: Treasury): string =>
  `<div class="amt">${escapeHtml(moneyText(item.deposit.amount, treasury.minAmount))}<small>${escapeHtml(unitOf(item, treasury))}</small></div>`;

function details(item: StrayItem): string {
  const { deposit } = item;
  const rows: [string, string][] = [
    ['Transaction', `<a class="mono" href="${STELLAR_EXPLORER}${escapeHtml(deposit.txHash)}" target="_blank" rel="noreferrer noopener">${escapeHtml(shortId(deposit.txHash))}</a>`],
    ['Treasury', `<span class="mono" title="${escapeHtml(deposit.destination)}">${escapeHtml(shortId(deposit.destination))}</span>`],
    ...(item.deployment === undefined ? [] : [['Deployment', escapeHtml(item.deployment)] as [string, string]]),
    ...(deposit.chain?.cctp?.burnTx === undefined ? [] : [['Sending transaction', `<span class="mono" title="${escapeHtml(deposit.chain.cctp.burnTx)}">${escapeHtml(shortId(deposit.chain.cctp.burnTx))}</span>`] as [string, string]]),
  ];
  return `<details class="dt"><summary>${icon('chev')}Details</summary><dl class="kv">${rows.map(([k, v]) => `<dt>${k}</dt><dd>${v}</dd>`).join('')}</dl></details>`;
}

function strayDetail(item: StrayItem, panel: Panel): string {
  const selected = selectedOf(item, panel.chosen, panel.refused);
  const settleable = actionsOf(item).length > 0;
  const { column, reason } = settleable ? actionColumn(item, panel, selected) : { column: '', reason: undefined };
  const stuck = settleable ? undefined : item.state === 'alert' ? 'Refunded on chain without an approval.' : 'This deposit has no arrival record yet, so it cannot be settled here.';
  const trial = `<div class="trial" data-tx="${escapeHtml(item.deposit.txHash)}" aria-live="polite">${panel.trials.get(item.deposit.txHash) ?? ''}</div>`;
  return `<article class="det" data-tx="${escapeHtml(item.deposit.txHash)}"><button class="btn back" type="button" data-back>${icon('back')}Unmatched</button>
<div class="det-h"><div>${amountBlock(item, panel.treasury)}<div class="muted" style="margin-top:4px">${escapeHtml(reasonOf(item, panel.treasury))}</div></div>${column}</div>
${reasonSentence(item)}${reason === undefined ? '' : why(reason, panel.sandbox === true && whyText(panel.wallet) !== undefined ? SANDBOX_LINK : '')}${stuck === undefined ? '' : why(stuck)}${trial}
${decisionGroup(item, panel.chosen, panel.refused)}
${ownersBlock(item, panel.paid, panel.refused)}
${kvBlock(item)}
${details(item)}</article>`;
}

function strayRow(item: StrayItem, index: number, treasury: Treasury): string {
  const { label, tone, glyph } = statusOf(item);
  return `<button class="row" type="button" data-p="${String(index)}"><span class="amt">${escapeHtml(moneyText(item.deposit.amount, treasury.minAmount))} USDC</span><span class="badge ${tone}">${icon(glyph)}${label}</span><span class="sub"><span>${escapeHtml(reasonOf(item, treasury))}</span><span>${when(item.deposit)}</span></span></button>`;
}

const STATUS_LABELS = ['Needs review', 'Credit suggested', 'Refund suggested', 'Credit approved', 'Refund approved', 'Refunded, not approved'];

const strayFacets: readonly Facet<StrayItem>[] = [
  { id: 'status', label: 'Status', options: STATUS_LABELS.map((label) => [label, label]), matches: (item, value) => statusOf(item).label === value },
  amountFacet((item) => item.deposit.amount),
  dateFacet((item) => item.deposit.ledgerTime),
];

export const visibleOpen = (items: readonly StrayItem[], picks: Picks, now: number): StrayItem[] => applyFacets(items, strayFacets, picks, now);

export function openView(items: readonly StrayItem[], panel: Panel, picks: Picks, now: number): string {
  if (items.length === 0) return openSplit(items, panel);
  const shown = visibleOpen(items, picks, now);
  return `${chipsHtml(strayFacets, picks)}${shown.length === 0 ? `<div class="card"><div class="empty">${icon('check')}<b>No open deposits match</b></div></div>` : openSplit(shown, panel)}`;
}

export function openSplit(items: readonly StrayItem[], panel: Panel): string {
  if (items.length === 0) return `<div class="card"><div class="empty">${icon('check')}<b>No open deposits</b></div></div>`;
  return `<div class="split" data-m="list"><div class="list">${items.map((i, n) => strayRow(i, n, panel.treasury)).join('')}</div><div class="det-wrap">${items.map((i) => strayDetail(i, panel)).join('\n')}</div></div>`;
}

const RESOLUTION = { refund: ['Refunded', 'return'], credit: ['Credited', 'check'], release: ['Credited', 'check'], payout: ['Paid out', 'check'] } as const;

export function resolution(item: StrayItem): string {
  const [label, glyph] = RESOLUTION[item.deposit.chain?.settled?.kind ?? 'refund'];
  return `<span class="badge info">${icon(glyph)}${label}</span>`;
}

export function approvedWhen(at: string): string {
  const date = new Date(at);
  return Number.isNaN(date.getTime()) ? at : date.toLocaleString('en-GB', { timeZone: 'UTC', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
}

export const settledAmount = (deposit: Deposit): bigint => (deposit.chain?.settled?.kind === 'payout' ? (deposit.chain.settled.amount ?? deposit.amount) : deposit.amount);

const EMPTY = '—';

function settledCustomer(item: StrayItem, customers: readonly Customer[]): string {
  const settled = item.deposit.chain?.settled;
  if (settled?.kind === 'payout') return PAYOUT_LABEL;
  if (settled?.kind === 'credit' || settled?.kind === 'release') return who(settled.customerId, customers).customer;
  return 'Sender';
}

function approvalOf(item: StrayItem): { by: string; short: string; at: string } | undefined {
  const settled = item.deposit.chain?.settled;
  if (settled?.approver !== undefined) return { by: settled.approver, short: shortId(settled.approver), at: settled.at === undefined ? EMPTY : approvedWhen(new Date(settled.at * 1000).toISOString()) };
  return item.approval?.signature === 'valid' ? { by: item.approval.by, short: shortId(item.approval.decision.decidedBy), at: approvedWhen(item.approval.at) } : undefined;
}

export function resolvedTable(items: readonly StrayItem[], treasury: Treasury, customers: readonly Customer[]): string {
  if (items.length === 0) return `<div class="card"><div class="empty">${icon('check')}<b>Nothing resolved yet</b></div></div>`;
  const rows = items.map((item) => {
    const approval = approvalOf(item);
    const tx = item.deposit.chain?.settled?.txHash;
    const who = settledCustomer(item, customers);
    const link = tx === undefined ? EMPTY : `<a class="mono" href="${STELLAR_EXPLORER}${escapeHtml(tx)}" target="_blank" rel="noreferrer noopener">${escapeHtml(shortId(tx))}</a>`;
    const summary = `${escapeHtml(who)}${approval ? `, approved ${escapeHtml(approval.at)} by ${escapeHtml(approval.short)}` : ''}`;
    return `<tr><td data-label="Amount"><b>${escapeHtml(moneyText(settledAmount(item.deposit), item.deposit.chain?.settled?.kind === 'payout' ? 0n : treasury.minAmount))} USDC</b><span class="show-sm muted">${summary}</span></td><td data-label="Resolution">${resolution(item)}</td><td class="hide-sm" data-label="Customer">${escapeHtml(who)}</td><td class="hide-sm" data-label="Approved by">${approval ? `<span class="mono" title="${escapeHtml(approval.by)}">${escapeHtml(approval.short)}</span>` : item.deposit.chain?.settled?.kind === 'release' ? 'Not recorded on chain' : EMPTY}</td><td class="hide-sm" data-label="Approved at (UTC)">${approval ? escapeHtml(approval.at) : EMPTY}</td><td data-label="Payout tx">${link}</td></tr>`;
  });
  return `<div class="tbl"><div class="table-wrap"><table class="resolved"><thead><tr><th>Amount</th><th>Resolution</th><th class="hide-sm">Customer</th><th class="hide-sm">Approved by</th><th class="hide-sm">Approved at (UTC)</th><th>Payout tx</th></tr></thead><tbody>${rows.join('')}</tbody></table></div><div class="pg">Showing 1-${String(items.length)} of ${String(items.length)}</div></div>`;
}
