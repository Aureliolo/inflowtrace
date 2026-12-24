import { STELLAR_EXPLORER } from '../burn/chains.ts';
import { sameAddress, displayAddress } from '../recovery/address.ts';
import { namedId } from '../recovery/classify.ts';
import { chainLabel, exactIfRounded, formatExact, formatRounded, moneyText } from '../recovery/format.ts';
import type { Customer, Deposit, Treasury } from '../recovery/types.ts';
import { escapeHtml, when, type StrayItem } from '../demo/page.ts';
import type { Approver, DeskItem } from '../demo/demo.ts';
import { SETTLED_BADGES } from './badges.ts';
import type { StrayAction } from './actions.ts';
import { lateText } from './decision-card.ts';
import { amountFacet, applyFacets, chipsHtml, dateFacet, type Facet, type Picks } from './filters.ts';
import { icon, type IconName } from './icons.ts';
import { csvText, shortId } from './shared.ts';
import type { PastDeposit } from '../recovery/rank.ts';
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
  if (kind === 'refund' && (approved || sharedSenders(item) < 2))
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

const refusedKey = (item: StrayItem, key: string): string => `${item.deposit.txHash}:${key}`;

export function pastDeposits(item: StrayItem, earlier: readonly DeskItem[]): PastDeposit[] {
  return earlier
    .filter((o) => o.deposit.txHash !== item.deposit.txHash && sameAddress(o.deposit.sender, item.deposit.sender))
    .flatMap((o) =>
      item.candidates
        .filter((c) => earlierKind(o, c.customerId) !== undefined)
        .map((c) => ({ sender: o.deposit.sender, customerId: c.customerId, txHash: o.deposit.txHash })),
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

export const PQ_LABEL = 'Post-quantum key';

export const reasonSentence = ({ exception }: StrayItem): string =>
  `<p class="sentence">${escapeHtml(exception.explanation)}</p>`;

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

export const sharedSenders = ({ candidates }: StrayItem): number =>
  candidates.filter((c) => c.kinds.includes('sender') || c.kinds.includes('steadySender')).length;

function strayRow(item: StrayItem, treasury: Treasury, now: number): string {
  const settled = item.state === 'done';
  const { label, tone, glyph } = statusOf(item);
  const late = settled ? undefined : lateText(item.deposit.ledgerTime, now);
  return (
    `<button class="row" type="button" data-tx="${escapeHtml(item.deposit.txHash)}"><span class="amt">` +
    `${escapeHtml(moneyText(item.deposit.amount, treasury.minAmount))} USDC</span>` +
    (settled ? resolution(item) : `<span class="badge ${tone}">${icon(glyph)}${label}</span>`) +
    `<span class="sub"><span>${escapeHtml(reasonOf(item, treasury))}</span>` +
    (late === undefined ? `<span>${when(item.deposit)}</span>` : `<span class="late">${icon('clock')}${late}</span>`) +
    '</span></button>'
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

const listOrder = (items: readonly StrayItem[]): StrayItem[] =>
  items.toSorted(
    (a, b) =>
      Number(statusOf(a).glyph === 'alert') - Number(statusOf(b).glyph === 'alert') ||
      a.deposit.ledgerTime - b.deposit.ledgerTime,
  );

export function searched(
  items: readonly StrayItem[],
  query: string,
  treasury: Treasury,
  customers: readonly Customer[],
): readonly StrayItem[] {
  const needle = query.trim().toLowerCase();
  if (needle === '') return items;
  return items.filter((item) => {
    const { deposit } = item;
    return [
      formatExact(deposit.amount),
      amountText(item, treasury),
      reasonOf(item, treasury),
      deposit.sender,
      deposit.txHash,
      deposit.chain?.settled?.txHash ?? '',
      customerOf(deposit, customers),
      ...item.candidates.map((c) => customerName(c.customerId, customers)),
    ].some((text) => text.toLowerCase().includes(needle));
  });
}

const emptyCard = (glyph: IconName, words: string): string =>
  `<div class="card"><div class="empty">${icon(glyph)}<b>${words}</b></div></div>`;

export function openView(
  items: readonly StrayItem[],
  {
    treasury,
    customers,
    picks,
    now,
    query = '',
  }: { treasury: Treasury; customers: readonly Customer[]; picks: Picks; now: number; query?: string },
): { chips: string; empty: string; rows: string; shown: readonly StrayItem[] } {
  if (items.length === 0) return { chips: '', empty: emptyCard('check', 'No open deposits'), rows: '', shown: [] };
  const shown = listOrder(searched(visibleOpen(items, picks, now), query, treasury, customers));
  return {
    chips: chipsHtml(strayFacets(items, picks), picks),
    empty: shown.length === 0 ? emptyCard('search', 'No open deposits match') : '',
    rows: shown.map((item) => strayRow(item, treasury, now)).join(''),
    shown,
  };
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
  if (settled?.kind === 'payout') return settled.to === undefined ? '' : ` to ${shortId(settled.to)}`;
  return ` to sender ${shortId(item.deposit.sender)}`;
}

export function approvalOf(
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
  opened: ReadonlySet<string> = new Set(),
): string {
  if (items.length === 0) return emptyCard('check', 'Nothing resolved yet');
  const newest = items.toSorted((a, b) => settledTime(b) - settledTime(a));
  const rows = newest.map((item, i) => {
    const { settled } = item.deposit.chain ?? {};
    const approval = approvalOf(item, approvers);
    const tx = settled?.txHash;
    const link =
      tx === undefined
        ? EMPTY
        : `<a class="mono" href="${STELLAR_EXPLORER}${escapeHtml(tx)}" target="_blank" rel="noreferrer noopener">${escapeHtml(shortId(tx))}</a>`;
    const approver = approval
      ? (settled?.postQuantum === true ? `${PQ_LABEL} ` : '') +
        (approval.name === undefined ? '' : `${escapeHtml(approval.name)} `) +
        `<span class="mono muted" title="${escapeHtml(approval.by)}">${escapeHtml(approval.short)}</span>`
      : settled?.kind === 'release'
        ? 'Not recorded on chain'
        : EMPTY;
    const shown = moneyText(settledAmount(item.deposit), settled?.kind === 'payout' ? 0n : treasury.minAmount);
    const party =
      settled === undefined || settled.kind === 'refund' ? ' to the sender' : resolutionParty(item, customers);
    const given = settled?.kind === 'payout' ? null : namedId(item.deposit);
    const at = settled?.at === undefined ? approval?.at : approvedWhen(new Date(settled.at * 1000).toISOString());
    const id = `r${String(i)}`;
    const open = opened.has(item.deposit.txHash);
    const hash = escapeHtml(item.deposit.txHash);
    return (
      `<tr data-tx="${hash}"><td><button class="xb" type="button" aria-expanded="${String(open)}" ` +
      `aria-controls="${id}">${icon('chev')}<span class="num">${escapeHtml(shown)} USDC</span></button></td>` +
      `<td>${resolution(item)}<span class="dc-hide-md">${escapeHtml(party)}</span></td>` +
      `<td>${given === null ? EMPTY : String(given)}</td><td>${approver}</td>` +
      `<td>${at === undefined ? EMPTY : escapeHtml(at)}</td><td>${link}</td></tr>` +
      `<tr class="ex" id="${id}"${open ? '' : ' hidden'}><td colspan="6"><div data-card="${hash}"></div></td></tr>`
    );
  });
  return (
    '<div class="tbl"><div class="table-wrap"><table class="resolved"><thead><tr><th>Amount</th><th>Result</th>' +
    '<th>ID given</th><th>Approved by</th><th>When (UTC)</th><th>Transaction</th></tr></thead>' +
    `<tbody>${rows.join('')}</tbody></table></div></div>`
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
