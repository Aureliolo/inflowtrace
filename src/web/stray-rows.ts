import { STELLAR_EXPLORER } from '../burn/chains.ts';
import { sameAddress, displayAddress } from '../recovery/address.ts';
import { namedId } from '../recovery/classify.ts';
import { chainLabel, formatExact, formatRounded, moneyText } from '../recovery/format.ts';
import type { Customer, Deposit, Treasury } from '../recovery/types.ts';
import { approvalMatches, decided, escapeHtml, when, type StrayItem } from '../desk/html.ts';
import type { Approver, DeskItem } from '../desk/items.ts';
import { SETTLED_BADGES, refundBadge, refundState } from './badges.ts';
import type { RefundLeg } from './sandbox-model.ts';
import type { StrayAction } from './actions.ts';
import { amountFacet, applyFacets, chipsHtml, dateFacet, type Facet, type Picks } from './filters.ts';
import { icon, type IconName } from './icons.ts';
import { csvText, shortId } from './shared.ts';
import type { PastDeposit } from '../recovery/rank.ts';
import { isOwnAccount } from '../recovery/own-keys.ts';

export const burnTxOf = ({ deposit, links }: DeskItem): string | undefined =>
  deposit.chain?.cctp?.burnTx ?? links.find((l) => l.label.startsWith('Sent from '))?.value;

export function lateText(time: number, now: number): string | undefined {
  const days = Math.floor((now - time) / 86_400);
  return now - time > 86_400 ? `Late, ${String(days)} ${days === 1 ? 'day' : 'days'}` : undefined;
}

export const keyOf = (action: StrayAction): string =>
  action.kind === 'refund' ? 'refund' : `credit:${String(action.customerId)}`;

const WAITS_FOR_SECOND = 'Waiting for second approval';

