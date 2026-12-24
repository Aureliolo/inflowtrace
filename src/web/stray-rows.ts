import { STELLAR_EXPLORER } from '../burn/chains.ts';
import { sameAddress, displayAddress } from '../recovery/address.ts';
import { namedId } from '../recovery/classify.ts';
import { chainLabel, exactIfRounded, formatExact, formatRounded, moneyText } from '../recovery/format.ts';
import type { Customer, Deposit, Treasury } from '../recovery/types.ts';
import { escapeHtml, when, type StrayItem } from '../demo/page.ts';
import type { Approver, DeskItem } from '../demo/demo.ts';
import { SETTLED_BADGES } from './badges.ts';
import { actionsOf, suggestsFirst, type StrayAction } from './actions.ts';
import type { Wallet } from './freighter.ts';
import { amountFacet, applyFacets, chipsHtml, dateFacet, type Facet, type Picks } from './filters.ts';
import { icon } from './icons.ts';
import { csvText, shortId } from './shared.ts';
import { refundRefusal } from '../recovery/decide.ts';
import { OWN_KEY_NOTE, isOwnAccount, isOwnKey } from '../recovery/own-keys.ts';

export const IRREVERSIBLE = 'Settles on Stellar. Cannot be undone.';
export const PICK_HINT = 'Pick a decision to check it.';
export const SAVED_HINT = 'Needs a live read from the testnet.';

export const keyOf = (action: StrayAction): string =>
  action.kind === 'refund' ? 'refund' : `credit:${String(action.customerId)}`;

export const decided = (item: StrayItem): StrayItem['choice'] =>
  item.approval?.signature === 'valid' ? item.approval.choice : item.choice;

export function statusOf(item: StrayItem): { label: string; tone: string; glyph: 'check' | 'return' | 'alert' } {
  if (item.state === 'alert') return { label: 'Refunded, not approved', tone: 'bad', glyph: 'alert' };
  const { kind } = decided(item);
  const approved = item.state === 'approved';
  if (kind === 'credit')
    return { label: approved ? 'Credit approved' : 'Credit suggested', tone: 'info', glyph: 'check' };
  if (kind === 'refund')
    return { label: approved ? 'Refund approved' : 'Refund suggested', tone: 'info', glyph: 'return' };
  return { label: 'Needs review', tone: 'warn', glyph: 'alert' };
}

export function reasonOf({ exception, deposit }: StrayItem, { minAmount }: Treasury): string {
  const id = namedId(deposit);
  if (exception.belowMinimum === true) return `Below ${formatRounded(minAmount)} minimum`;
  if (
    id !== null &&
    (exception.reason === 'UNKNOWN_MEMO' ||
      exception.reason === 'UNKNOWN_MUXED_ID' ||
      exception.reason === 'HOOK_RECIPIENT_INVALID')
  )
    return `Unknown customer ID ${String(id)}`;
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

export const customerOf = (deposit: Deposit, customers: readonly Customer[]): string =>
  customerLabel(namedId(deposit), customers);

export const PAYOUT_LABEL = 'Unrecorded funds paid out';

export function who(
  id: bigint | string | null | undefined,
  customers: readonly Customer[],
): { customer: string; customerId?: bigint; name?: string } {
  if (id === null || id === undefined) return { customer: '—' };
  const known = customers.find((c) => String(c.id) === String(id));
  return known
    ? {
        customer: `Customer ${String(id)}`,
        customerId: known.id,
        ...(known.label !== '' && known.label !== `Customer ${String(id)}` && { name: known.label }),
      }
    : { customer: `Unknown customer ID ${String(id)}` };
}

export const customerCell = (row: { customer: string; name?: string }): string =>
  row.name === undefined
    ? escapeHtml(row.customer)
    : `${escapeHtml(row.name)} <span class="muted">${escapeHtml(row.customer)}</span>`;

export function customerLabel(id: bigint | string | null | undefined, customers: readonly Customer[]): string {
  const { customer, name } = who(id, customers);
  return name === undefined ? customer : `${name} ${customer}`;
}

const customerRef = (id: bigint, customers: readonly Customer[]): { customer: string; name?: string } => {
  const { name } = who(id, customers);
  return { customer: `Customer ${String(id)}`, ...(name !== undefined && { name }) };
};

export const customerName = (id: bigint, customers: readonly Customer[]): string => {
  const { customer, name } = customerRef(id, customers);
  return name === undefined ? customer : `${name} ${customer}`;
};

function earlierKind(item: DeskItem, customerId: bigint): 'credited' | 'released' | undefined {
  const settled = item.deposit.chain?.settled;
  if (item.status === 'paid' && settled?.kind !== 'release')
    return item.customerId === customerId ? 'credited' : undefined;
  if (settled?.customerId !== String(customerId)) return undefined;
  if (settled.kind === 'release' && settled.to !== undefined && isOwnAccount(settled.to)) return undefined;
  return settled.kind === 'credit' ? 'credited' : settled.kind === 'release' ? 'released' : undefined;
}

function evidenceOf(
  item: StrayItem,
  candidate: StrayItem['candidates'][number],
  items: readonly DeskItem[],
  customers: readonly Customer[],
): string {
  const kinds = items
    .filter(
      (other) => other.deposit.txHash !== item.deposit.txHash && sameAddress(other.deposit.sender, item.deposit.sender),
    )
    .map((other) => earlierKind(other, candidate.customerId));
  const earlier = kinds.filter((kind) => kind !== undefined);
  if (earlier.length > 0) {
    const split = (['credited', 'released'] as const).flatMap((kind) => {
      const n = earlier.filter((k) => k === kind).length;
      return n > 0 ? [`${String(n)} ${kind}`] : [];
    });
    return (
      `${String(earlier.length)} earlier ${earlier.length === 1 ? 'payment' : 'payments'} to ` +
      `${customerName(candidate.customerId, customers)} (${split.join(', ')})`
    );
  }
  return candidate.evidence.join(' ');
}

export interface Panel {
  treasury: Treasury;
  earlier: readonly DeskItem[];
  customers: readonly Customer[];
  wallet: Wallet | undefined;
  chosen: ReadonlyMap<string, string>;
  refused: ReadonlySet<string>;
  trials: ReadonlyMap<string, string>;
  sandbox?: boolean;
  saved?: true;
  sent?: Pick<ReadonlySet<string>, 'has'>;
  register: (item: StrayItem) => (action: StrayAction) => string;
  approverFor: (item: StrayItem) => string;
}

const refusedKey = (item: StrayItem, key: string): string => `${item.deposit.txHash}:${key}`;

function refundBlock(item: StrayItem): string | undefined {
  if (item.viaDepositAddress) return 'it arrived through a deposit address.';
  const { deposit } = item;
  return refundRefusal(deposit.sourceChain, deposit.sender, deposit.amount) === undefined
    ? undefined
    : 'the sender cannot be refunded.';
}

function selectedOf(
  item: StrayItem,
  chosen: ReadonlyMap<string, string>,
  refused: ReadonlySet<string> = new Set(),
): StrayAction | undefined {
  const all = actionsOf(item);
  const actions = all.filter((a) => !refused.has(refusedKey(item, keyOf(a))));
  const wanted = chosen.get(item.deposit.txHash);
  const picked = actions.find((a) => keyOf(a) === wanted);
  if (picked !== undefined || !suggestsFirst(item)) return picked;
  const top = all[0];
  return top !== undefined && refused.has(refusedKey(item, keyOf(top)))
    ? actions.find((a) => a.kind === 'refund')
    : actions[0];
}

const optionLabel = (action: StrayAction, customers: readonly Customer[]): string =>
  action.kind === 'refund' ? 'Refund sender' : `Credit ${customerName(action.customerId, customers)}`;

function decisionGroup(
  item: StrayItem,
  chosen: ReadonlyMap<string, string>,
  refused: ReadonlySet<string>,
  customers: readonly Customer[],
): string {
  const actions = actionsOf(item);
  if (actions.length === 0) return '';
  const selected = selectedOf(item, chosen, refused);
  const blocked = refundBlock(item);
  const credits = actions.filter((a) => a.kind === 'credit');
  const hints: string[] = [];
  const options = [...credits, ...(actions.some((a) => a.kind === 'refund') ? [{ kind: 'refund' } as const] : [])].map(
    (a) => {
      const key = keyOf(a);
      const off = refused.has(refusedKey(item, key));
      if (off) hints.push('Not available: the check refused this credit.');
      return (
        `<button type="button" aria-pressed="${String(selected !== undefined && keyOf(selected) === key)}" ` +
        `data-pick="${escapeHtml(item.deposit.txHash)}" data-key="${key}"${off ? ' aria-disabled="true" disabled' : ''}>` +
        `${off ? icon('lock') : ''}${escapeHtml(optionLabel(a, customers))}</button>`
      );
    },
  );
  if (blocked !== undefined && !actions.some((a) => a.kind === 'refund')) {
    options.push(
      `<button type="button" aria-pressed="false" aria-disabled="true" disabled>${icon('lock')}Refund sender</button>`,
    );
    hints.push(`Not available: ${blocked}`);
  }
  return (
    `<div class="sec"><h2>Decision</h2><div class="opt" role="group" aria-label="Decision">${options.join('')}</div>` +
    [...new Set(hints)].map((h) => `<div class="hint">${escapeHtml(h)}</div>`).join('') +
    `</div>`
  );
}

export function ownersBlock(
  item: StrayItem,
  earlier: readonly DeskItem[],
  refused: ReadonlySet<string>,
  customers: readonly Customer[],
): string {
  const rows = item.candidates.map((c) => {
    const strong = item.choice.kind === 'credit' && item.choice.customerId === c.customerId;
    const refusedHere = refused.has(refusedKey(item, `credit:${String(c.customerId)}`));
    const badge = refusedHere
      ? '<span class="badge bad">Credit refused</span>'
      : `<span class="badge${strong ? ' ok' : ''}">${strong ? 'Strong' : 'Possible'} match</span>`;
    return (
      `<div class="own"><b>${customerCell(customerRef(c.customerId, customers))}</b>${badge}<span class="muted">` +
      `${escapeHtml(evidenceOf(item, c, earlier, customers))}</span></div>`
    );
  });
  const own = isOwnKey(item.deposit.sender) ? `<div class="muted">${escapeHtml(OWN_KEY_NOTE)}</div>` : '';
  return `<div class="sec"><h2>Likely owners</h2>${rows.length ? rows.join('') : '<div class="muted">None found</div>'}${own}</div>`;
}

function whyText(wallet: Wallet | undefined): string | undefined {
  if (wallet?.status === 'approver') return undefined;
  if (wallet?.status === 'missing' || wallet?.status === 'outsider')
    return 'Only the listed approver can approve here.';
  return 'Connect a wallet to approve.';
}

const why = (text: string, extra = ''): string =>
  `<div class="res warn why">${icon('lock')}<span>${escapeHtml(text)}${extra}</span></div>`;

const SENT_HINT = 'Already sent. Do not approve it again.';

export const PQ_LABEL = 'Post-quantum key';

const SANDBOX_LINK = ' <a href="#sandbox" data-go="sandbox">Try it in Test mode</a>';

export const reasonSentence = ({ exception }: StrayItem): string =>
  `<p class="sentence">${escapeHtml(exception.explanation)}</p>`;

const kind = (action: StrayAction): string => action.kind;

function actionColumn(
  item: StrayItem,
  panel: Panel,
  selected: StrayAction | undefined,
): { column: string; reason: string | undefined } {
  const { wallet, saved } = panel;
  const key = panel.approverFor(item);
  const wrongKey = wallet?.status === 'approver' && wallet.address !== key;
  const reason = wrongKey ? `The treasury that holds this deposit accepts only the key ${key}.` : whyText(wallet);
  const noun = selected === undefined ? 'decision' : kind(selected);
  const register = panel.register(item);
  const check = selected === undefined || saved ? '' : ` data-try="${register(selected)}"`;
  const sent = panel.sent?.has(item.deposit.txHash) === true;
  const approve =
    selected === undefined || saved || sent || wallet?.status !== 'approver' || wrongKey
      ? ''
      : ` data-action="${register(selected)}"`;
  const column =
    `<div class="actcol"><div class="acts">` +
    `<button class="btn chk" type="button"${check}${check === '' ? ' disabled' : ''}>Check ${noun}</button>` +
    `<button class="btn primary w pri" type="button"${approve}${approve === '' ? ' disabled' : ''}>Approve ${noun}</button>` +
    `</div><div class="hint">${saved ? SAVED_HINT : sent ? SENT_HINT : selected === undefined ? PICK_HINT : IRREVERSIBLE}</div>` +
    `</div>`;
  return { column, reason };
}

export function kvBlock(item: StrayItem): string {
  const { deposit } = item;
  const sender = displayAddress(deposit.sender);
  return (
    `<dl class="kv sec"><dt>Sender</dt><dd><span class="mono" title="${escapeHtml(sender)}">` +
    `${escapeHtml(shortId(sender))}</span></dd><dt>Network</dt><dd>${escapeHtml(chainLabel(deposit.sourceChain))}` +
    `</dd><dt>Received</dt><dd>${when(deposit)} UTC</dd></dl>`
  );
}

export const unitOf = ({ deposit }: StrayItem, treasury: Treasury): string =>
  treasury.assets.includes(deposit.asset) ? 'USDC' : deposit.asset;

export const amountText = (item: StrayItem, treasury: Treasury): string =>
  `${moneyText(item.deposit.amount, treasury.minAmount)} ${unitOf(item, treasury)}`;

export const amountBlock = (item: StrayItem, treasury: Treasury): string => {
  const shown = moneyText(item.deposit.amount, treasury.minAmount);
  const unit = escapeHtml(unitOf(item, treasury));
  const exact = exactIfRounded(item.deposit.amount, shown);
  return (
    `<div class="amt">${escapeHtml(shown)}<small>${unit}</small></div>` +
    (exact === undefined ? '' : `<div class="muted">Exactly ${exact} ${unit}</div>`)
  );
};

function depositAddressLabel(deposit: Deposit): string {
  const id = namedId(deposit);
  if (!deposit.destination.startsWith('W')) return 'Treasury';
  return id === null ? 'Deposit address' : `Deposit address for Customer ${String(id)}`;
}

export const depositHash = (tx: string): string => `#unmatched/${tx}`;

export const linkedTx = (hash: string): string | undefined => /^#unmatched\/(.+)$/.exec(hash)?.[1];

function replyOutcome({ deposit }: StrayItem): string {
  const kind = deposit.chain?.settled?.kind;
  if (kind === undefined) return 'It is still in review.';
  if (kind === 'refund') return 'We refunded it.';
  return kind === 'payout' ? 'We paid it out.' : 'We credited it to an account.';
}

export function replyText(item: StrayItem, treasury: Treasury): string {
  const { deposit } = item;
  const date = when(deposit);
  const links = item.links.flatMap(({ label, url }) => (url === undefined ? [] : [`${label}: ${url}`]));
  return [
    'Hello,',
    '',
    `We received ${amountText(item, treasury)} from you on ${chainLabel(deposit.sourceChain)}` +
      `${date === '' ? '' : ` on ${date} UTC`}.`,
    `We could not match it to an account. Reason: ${reasonOf(item, treasury)}.`,
    replyOutcome(item),
    ...(links.length === 0 ? [] : ['', 'Transactions:', ...links]),
  ].join('\n');
}

const copyButton = (label: string, value: string, extra = ''): string =>
  `<button class="btn" type="button" data-copy="${escapeHtml(value)}"${extra}>${icon('copy')}${label}</button>`;

export const shareActions = (item: StrayItem, treasury: Treasury, linkable = false): string =>
  `<div class="acts" style="margin-top:12px">` +
  (linkable ? copyButton('Copy link', depositHash(item.deposit.txHash), ' data-link') : '') +
  `${copyButton('Copy reply to sender', replyText(item, treasury))}</div>`;

export function details(item: StrayItem, treasury: Treasury, linkable = false): string {
  const { deposit } = item;
  const rows: [string, string][] = [
    [
      'Transaction',
      `<a class="mono" href="${STELLAR_EXPLORER}${escapeHtml(deposit.txHash)}" target="_blank" rel="noreferrer ` +
        `noopener">${escapeHtml(shortId(deposit.txHash))}</a>`,
    ],
    [
      depositAddressLabel(deposit),
      `<span class="mono" title="${escapeHtml(deposit.destination)}">${escapeHtml(shortId(deposit.destination))}</span>` +
        (deposit.destination.startsWith('W') ? ' <a href="#treasury" data-go="treasury">Treasury</a>' : ''),
    ],
    ...(item.deployment === undefined ? [] : [['Deployment', escapeHtml(item.deployment)] as [string, string]]),
    ...(deposit.chain?.cctp?.burnTx === undefined
      ? []
      : [
          [
            'Sending transaction',
            `<span class="mono" title="${escapeHtml(deposit.chain.cctp.burnTx)}">${escapeHtml(shortId(deposit.chain.cctp.burnTx))}</span>`,
          ] as [string, string],
        ]),
  ];
  return (
    `<details class="dt"><summary>${icon('chev')}Details</summary><dl class="kv">` +
    `${rows.map(([k, v]) => `<dt>${k}</dt><dd>${v}</dd>`).join('')}</dl></details>` +
    shareActions(item, treasury, linkable)
  );
}

function strayDetail(item: StrayItem, panel: Panel): string {
  const selected = selectedOf(item, panel.chosen, panel.refused);
  const settleable = actionsOf(item).length > 0;
  const { column, reason } = settleable ? actionColumn(item, panel, selected) : { column: '', reason: undefined };
  const stuck = settleable
    ? undefined
    : item.state === 'alert'
      ? 'Refunded on chain without an approval.'
      : 'This deposit has no arrival record yet, so it cannot be settled here.';
  const trial = `<div class="trial" data-tx="${escapeHtml(item.deposit.txHash)}" aria-live="polite">${panel.trials.get(item.deposit.txHash) ?? ''}</div>`;
  return (
    `<article class="det" data-tx="${escapeHtml(item.deposit.txHash)}">` +
    `<button class="btn back" type="button" data-back>${icon('back')}Unmatched</button>
<div class="det-h"><div>${amountBlock(item, panel.treasury)}<div class="muted" style="margin-top:4px">` +
    `${escapeHtml(reasonOf(item, panel.treasury))}</div></div>${column}</div>
${reasonSentence(item)}` +
    (reason === undefined
      ? ''
      : why(reason, panel.sandbox === true && whyText(panel.wallet) !== undefined ? SANDBOX_LINK : '')) +
    `${stuck === undefined ? '' : why(stuck)}${trial}
${decisionGroup(item, panel.chosen, panel.refused, panel.customers)}
${ownersBlock(item, panel.earlier, panel.refused, panel.customers)}
${kvBlock(item)}
${details(item, panel.treasury, true)}</article>`
  );
}

function strayRow(item: StrayItem, index: number, treasury: Treasury): string {
  const { label, tone, glyph } = statusOf(item);
  return (
    `<button class="row" type="button" data-p="${String(index)}"><span class="amt">` +
    `${escapeHtml(moneyText(item.deposit.amount, treasury.minAmount))} USDC</span><span class="badge ${tone}">` +
    `${icon(glyph)}${label}</span><span class="sub"><span>${escapeHtml(reasonOf(item, treasury))}</span><span>` +
    `${when(item.deposit)}</span></span></button>`
  );
}

const STATUS_LABELS = ['Needs review', 'Credit suggested', 'Refund suggested', 'Credit approved', 'Refund approved'];

const strayFacets = (items: readonly StrayItem[], picks: Picks): readonly Facet<StrayItem>[] => {
  const present = new Set(items.map((item) => statusOf(item).label));
  return [
    {
      id: 'status',
      label: 'Status',
      options: STATUS_LABELS.filter((label) => present.has(label) || picks['status'] === label).map((label) => [
        label,
        label,
      ]),
      matches: (item, value) => statusOf(item).label === value,
    },
    amountFacet((item) => item.deposit.amount),
    dateFacet((item) => item.deposit.ledgerTime),
  ];
};

export const visibleOpen = (items: readonly StrayItem[], picks: Picks, now: number): StrayItem[] =>
  applyFacets(items, strayFacets(items, picks), picks, now);

export function openView(items: readonly StrayItem[], panel: Panel, picks: Picks, now: number): string {
  if (items.length === 0) return openSplit(items, panel);
  const shown = visibleOpen(items, picks, now);
  return (
    chipsHtml(strayFacets(items, picks), picks) +
    (shown.length === 0
      ? `<div class="card"><div class="empty">${icon('search')}<b>No open deposits match</b></div></div>`
      : openSplit(shown, panel))
  );
}

export function openSplit(items: readonly StrayItem[], panel: Panel): string {
  if (items.length === 0)
    return `<div class="card"><div class="empty">${icon('check')}<b>No open deposits</b></div></div>`;
  return (
    `<div class="split" data-m="list"><div class="list">` +
    `${items.map((i, n) => strayRow(i, n, panel.treasury)).join('')}</div><div class="det-wrap">` +
    `${items.map((i) => strayDetail(i, panel)).join('\n')}</div></div>`
  );
}

export const RESOLUTION = { refund: 'Refunded', credit: 'Credited', release: 'Released', payout: 'Paid out' } as const;

export const resolution = (item: StrayItem): string =>
  SETTLED_BADGES[RESOLUTION[item.deposit.chain?.settled?.kind ?? 'refund']];

export function approvedWhen(at: string): string {
  const date = new Date(at);
  return Number.isNaN(date.getTime())
    ? at
    : date.toLocaleString('en-GB', {
        timeZone: 'UTC',
        day: 'numeric',
        month: 'short',
        hour: '2-digit',
        minute: '2-digit',
      });
}

const settledAmount = (deposit: Deposit): bigint =>
  deposit.chain?.settled?.kind === 'payout' ? (deposit.chain.settled.amount ?? deposit.amount) : deposit.amount;

const EMPTY = '—';

function resolutionParty(item: StrayItem, customers: readonly Customer[]): string {
  const settled = item.deposit.chain?.settled;
  if (settled?.kind === 'credit') return ` to ${customerLabel(settled.customerId ?? namedId(item.deposit), customers)}`;
  if (settled?.kind === 'release') {
    if (settled.to === undefined) return '';
    const booked = customerLabel(settled.customerId ?? namedId(item.deposit), customers);
    return ` to ${shortId(settled.to)} (booked for ${booked})`;
  }
  return settled?.kind === 'payout' ? '' : ` to sender ${shortId(item.deposit.sender)}`;
}

function memoCustomer(item: StrayItem, customers: readonly Customer[]): string {
  return item.deposit.chain?.settled?.kind === 'payout' ? EMPTY : customerOf(item.deposit, customers);
}

function approvalOf(
  item: StrayItem,
  approvers: readonly Approver[],
): { by: string; name?: string; short: string; at: string } | undefined {
  const settled = item.deposit.chain?.settled;
  const named = (key: string): { name?: string } => {
    const listed = approvers.find((a) => a.publicKey === key);
    return listed === undefined ? {} : { name: listed.name };
  };
  if (settled?.approver !== undefined)
    return {
      by: settled.approver,
      ...named(settled.approver),
      short: shortId(settled.approver),
      at: settled.at === undefined ? EMPTY : approvedWhen(new Date(settled.at * 1000).toISOString()),
    };
  return item.approval?.signature === 'valid'
    ? {
        by: item.approval.by,
        ...named(item.approval.decision.decidedBy),
        short: shortId(item.approval.decision.decidedBy),
        at: approvedWhen(item.approval.at),
      }
    : undefined;
}

const settledTime = ({ deposit }: StrayItem): number => deposit.chain?.settled?.at ?? deposit.ledgerTime;

export function resolvedTable(
  items: readonly StrayItem[],
  treasury: Treasury,
  customers: readonly Customer[],
  approvers: readonly Approver[],
  linked?: string,
): string {
  if (items.length === 0)
    return `<div class="card"><div class="empty">${icon('check')}<b>Nothing resolved yet</b></div></div>`;
  const newest = items.toSorted((a, b) => settledTime(b) - settledTime(a));
  const rows = newest.map((item, i) => {
    const approval = approvalOf(item, approvers);
    const tx = item.deposit.chain?.settled?.txHash;
    const link =
      tx === undefined
        ? EMPTY
        : `<a class="mono" href="${STELLAR_EXPLORER}${escapeHtml(tx)}" target="_blank" rel="noreferrer noopener">${escapeHtml(shortId(tx))}</a>`;
    const approver = approval
      ? (item.deposit.chain?.settled?.postQuantum === true ? `${PQ_LABEL} ` : '') +
        (approval.name === undefined ? '' : `${escapeHtml(approval.name)} `) +
        `<span class="mono muted" title="${escapeHtml(approval.by)}">${escapeHtml(approval.short)}</span>`
      : item.deposit.chain?.settled?.kind === 'release'
        ? 'Not recorded on chain'
        : EMPTY;
    const shown = moneyText(
      settledAmount(item.deposit),
      item.deposit.chain?.settled?.kind === 'payout' ? 0n : treasury.minAmount,
    );
    const amount = `${escapeHtml(shown)} USDC`;
    const exact = exactIfRounded(settledAmount(item.deposit), shown);
    const what = `${resolution(item)}${escapeHtml(resolutionParty(item, customers))}`;
    const id = `r${String(i)}`;
    const facts: readonly (readonly [label: string, value: string])[] = [
      ['Named customer', escapeHtml(memoCustomer(item, customers))],
      ['Approved by', approver],
      ['Approved at (UTC)', approval ? escapeHtml(approval.at) : EMPTY],
      ['Payout', link],
    ];
    const day = when({ ledgerTime: settledTime(item) });
    const open = item.deposit.txHash === linked;
    return (
      `<tr data-tx="${escapeHtml(item.deposit.txHash)}"><td data-label="Amount">` +
      `<button class="xb" type="button" aria-expanded="${String(open)}" aria-controls="${id}">${icon('chev')}` +
      `<span class="num">${amount}</span></button><div class="show-sm muted sm">${day}</div></td>` +
      `<td data-label="Resolution">${what}</td>` +
      facts.map(([label, value]) => `<td class="hide-sm" data-label="${label}">${value}</td>`).join('') +
      `</tr><tr class="ex" id="${id}"${open ? '' : ' hidden'}><td colspan="6"><dl class="kv">` +
      (exact === undefined ? '' : `<dt>Exact amount</dt><dd>${exact} USDC</dd>`) +
      facts.map(([label, value]) => `<dt>${label}</dt><dd>${value}</dd>`).join('') +
      `</dl>${shareActions(item, treasury, true)}</td></tr>`
    );
  });
  return (
    `<div class="tbl"><div class="table-wrap"><table class="resolved"><thead><tr><th>Amount</th><th>Resolution</th>` +
    `<th class="hide-sm">Named customer</th><th class="hide-sm">Approved by</th>` +
    `<th class="hide-sm">Approved at (UTC)</th><th class="hide-sm">Payout</th></tr></thead><tbody>${rows.join('')}` +
    `</tbody></table></div></div>`
  );
}

export const ownersOf = (
  item: StrayItem,
  earlier: readonly DeskItem[],
  customers: readonly Customer[],
): [owners: string, evidence: string] => [
  item.candidates.map((c) => customerName(c.customerId, customers)).join('; '),
  item.candidates.map((c) => evidenceOf(item, c, earlier, customers)).join('; '),
];

export function straysCsv(
  items: readonly StrayItem[],
  treasury: Treasury,
  customers: readonly Customer[],
  approvers: readonly Approver[],
  earlier: readonly DeskItem[],
): string {
  const head = [
    'Date (ISO 8601, UTC)',
    'Amount',
    'Asset',
    'Network',
    'Sender',
    'Reason',
    'Likely owner',
    'Evidence',
    'Decision',
    'Approver',
    'Arrival transaction',
    'Settlement transaction',
  ];
  const rows = items.map((item) => {
    const { deposit } = item;
    const settled = deposit.chain?.settled;
    const approval = approvalOf(item, approvers);
    return [
      new Date(deposit.ledgerTime * 1000).toISOString(),
      formatExact(settledAmount(deposit)),
      unitOf(item, treasury),
      chainLabel(deposit.sourceChain),
      displayAddress(deposit.sender),
      reasonOf(item, treasury),
      ...ownersOf(item, earlier, customers),
      settled === undefined ? statusOf(item).label : `${RESOLUTION[settled.kind]}${resolutionParty(item, customers)}`,
      approval === undefined ? '' : `${approval.name === undefined ? '' : `${approval.name} `}${approval.by}`,
      deposit.txHash,
      settled?.txHash ?? '',
    ];
  });
  return csvText(head, rows);
}