export function statusOf(item: StrayItem): {
  label: string;
  tone: string;
  glyph: 'check' | 'return' | 'alert' | 'clock';
} {
  if (item.state === 'alert') return { label: 'Refunded, not approved', tone: 'bad', glyph: 'alert' };
  const given = item.deposit.decisions?.find(({ choice }) => choice.kind === 'refund' || choice.kind === 'credit');
  if (given && item.state !== 'done') {
    const first = given.choice.kind === 'refund' ? 'Refund' : 'Credit';
    return { label: `${first} ${WAITS_FOR_SECOND.toLowerCase()}`, tone: 'info', glyph: 'clock' };
  }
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
  if (exception.belowMinimum === true) return `Below ${formatRounded(minAmount)} USDC minimum`;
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

const customerOf = (deposit: Deposit, customers: readonly Customer[]): string =>
  customerLabel(namedId(deposit), customers);

const UNKNOWN = 'Not recorded';

export const PAYOUT_LABEL = 'Unrecorded funds paid out';

export function who(
  id: bigint | string | null | undefined,
  customers: readonly Customer[],
): { customer: string; customerId?: bigint; name?: string } {
  if (id === null || id === undefined) return { customer: UNKNOWN };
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
  return name === undefined ? customer : `${name}, ${customer}`;
}

const customerRef = (id: bigint, customers: readonly Customer[]): { customer: string; name?: string } => {
  const { name } = who(id, customers);
  return { customer: `Customer ${String(id)}`, ...(name !== undefined && { name }) };
};

export const customerName = (id: bigint, customers: readonly Customer[]): string => {
  const { customer, name } = customerRef(id, customers);
  return name === undefined ? customer : `${name}, ${customer}`;
};

function earlierKind(item: DeskItem, customerId: bigint): 'credited' | 'released' | undefined {
  const settled = item.deposit.chain?.settled;
  if (item.status === 'paid' && settled?.kind !== 'release' && settled?.kind !== 'refund')
    return item.customerId === customerId ? 'credited' : undefined;
  if (settled?.customerId !== String(customerId)) return undefined;
  if (settled.kind === 'release' && settled.to !== undefined && isOwnAccount(settled.to)) return undefined;
  return settled.kind === 'credit' ? 'credited' : settled.kind === 'release' ? 'released' : undefined;
}

const paidEarlier = ({ deposit }: StrayItem, items: readonly DeskItem[]): DeskItem[] =>
  items.filter(
    ({ deposit: other }) =>
      other.txHash !== deposit.txHash &&
      other.ledgerTime <= deposit.ledgerTime &&
      sameAddress(other.sender, deposit.sender),
  );

function evidenceOf(
  item: StrayItem,
  candidate: StrayItem['candidates'][number],
  items: readonly DeskItem[],
  customers: readonly Customer[],
): string {
  const kinds = paidEarlier(item, items).map((other) => earlierKind(other, candidate.customerId));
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

export function pastDeposits(item: StrayItem, earlier: readonly DeskItem[]): PastDeposit[] {
  return paidEarlier(item, earlier).flatMap((o) =>
    item.candidates
      .filter((c) => earlierKind(o, c.customerId) !== undefined)
      .map((c) => ({ sender: o.deposit.sender, customerId: c.customerId, txHash: o.deposit.txHash })),
  );
}

export const PQ_LABEL = 'Post-quantum key';

export const unitOf = ({ deposit }: StrayItem, treasury: Treasury): string =>
  treasury.assets.includes(deposit.asset) ? 'USDC' : deposit.asset;

export const amountText = (item: StrayItem, treasury: Treasury): string =>
  `${moneyText(item.deposit.amount, treasury.minAmount)} ${unitOf(item, treasury)}`;

export const depositHash = (tx: string): string => `#unmatched/${tx}`;

export const linkedTx = (hash: string): string | undefined => /^#unmatched\/(.+)$/.exec(hash)?.[1];

export function movedAddress(hash: string, selected: string | undefined): string | undefined {
  const tx = linkedTx(hash);
  if (tx === undefined || tx === selected) return undefined;
  return selected === undefined ? '#unmatched' : depositHash(selected);
}

function replyOutcome({ deposit }: StrayItem): string {
  const kind = deposit.chain?.settled?.kind;
  if (kind === undefined) return 'It is still in review.';
  if (kind === 'refund') return 'We refunded it.';
  if (kind === 'release') {
    const to = deposit.chain?.settled?.to;
    return to === undefined ? 'We released it.' : `We released it to ${shortId(to)}.`;
  }
  return kind === 'payout' ? 'We paid it out.' : 'Our team has since added it to the right account.';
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

export const sharedSenders = ({ candidates, senders }: StrayItem): number =>
  senders ?? candidates.filter((c) => c.kinds.includes('sender') || c.kinds.includes('steadySender')).length;

function strayRow(item: StrayItem, treasury: Treasury, now: number, leg: RefundLeg | undefined): string {
  const settled = item.state === 'done';
  const { label, tone, glyph } = statusOf(item);
  const late = settled ? undefined : lateText(item.deposit.ledgerTime, now);
  return (
    `<button class="row" type="button" data-tx="${escapeHtml(item.deposit.txHash)}"><span class="amt">` +
    `${escapeHtml(moneyText(item.deposit.amount, treasury.minAmount))} USDC</span>` +
    (settled ? resolution(item, leg, now) : `<span class="badge ${tone}">${icon(glyph)}${label}</span>`) +
    `<span class="sub"><span>${escapeHtml(reasonOf(item, treasury))}</span>` +
    (late === undefined ? `<span>${when(item.deposit)}</span>` : `<span class="late">${icon('clock')}${late}</span>`) +
    '</span></button>'
  );
}

const STATUS_LABELS = [
  'Needs review',
  'Credit suggested',
  'Refund suggested',
  'Credit approved',
  'Refund approved',
  WAITS_FOR_SECOND,
];

const filterLabel = (item: StrayItem): string => {
  const { label } = statusOf(item);
  return label.endsWith(WAITS_FOR_SECOND.toLowerCase()) ? WAITS_FOR_SECOND : label;
};

const strayFacets = (items: readonly StrayItem[], picks: Picks): readonly Facet<StrayItem>[] => {
  const present = new Set(items.map(filterLabel));
  return [
    {
      id: 'status',
      label: 'Status',
      options: STATUS_LABELS.filter((label) => present.has(label) || picks['status'] === label).map((label) => [
        label,
        label,
      ]),
      matches: (item, value) => filterLabel(item) === value,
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
      chainLabel(deposit.sourceChain),
      item.state === 'done' ? RESOLUTION[deposit.chain?.settled?.kind ?? 'refund'] : statusOf(item).label,
      deposit.sender,
      deposit.txHash,
      deposit.chain?.settled?.txHash ?? '',
      customerOf(deposit, customers),
      ...item.candidates.map((c) => customerName(c.customerId, customers)),
    ].some((text) => text.toLowerCase().includes(needle));
  });
}

const emptyCard = (glyph: IconName, words: string, more = ''): string =>
  `<div class="card"><div class="empty">${icon(glyph)}<b>${words}</b>${more}</div></div>`;

export const noMatch = (words: string, query: string): string =>
  emptyCard(
    'search',
    words,
    query.trim() === ''
      ? '<span>Clear a filter above to see more.</span>'
      : '<button class="btn" type="button" data-clear-search>Clear search</button>',
  );

export function openView(
  items: readonly StrayItem[],
  {
    treasury,
    customers,
    picks,
    now,
    query = '',
    legs = new Map(),
    stays,
  }: {
    treasury: Treasury;
    customers: readonly Customer[];
    picks: Picks;
    now: number;
    query?: string;
    legs?: ReadonlyMap<string, RefundLeg>;
    stays?: string;
  },
): { chips: string; empty: string; rows: string; shown: readonly StrayItem[] } {
  if (items.length === 0) return { chips: '', empty: emptyCard('check', 'No open deposits'), rows: '', shown: [] };
  const visible = new Set(visibleOpen(items, picks, now));
  const listed = items.filter((i) => visible.has(i) || i.deposit.txHash === stays);
  const shown = listOrder(searched(listed, query, treasury, customers));
  return {
    chips: chipsHtml(strayFacets(items, picks), picks),
    empty: shown.length === 0 ? noMatch('No open deposits match', query) : '',
    rows: shown.map((item) => strayRow(item, treasury, now, legs.get(item.deposit.txHash))).join(''),
    shown,
  };
}

export const RESOLUTION = {
  refund: 'Refunded',
  credit: 'Matched by hand',
  release: 'Released',
  payout: 'Paid out',
} as const;

export const resolution = (item: StrayItem, leg?: RefundLeg, now = 0): string => {
  const { settled } = item.deposit.chain ?? {};
  const kind = settled?.kind ?? 'refund';
  return kind === 'refund' ? refundBadge(refundState(leg, settled?.at, now)) : SETTLED_BADGES[RESOLUTION[kind]];
};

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

const EMPTY = 'None';

function resolutionParty(item: StrayItem, customers: readonly Customer[]): string {
  const settled = item.deposit.chain?.settled;
  const id = settled?.customerId ?? namedId(item.deposit);
  if (settled?.kind === 'credit') return id === null ? '' : ` to ${customerLabel(id, customers)}`;
  if (settled?.kind === 'release') {
    if (settled.to === undefined) return '';
    const booked = id === null ? '' : ` (credited to ${customerLabel(id, customers)})`;
    return ` to ${shortId(settled.to)}${booked}`;
  }
  if (settled?.kind === 'payout') return settled.to === undefined ? '' : ` to ${shortId(settled.to)}`;
  return ` to sender ${shortId(item.deposit.sender)}`;
}

export function approverName(id: string, approvers: readonly Approver[]): string {
  const name = approvers.find((a) => a.publicKey === id)?.name;
  if (name !== undefined) return `${name} ${shortId(id)}`;
  return id.startsWith('G') ? shortId(id) : `${PQ_LABEL} ${shortId(id)}`;
}

export const signedBy = (first: string | undefined, postQuantum: true | undefined, key: string | undefined): string =>
  `${first === undefined ? '' : `${first} and `}${postQuantum === true ? `${PQ_LABEL} ` : ''}${key ?? ''}`;

const ledgerWhen = (seconds: number): string => approvedWhen(new Date(seconds * 1000).toISOString());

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
      at: settled.at === undefined ? UNKNOWN : ledgerWhen(settled.at),
    };
  return item.approval?.signature === 'valid' &&
    (settled === undefined || (settled.kind !== 'release' && approvalMatches(settled, item.approval)))
    ? {
        by: item.approval.decision.decidedBy,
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
  legs: ReadonlyMap<string, RefundLeg> = new Map(),
  now = 0,
): string {
  if (items.length === 0) return emptyCard('check', 'Nothing resolved yet');
  const newest = items.toSorted((a, b) => settledTime(b) - settledTime(a));
  const rows = newest.map((item) => {
    const { settled } = item.deposit.chain ?? {};
    const approval = approvalOf(item, approvers);
    const creditTx = settled?.creditTx;
    const link = (tx: string | undefined): string =>
      tx === undefined
        ? UNKNOWN
        : `<a class="mono" href="${STELLAR_EXPLORER}${escapeHtml(tx)}" target="_blank" rel="noreferrer noopener">${escapeHtml(shortId(tx))}</a>`;
    const both = (credit: string, release: string): string =>
      creditTx === undefined ? release : `Credit: ${credit}<br>Release: ${release}`;
    const first = settled?.firstApprover;
    const approver = approval
      ? (first === undefined ? '' : `${escapeHtml(approverName(first, approvers))} and `) +
        (settled?.postQuantum === true ? `${PQ_LABEL} ` : '') +
        (approval.name === undefined ? '' : `${escapeHtml(approval.name)} `) +
        `<span class="mono muted" title="${escapeHtml(approval.by)}">${escapeHtml(approval.short)}</span>`
      : settled?.kind === 'release'
        ? 'Not recorded on chain'
        : UNKNOWN;
    const shown = moneyText(settledAmount(item.deposit), settled?.kind === 'payout' ? 0n : treasury.minAmount);
    const party =
      settled === undefined || settled.kind === 'refund' ? ' to the sender' : resolutionParty(item, customers);
    const given = settled?.kind === 'payout' ? null : namedId(item.deposit);
    const at = settled?.at === undefined ? approval?.at : ledgerWhen(settled.at);
    const creditAt = settled?.creditAt === undefined ? UNKNOWN : ledgerWhen(settled.creditAt);
    const owner = settled?.kind === 'refund' ? namedId(item.deposit) : (settled?.customerId ?? namedId(item.deposit));
    const about = owner === null ? 'No customer ID' : customerLabel(owner, customers);
    const id = escapeHtml(`r-${item.deposit.txHash}-${item.deposit.chain?.eventId ?? ''}`);
    const open = opened.has(item.deposit.txHash);
    const hash = escapeHtml(item.deposit.txHash);
    return (
      `<tr data-tx="${hash}"><td><button class="xb" type="button" aria-expanded="${String(open)}" ` +
      `aria-controls="${id}">${icon('chev')}<span class="num">${escapeHtml(shown)} USDC</span></button></td>` +
      `<td>${resolution(item, legs.get(item.deposit.txHash), now)}<span class="dc-hide-md">${escapeHtml(party)}</span></td>` +
      `<td>${given === null ? EMPTY : String(given)}</td><td><span class="about">${escapeHtml(about)}</span>${creditTx !== undefined && approval ? 'Credit: ' : ''}${approver}</td>` +
      `<td>${both(escapeHtml(creditAt), at === undefined ? UNKNOWN : escapeHtml(at))}</td>` +
      `<td>${both(link(creditTx), link(settled?.txHash))}</td></tr>` +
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
  ];
  const rows = items.map((item) => {
    const { deposit } = item;
    const by =
      approvalOf(item, approvers)?.by ??
      deposit.decisions?.find(({ choice }) => choice.kind === 'refund' || choice.kind === 'credit')?.approver.id;
    const name = approvers.find((a) => a.publicKey === by)?.name;
    return [
      new Date(deposit.ledgerTime * 1000).toISOString(),
      formatExact(deposit.amount),
      unitOf(item, treasury),
      chainLabel(deposit.sourceChain),
      displayAddress(deposit.sender),
      reasonOf(item, treasury),
      ...ownersOf(item, earlier, customers),
      statusOf(item).label,
      by === undefined ? '' : `${name === undefined ? '' : `${name} `}${by}`,
      deposit.txHash,
    ];
  });
  return csvText(head, rows);
}
