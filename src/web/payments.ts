import { BURN_TO_STELLAR } from '../scan/message.ts';
import { CHAINS, STELLAR_EXPLORER, chainOfDomain } from '../burn/chains.ts';
import type { Approver, DeskItem } from '../desk/items.ts';
import { amountHtml, approvalMatches, escapeHtml, when, type StrayItem } from '../desk/html.ts';
import { approverOf, treasuriesOf, type Deployments } from '../deploy/record.ts';
import { contractOf, displayAddress } from '../recovery/address.ts';
import { matchInvoices } from '../recovery/analyse.ts';
import { namedId } from '../recovery/classify.ts';
import { chainLabel, exactIfRounded, formatExact, formatUsdc, moneyText, underMinimum } from '../recovery/format.ts';
import type { Customer, SourceChain, Treasury } from '../recovery/types.ts';
import {
  amountFacet,
  applyFacets,
  chipsHtml,
  dateFacet,
  idQuery,
  searchChipHtml,
  type Facet,
  type Picks,
} from './filters.ts';
import { REFUND_SENT, SETTLED_BADGES, refundState } from './badges.ts';
import { icon } from './icons.ts';
import {
  burnTxOf,
  PAYOUT_LABEL,
  RESOLUTION,
  customerCell,
  ownersOf,
  reasonOf,
  signedBy,
  unitOf,
  who,
} from './stray-rows.ts';
import { csvText, grouped, isStellarHash, isTxHash, shortId } from './shared.ts';
import { isDelayed, type Transit, type TransitBurn } from './transit.ts';
import type { RefundLeg } from './sandbox-model.ts';

type PaymentStatus =
  | 'Matched'
  | 'Matched by hand'
  | 'Unmatched'
  | 'Refunded'
  | 'Released'
  | 'Paid out'
  | 'Received'
  | 'In transit'
  | 'Delayed';

export interface ChainBalance {
  treasury: string;
  balance: bigint;
}

export function bookedTreasuries(deposits: readonly { destination: string }[], deployments: Deployments): string[] {
  const own = new Set(treasuriesOf(deployments).map((t) => t.treasury));
  const booked = new Set(deposits.flatMap((d) => contractOf(d.destination) ?? []).filter((id) => own.has(id)));
  return [deployments.treasury.id, ...[...booked].filter((id) => id !== deployments.treasury.id)];
}

export function settlingTreasury(deposit: { destination: string }, deployments: Deployments): string {
  const id = contractOf(deposit.destination);
  const own = treasuriesOf(deployments).find((t) => t.treasury === id);
  return own?.treasury ?? deployments.treasury.id;
}

export const settlingApprover = (deposit: { destination: string }, deployments: Deployments): string =>
  approverOf(deployments, settlingTreasury(deposit, deployments));

const RECEIVED_LABEL = 'Transfer with no payment record';

interface RowBase {
  amount: bigint;
  customer: string;
  customerId?: bigint;
  name?: string;
  domain: SourceChain;
  time: number;
  sourceTx?: string;
  invoice?: string;
  key?: string;
  audit?: Audit;
  only?: Movement['direction'];
}

interface Facts {
  sender?: string;
  fee?: bigint;
  stellarTx?: string;
  memo?: string;
  unrecorded?: true;
  belowMinimum?: true;
  reason?: string;
  why?: string;
  refundTx?: string;
  refundSent?: true;
  outAt?: number;
  recipient?: string;
  inAt?: number;
  creditTx?: string;
  creditAt?: number;
}

type Row<S extends PaymentStatus, K extends keyof Facts = never> = RowBase & { status: S } & Pick<Facts, K> &
  Partial<Record<Exclude<keyof Facts, K>, never>>;

type Arrival = 'sender' | 'fee' | 'stellarTx' | 'memo' | 'unrecorded';
type Judged = Arrival | 'belowMinimum';
type Moved = 'why' | 'outAt' | 'refundTx' | 'recipient';
type ByHand = 'creditTx' | 'creditAt';

export type PaymentRow =
  | Row<'Matched', Judged | 'why'>
  | Row<'Matched by hand', Judged | 'why' | ByHand>
  | Row<'Unmatched', Judged | 'reason'>
  | Row<'Refunded', Judged | Moved | ByHand | 'refundSent'>
  | Row<'Released', Judged | Moved | ByHand>
  | Row<'Paid out', Arrival | Moved | 'inAt'>
  | Row<'Received', Arrival>
  | Row<'In transit'>
  | Row<'Delayed'>;

interface Audit {
  namedId?: bigint;
  bookedId?: bigint;
  bookedName?: string;
  reason?: string;
  decision?: string;
  approvedBy?: string;
  firstApprover?: string;
  postQuantum?: true;
  settlementTx?: string;
  settledAt?: number;
  creditTx?: string;
  creditAt?: number | undefined;
  creditApprovedBy?: string | undefined;
}

const BADGES: Record<PaymentStatus, string> = {
  ...SETTLED_BADGES,
  Received: `<span class="badge ok">${icon('down')}Received</span>`,
  Delayed: `<span class="badge warn">${icon('alert')}Delayed</span>`,
  Unmatched: `<a class="badge warn" href="#unmatched" data-go="unmatched">Unmatched${icon('chev')}</a>`,
  'In transit': `<span class="badge">${icon('clock')}In transit</span>`,
};

export const statusBadge = ({ status, refundSent }: Pick<PaymentRow, 'status' | 'refundSent'>, out = false): string =>
  status === 'Refunded' && (out || refundSent) ? REFUND_SENT : BADGES[status];

const OPEN: ReadonlySet<PaymentStatus> = new Set(['In transit', 'Delayed']);
export const arrivedRows = (rows: readonly PaymentRow[]): PaymentRow[] => rows.filter((row) => !OPEN.has(row.status));

const unrecordedDeposit = (item: DeskItem): boolean =>
  item.status !== 'paid' && item.deposit.chain?.cctp === undefined && namedId(item.deposit) === null;

function matchedBy(item: DeskItem & { status: 'paid' }, customers: readonly Customer[]): string {
  const id = String(item.customerId);
  const { memo } = item.deposit;
  if (item.via.includes('deposit address')) return `Matched by customer ID ${id} in the deposit address.`;
  if (item.via === 'muxed') return `Matched by customer ID ${id} in the Stellar address.`;
  if (item.via !== 'memo') return `Matched by customer ID ${id} written in the payment.`;
  const invoice = customers.flatMap((c) => c.openInvoices).find((i) => i.reference === memo?.value);
  return invoice === undefined
    ? `Matched by customer ID ${id} in the memo.`
    : `Matched by invoice ${invoice.reference} in the memo.`;
}

function arrived(item: DeskItem, customers: readonly Customer[], treasury: Treasury): PaymentRow[] {
  if (item.status === 'own') return [];
  const { deposit } = item;
  const sourceTx = burnTxOf(item);
  const base = {
    amount: deposit.amount,
    sender: displayAddress(deposit.sender),
    domain: deposit.sourceChain,
    time: deposit.ledgerTime,
    stellarTx: deposit.txHash,
    ...(deposit.fee !== undefined && { fee: deposit.fee }),
    ...(sourceTx !== undefined && { sourceTx }),
    ...(deposit.memo && { memo: deposit.memo.value }),
    ...(unrecordedDeposit(item) && { unrecorded: true as const }),
  };
  const paidWhy = item.status === 'paid' ? { why: matchedBy(item, customers) } : {};
  const settled = deposit.chain?.settled;
  const below =
    settled?.kind !== 'payout' && deposit.amount < treasury.minAmount ? { belowMinimum: true as const } : {};
  const out: PaymentRow[] =
    settled?.kind === 'payout'
      ? [
          {
            ...base,
            ...paidWhy,
            amount: settled.amount ?? deposit.amount,
            time: settled.at ?? base.time,
            inAt: base.time,
            ...(settled.at !== undefined && { outAt: settled.at }),
            status: 'Paid out',
            customer: PAYOUT_LABEL,
            refundTx: settled.txHash,
            ...(settled.to !== undefined && { recipient: settled.to }),
          },
        ]
      : [];
  const moved =
    settled === undefined
      ? {}
      : {
          ...(settled.at !== undefined && { outAt: settled.at }),
          refundTx: settled.txHash,
          ...(settled.to !== undefined && { recipient: settled.to }),
        };
  if (item.status === 'paid' && settled?.kind === 'release')
    return [{ ...base, ...paidWhy, ...below, status: 'Released', ...who(item.customerId, customers), ...moved }];
  if (item.status === 'paid') {
    const outcome =
      settled?.kind === 'refund' ? { status: 'Refunded' as const, ...moved } : { status: 'Matched' as const };
    return [...out, { ...base, ...paidWhy, ...below, ...outcome, ...who(item.customerId, customers) }];
  }
  if (settled === undefined)
    return [
      { ...base, ...below, status: 'Unmatched', ...who(namedId(deposit), customers), reason: reasonOf(item, treasury) },
    ];
  if (settled.kind === 'payout') return [...out, { ...base, status: 'Received', customer: RECEIVED_LABEL }];
  const owner = who(settled.customerId ?? namedId(deposit), customers);
  const id = owner.customerId === undefined ? '' : ` to customer ID ${String(owner.customerId)}`;
  const why = `Credited${id} after review.`;
  if (settled.kind === 'credit') {
    return [
      {
        ...base,
        status: 'Matched by hand',
        ...owner,
        ...below,
        why,
        creditTx: settled.txHash,
        ...(settled.at !== undefined && { creditAt: settled.at }),
      },
    ];
  }
  const sent = {
    ...base,
    ...owner,
    ...moved,
    ...below,
    ...(settled.creditTx !== undefined && { why, creditTx: settled.creditTx }),
    ...(settled.creditAt !== undefined && { creditAt: settled.creditAt }),
  };
  return [settled.kind === 'release' ? { ...sent, status: 'Released' } : { ...sent, status: 'Refunded' }];
}

function auditOf(item: DeskItem, customers: readonly Customer[], treasury: Treasury): Audit {
  const settled = item.deposit.chain?.settled;
  const named = namedId(item.deposit);
  const creditedId = settled?.kind === 'credit' || settled?.kind === 'release' ? settled.customerId : undefined;
  const bookedId = item.status === 'paid' ? item.customerId : creditedId;
  const booked = bookedId === undefined ? undefined : who(bookedId, customers);
  const approval = item.status === 'stray' ? item.approval : null;
  // A release after a credit carries the credit's approver, who did not approve the release.
  const signer =
    settled && settled.kind !== 'release' && approval && approvalMatches(settled, approval)
      ? approval.decision.decidedBy
      : undefined;
  const creditTx = settled?.creditTx;
  const approvedBy = creditTx === undefined ? (settled?.approver ?? signer) : signer;
  return {
    ...(named !== null && { namedId: named }),
    ...(bookedId !== undefined && { bookedId: BigInt(bookedId) }),
    ...(booked?.name !== undefined && { bookedName: booked.name }),
    ...(item.status === 'stray' && { reason: reasonOf(item, treasury) }),
    ...(settled !== undefined && {
      decision: settled.kind === 'refund' ? 'Refund' : RESOLUTION[settled.kind],
      settlementTx: settled.txHash,
    }),
    ...(approvedBy !== undefined && { approvedBy }),
    ...(settled?.firstApprover !== undefined && { firstApprover: settled.firstApprover }),
    ...(settled?.postQuantum === true && { postQuantum: true as const }),
    ...(creditTx !== undefined && { creditTx, creditAt: settled?.creditAt, creditApprovedBy: settled?.approver }),
    ...(settled?.at !== undefined && { settledAt: settled.at }),
  };
}

const landedRows = (
  items: readonly DeskItem[],
  customers: readonly Customer[],
  treasury: Treasury,
  now: number,
  legs: ReadonlyMap<string, RefundLeg>,
): PaymentRow[] =>
  items.flatMap((item) => {
    const audit = auditOf(item, customers, treasury);
    const key = `${item.deposit.txHash}-${item.deposit.chain?.eventId ?? ''}`;
    return arrived(item, customers, treasury).map((row): PaymentRow => {
      const marked = { ...row, key, audit };
      return marked.status === 'Refunded' &&
        refundState(legs.get(marked.stellarTx ?? ''), marked.outAt, now) === 'Refund sent'
        ? { ...marked, refundSent: true }
        : marked;
    });
  });

export const SETTLES: ReadonlySet<PaymentRow['status']> = new Set(['Matched', 'Matched by hand', 'Released']);

export function customerInvoices(customer: Customer, rows: readonly PaymentRow[]): ReturnType<typeof matchInvoices> {
  return matchInvoices(
    customer.openInvoices,
    rows
      .filter((row) => row.customerId === customer.id && SETTLES.has(row.status))
      .map(({ amount, fee, domain, memo, time }) => ({ amount, fee, sourceChain: domain, reference: memo, time })),
  );
}

export function paymentRows(
  items: readonly DeskItem[],
  treasury: Treasury,
  customers: readonly Customer[],
  transit: Transit | undefined,
  now: number,
  legs: ReadonlyMap<string, RefundLeg> = new Map(),
): PaymentRow[] {
  const landed = landedRows(
    items.filter((item) => treasury.assets.includes(item.deposit.asset)),
    customers,
    treasury,
    now,
    legs,
  );
  const burns = transit?.burns ?? [];
  const sameAs = (burn: TransitBurn): string => [burn.tx, burn.amount, burn.customerId].join('-');
  const waiting = burns.map((burn, i): PaymentRow => ({
    key: `${sameAs(burn)}-${String(burns.slice(0, i).filter((other) => sameAs(other) === sameAs(burn)).length)}`,
    status: isDelayed(burn, now) ? 'Delayed' : 'In transit',
    amount: burn.amount * BURN_TO_STELLAR,
    domain: burn.domain,
    time: burn.time,
    sourceTx: burn.tx,
    ...who(burn.customerId, customers),
  }));
  const all = [...landed, ...waiting].sort((a, b) => b.time - a.time);
  for (const customer of customers)
    for (const { invoice, time } of customerInvoices(customer, all).settled) {
      const payer = all.find(
        (row) =>
          row.customerId === customer.id && SETTLES.has(row.status) && row.time === time && row.invoice === undefined,
      );
      if (payer) payer.invoice = invoice.reference;
    }
  return all;
}

export interface Totals {
  credited: bigint;
  unmatched: bigint;
  received: bigint;
  paidOut: bigint;
  balance: bigint;
  inflow: bigint;
  other: bigint;
  outgoing: bigint;
  moving: bigint;
  waiting: number;
  delayed: number;
}

const INCOMING: readonly PaymentStatus[] = [
  'Matched',
  'Matched by hand',
  'Unmatched',
  'Refunded',
  'Released',
  'Received',
];

export function totals(rows: readonly PaymentRow[]): Totals {
  const sum = (keep: (row: PaymentRow) => boolean): bigint =>
    rows.filter(keep).reduce((total, row) => total + row.amount, 0n);
  const status =
    (...statuses: PaymentStatus[]) =>
    (row: PaymentRow): boolean =>
      statuses.includes(row.status);
  const credited = sum(status('Matched', 'Matched by hand'));
  const unmatched = sum(status('Unmatched'));
  const received = sum(status('Received'));
  const paidOut = sum(status('Paid out'));
  return {
    credited,
    unmatched,
    received,
    paidOut,
    balance: credited + unmatched + received - paidOut,
    inflow: sum((row) => INCOMING.includes(row.status) && row.unrecorded !== true),
    other: sum((row) => INCOMING.includes(row.status) && row.unrecorded === true),
    outgoing: sum(status('Refunded', 'Released', 'Paid out')),
    moving: sum(status('In transit', 'Delayed')),
    waiting: rows.filter((row) => OPEN.has(row.status)).length,
    delayed: rows.filter((row) => row.status === 'Delayed').length,
  };
}

export const usdc = (units: bigint): string => `${grouped(amountHtml(units))} USDC`;
export const rowAmount = (row: PaymentRow, out: boolean = row.status === 'Paid out'): string =>
  `${out ? '−' : ''}${row.belowMinimum === true ? `${underMinimum(row.amount)} USDC` : usdc(row.amount)}`;
const stellarLink = (tx: string): string =>
  `<a class="mono" href="${STELLAR_EXPLORER}${escapeHtml(tx)}" target="_blank" rel="noreferrer noopener">${escapeHtml(shortId(tx))}</a>`;
export const dateOf = (time: number): string => when({ ledgerTime: time });
export const dayOf = (time: number): string =>
  new Date(time * 1000).toLocaleDateString('en-GB', { timeZone: 'UTC', day: 'numeric', month: 'short' });
export const asOfHtml = (time: number | undefined): string =>
  time === undefined || time <= 0 ? '' : `<span class="asof">As of ${dateOf(time)} UTC</span>`;
const IN_TRANSIT_UNKNOWN = 'Could not read payments in transit. Reload to try again.';

interface Movement {
  row: PaymentRow;
  direction: 'In' | 'Out' | 'Pending';
  at: number;
  tx: string | undefined;
}

function legsOf(row: PaymentRow): Movement[] {
  if (OPEN.has(row.status)) return [{ row, direction: 'Pending', at: row.time, tx: row.stellarTx }];
  if (row.status === 'Paid out') return [{ row, direction: 'Out', at: row.time, tx: row.refundTx }];
  const leaving: Movement[] =
    row.status === 'Refunded' || row.status === 'Released'
      ? [{ row, direction: 'Out', at: row.outAt ?? row.time, tx: row.refundTx }]
      : [];
  return [{ row, direction: 'In', at: row.time, tx: row.stellarTx }, ...leaving];
}

export const detailId = (row: PaymentRow, direction = legsOf(row)[0]?.direction): string =>
  `x-${direction ?? ''}-${row.key ?? row.sourceTx ?? ''}`;

export function movements(rows: readonly PaymentRow[]): Movement[] {
  return rows
    .flatMap((row) => legsOf(row).filter((leg) => row.only === undefined || leg.direction === row.only))
    .toSorted((a, b) => b.at - a.at);
}

const counterpartyOf = ({ row, direction }: Movement): string | undefined => {
  return direction === 'Out' && row.status !== 'Refunded' ? row.recipient : row.sender;
};

export const shownAmount = (row: PaymentRow): string =>
  moneyText(row.amount, row.belowMinimum === true ? row.amount + 1n : 0n);
const amountMatches = (row: PaymentRow, typed: string): boolean => {
  const needle = typed.replaceAll(',', '');
  return needle.includes('.') ? shownAmount(row).includes(needle) : shownAmount(row).split('.')[0] === needle;
};
const searchText = (row: PaymentRow): string =>
  [
    row.customer,
    row.name ?? '',
    shownAmount(row),
    row.memo ?? '',
    row.invoice ?? '',
    chainLabel(row.domain),
    row.sender ?? '',
    row.status,
    row.status === 'Matched by hand' ? 'Credited' : '',
    row.status === 'Refunded' ? 'Refund sent' : '',
  ].join(' ');
const HASH_MIN = 4;

const sourceLink = (row: PaymentRow): string => {
  const chain = row.domain === 'stellar' ? undefined : chainOfDomain(row.domain);
  if (row.sourceTx === undefined || chain === undefined) return '';
  const tx = escapeHtml(row.sourceTx);
  return `<a class="mono" href="${CHAINS[chain].explorer}${tx}" target="_blank" rel="noreferrer noopener">${escapeHtml(shortId(row.sourceTx))}</a>`;
};

const step = (label: string, time: number | undefined, link = '', done = true): string =>
  `<li>${icon(done ? 'check' : 'clock')}<b>${label}</b>` +
  (time === undefined ? '' : `<span class="muted">${dateOf(time)} UTC</span>`) +
  `${link}</li>`;

function timeline(row: PaymentRow): string {
  const open = OPEN.has(row.status);
  const steps =
    row.domain === 'stellar'
      ? []
      : [step(`Sent from ${chainLabel(row.domain)}`, open ? row.time : undefined, sourceLink(row))];
  steps.push(
    open
      ? step('Not yet on Stellar', undefined, '', false)
      : step(
          'Received on Stellar',
          row.inAt ?? row.time,
          row.stellarTx === undefined ? '' : stellarLink(row.stellarTx),
        ),
  );
  if (row.creditTx !== undefined) steps.push(step('Matched by hand', row.creditAt, stellarLink(row.creditTx)));
  else if ((row.status === 'Matched' || row.status === 'Released') && row.why?.startsWith('Matched') === true)
    steps.push(step('Matched', undefined));
  if (row.refundTx !== undefined) {
    const label = row.status === 'Paid out' ? 'Payout' : row.status === 'Released' ? 'Release payout' : 'Refund payout';
    steps.push(step(label, row.outAt, stellarLink(row.refundTx)));
  }
  return `<ol class="tline">${steps.join('')}</ol>`;
}

const reasonLine = ({ why, reason }: PaymentRow): string => {
  const text = why ?? (reason === undefined ? undefined : `Not matched. ${reason.replace(/\.$/, '')}.`);
  return text === undefined ? '' : `<p class="matchwhy">${escapeHtml(text)}</p>`;
};

const REFERENCE_MAX = 28;
const shortReference = (memo: string): string => (memo.length > REFERENCE_MAX ? shortId(memo) : memo);

// A payment keeps this mark from the burn to the arrival, though its id changes.
const fromMark = ({ row, direction }: Movement): string =>
  direction === 'Out' || row.sourceTx === undefined
    ? ''
    : ` data-from="${escapeHtml(`${row.sourceTx}-${String(row.amount)}`)}"`;

const unbroken = (text: string): string => text.replaceAll(' ', '&nbsp;');

function paymentRow(move: Movement, referenced: boolean): string {
  const { row, direction, at } = move;
  const id = escapeHtml(detailId(row, direction));
  const out = direction === 'Out';
  const network = chainLabel(row.domain);
  const search = searchText(row);
  const exact = exactIfRounded(row.amount, shownAmount(row));
  const exactLine = exact === undefined ? '' : `<dt>Exact amount</dt><dd>${grouped(exact)} USDC</dd>`;
  const party = counterpartyOf(move);
  const paidTo =
    out && row.recipient !== undefined ? `<dt>Paid to</dt><dd class="mono">${escapeHtml(row.recipient)}</dd>` : '';
  const senderLabel =
    row.status === 'Paid out'
      ? 'Funded by'
      : out && row.status === 'Refunded' && row.recipient === undefined
        ? 'Refunded to'
        : 'Sender';
  const sender =
    row.sender === undefined ? '' : `<dt>${senderLabel}</dt><dd class="mono">${escapeHtml(row.sender)}</dd>`;
  const stamp = dateOf(at);
  const shownParty =
    party === undefined
      ? 'Not recorded'
      : party === row.customer
        ? escapeHtml(party)
        : `<span class="mono">${escapeHtml(shortId(party))}</span>`;
  const reference = row.memo === undefined ? undefined : escapeHtml(shortReference(row.memo));
  const fullReference = row.memo === undefined ? '' : escapeHtml(row.memo);
  const referenceLine = fullReference === '' ? '' : `<dt>Reference</dt><dd class="mono">${fullReference}</dd>`;
  const referenceTitle = reference === fullReference ? '' : ` title="${fullReference}"`;
  return (
    `<tr${out ? ' class="out"' : ''} data-search="${escapeHtml(search)}"><td>` +
    `<button class="xb" type="button" aria-expanded="false" aria-controls="${id}"${fromMark(move)}>${icon('chev')}<span class="num">` +
    `${rowAmount(row, out)}</span></button><div class="show-sm muted sm">${unbroken(`${stamp},`)} ${unbroken(network)}${reference === undefined ? '' : `, ${reference}`}</div>` +
    `</td><td>${statusBadge(row, out)}</td><td>${customerCell(row).replace(/ID \d+/, '<span class="num">$&</span>')}</td>${referenced ? `<td class="hide-sm"${reference === undefined ? '' : referenceTitle}>${reference ?? '—'}</td>` : ''}` +
    `<td class="hide-sm">${shownParty}</td><td class="hide-sm">${network}</td><td class="hide-sm muted">${stamp}</td>` +
    `</tr><tr class="ex" id="${id}" hidden><td colspan="${referenced ? '7' : '6'}">${reasonLine(row)}${timeline(row)}` +
    (exactLine === '' && paidTo === '' && sender === '' && referenceLine === ''
      ? ''
      : `<dl class="kv">${exactLine}${referenceLine}${paidTo}${sender}</dl>`) +
    `</td></tr>`
  );
}

const PAGE_SIZE = 10;
const STATUSES: readonly PaymentStatus[] = [
  'Matched',
  'Matched by hand',
  'Unmatched',
  'In transit',
  'Delayed',
  'Refunded',
  'Released',
  'Paid out',
  'Received',
];
const NETWORKS: readonly SourceChain[] = [...Object.values(CHAINS).map((chain) => chain.domain), 'stellar'];

const paymentFacets: readonly Facet<PaymentRow>[] = [
  dateFacet((row) => row.time),
  amountFacet((row) => row.amount),
  {
    id: 'status',
    label: 'Status',
    options: STATUSES.map((status) => [status, status === 'Refunded' ? 'Refunds' : status]),
    matches: (row, value) => row.status === value || (value === 'Matched' && row.status === 'Matched by hand'),
  },
  {
    id: 'network',
    label: 'Network',
    options: NETWORKS.map((domain) => [String(domain), chainLabel(domain)]),
    matches: (row, value) => String(row.domain) === value,
  },
];

export interface PaymentsState {
  readonly picks: Picks;
  query: string;
  elsewhere?: boolean;
  page: number;
  saved?: number | undefined;
}

export const freshPayments: PaymentsState = { picks: {}, query: '', page: 0 };

export const filterPayments = (
  rows: readonly PaymentRow[],
  { picks, query }: PaymentsState,
  now: number,
): PaymentRow[] => {
  const needle = query.trim().toLowerCase();
  const id = idQuery(needle);
  const own = (row: PaymentRow): boolean =>
    id === undefined
      ? searchText(row).toLowerCase().includes(needle)
      : row.customer.split(' ').at(-1) === id || String(row.audit?.namedId) === id;
  const match = (row: PaymentRow): boolean =>
    own(row) ||
    amountMatches(row, needle) ||
    row.memo?.toLowerCase() === needle ||
    (needle.length >= HASH_MIN &&
      [row.stellarTx, row.refundTx, row.sourceTx, row.memo].some((t) => t?.toLowerCase().includes(needle) === true));
  const inPicks = (row: PaymentRow): PaymentRow[] => {
    const legs = legsOf(row);
    const kept = legs.filter((leg) => applyFacets([{ ...row, time: leg.at }], paymentFacets, picks, now).length > 0);
    const [first] = kept;
    if (first === undefined) return [];
    return [kept.length === legs.length ? row : { ...row, only: first.direction }];
  };
  return rows.flatMap(inPicks).filter(match);
};

const narrowed = ({ picks, query }: PaymentsState): boolean =>
  query.trim() !== '' || Object.values(picks).some((value) => value !== '');

const exportable = (moves: readonly Movement[]): Movement[] => moves.filter((move) => move.direction !== 'Pending');

export function exportButton(
  rows: readonly PaymentRow[],
  state: PaymentsState,
  now: number,
): { label: string; disabled: boolean } {
  const count = exportable(movements(filterPayments(rows, state, now))).length;
  return { label: `Export ${String(count)} ${count === 1 ? 'row' : 'rows'}`, disabled: count === 0 };
}

const isoTime = (time: number): string => new Date(time * 1000).toISOString();

interface ExtraColumns {
  head: readonly string[];
  cells: (row: PaymentRow) => readonly string[];
}

export function paymentsCsv(rows: readonly PaymentRow[], more?: ExtraColumns): string {
  // An export with extra columns names each asset in one of them.
  const unit = more === undefined ? ' (USDC)' : '';
  const head = [
    `Amount${unit}`,
    `Exact amount${unit}`,
    'Movement',
    'Status',
    'Customer',
    'Counterparty',
    'Network',
    'Date (ISO 8601, UTC)',
    'Stellar transaction',
    'Source transaction',
    'Sender',
    'Reference',
    'Customer ID first named',
    'Credited to customer ID',
    'Credited to customer name',
    'Unmatched reason',
    'Decision',
    'Approved by',
    'Settlement transaction',
    'Settlement date (ISO 8601, UTC)',
    'Credit transaction',
    'Credit date (ISO 8601, UTC)',
    'Credit approved by',
  ];
  const tail = ['Gross sent (USDC)', 'CCTP fee (USDC)'];
  const shown = (row: PaymentRow): string =>
    row.belowMinimum === true ? underMinimum(row.amount) : moneyText(row.amount, 0n);
  const lines = exportable(movements(rows)).map((move) => {
    const sign = move.direction === 'Out' ? '-' : '';
    const { row } = move;
    const audit = row.audit ?? {};
    const credited = audit.creditTx !== undefined;
    return [
      `${sign}${shown(row)}`,
      `${sign}${formatExact(row.amount)}`,
      move.direction,
      row.status === 'Refunded' && (move.direction === 'Out' || row.refundSent) ? 'Refund sent' : row.status,
      row.customer,
      counterpartyOf(move) ?? '',
      chainLabel(row.domain),
      isoTime(move.at),
      move.tx ?? '',
      row.sourceTx ?? '',
      row.sender ?? '',
      row.memo ?? '',
      String(audit.namedId ?? ''),
      String(audit.bookedId ?? ''),
      audit.bookedName ?? '',
      audit.reason ?? '',
      audit.decision ?? '',
      credited ? (audit.approvedBy ?? '') : signedBy(audit.firstApprover, audit.postQuantum, audit.approvedBy),
      audit.settlementTx ?? '',
      audit.settledAt === undefined ? '' : isoTime(audit.settledAt),
      audit.creditTx ?? '',
      audit.creditAt === undefined ? '' : isoTime(audit.creditAt),
      credited ? signedBy(audit.firstApprover, audit.postQuantum, audit.creditApprovedBy) : '',
      ...(more?.cells(row) ?? []),
      ...(move.direction === 'In' && row.fee !== undefined
        ? [formatExact(row.amount + row.fee), formatExact(row.fee)]
        : ['', '']),
    ];
  });
  return csvText([...head, ...(more?.head ?? []), ...tail], lines);
}

export function resolvedCsv(
  done: readonly StrayItem[],
  treasury: Treasury,
  customers: readonly Customer[],
  approvers: readonly Approver[],
  earlier: readonly DeskItem[],
  now: number,
  legs: ReadonlyMap<string, RefundLeg> = new Map(),
): string {
  const items = new Map(done.map((item) => [item.deposit.txHash, item]));
  const nameOf = (key: string | undefined): string => approvers.find((a) => a.publicKey === key)?.name ?? '';
  const namesOf = (...keys: (string | undefined)[]): string => keys.map(nameOf).filter(Boolean).join(' and ');
  return paymentsCsv(landedRows(done, customers, treasury, now, legs), {
    head: [
      'Asset',
      'Arrival date (ISO 8601, UTC)',
      'Arrival transaction',
      'Likely owner',
      'Evidence',
      'Approver name',
      'Credit approver name',
    ],
    cells: (row) => {
      const item = items.get(row.stellarTx ?? '');
      if (item === undefined) return [];
      const { creditTx, firstApprover, approvedBy, creditApprovedBy } = row.audit ?? {};
      const credited = creditTx !== undefined;
      return [
        unitOf(item, treasury),
        isoTime(item.deposit.ledgerTime),
        item.deposit.txHash,
        ...ownersOf(item, earlier, customers),
        namesOf(credited ? undefined : firstApprover, approvedBy),
        namesOf(credited ? firstApprover : undefined, creditApprovedBy),
      ];
    },
  });
}

const toCent = (units: bigint): bigint => ((units + 50_000n) / 100_000n) * 100_000n;

export function statementHtml(t: Totals): string {
  const terms = [
    { op: '', label: 'Matched', sign: 1n, exact: t.credited },
    { op: '+', label: 'Unmatched', sign: 1n, exact: t.unmatched },
    ...(t.received > 0n ? [{ op: '+', label: 'Received', sign: 1n, exact: t.received }] : []),
    ...(t.paidOut > 0n ? [{ op: '−', label: 'Paid out', sign: -1n, exact: t.paidOut }] : []),
  ].map((term) => ({ ...term, shown: toCent(term.exact) }));
  // The printed line has to add up, so the largest term takes the rounding difference.
  const [largest] = terms.toSorted((x, y) => Number(y.exact - x.exact));
  const off = toCent(t.balance) - terms.reduce((sum, term) => sum + term.sign * term.shown, 0n);
  if (largest) largest.shown += largest.sign * off;
  const tiny = [t.balance, ...terms.map((term) => term.exact)].some((v) => v !== 0n && v > -50_000n && v < 50_000n);
  const line = (op: string, label: string, shown: bigint, exact: bigint): string =>
    `<div${op === '' ? '' : ` data-op="${op}"`}><dt>${label}</dt><dd class="num">${grouped(tiny ? formatUsdc(exact) : amountHtml(shown, exact))} USDC</dd></div>`;
  return (
    `<div role="group" aria-label="Reconciliation"><dl class="stmt">` +
    terms.map(({ op, label, shown, exact }) => line(op, label, shown, exact)).join('') +
    `${line('=', 'Balance', toCent(t.balance), t.balance)}</dl></div>`
  );
}

const leftOut = (waiting: number): string => `${String(waiting)} still in transit, not exported.`;

const resultCount = (count: number): string => `${String(count)} ${count === 1 ? 'result' : 'results'}`;

export function filterLine(rows: readonly PaymentRow[], state: PaymentsState, now: number): string {
  const { length } = movements(filterPayments(rows, state, now));
  return length === 0 ? 'No payments match' : resultCount(length);
}

function resultLine(moves: readonly Movement[]): string {
  const sum = (direction: Movement['direction']): bigint =>
    moves.filter((move) => move.direction === direction).reduce((total, move) => total + move.row.amount, 0n);
  const [into, out] = [sum('In'), sum('Out')];
  const parts = [into > 0n ? `${usdc(into)} in` : '', out > 0n ? `${usdc(out)} out` : ''].filter((p) => p !== '');
  const count = resultCount(moves.length);
  const waiting = moves.length - exportable(moves).length;
  const left = waiting === 0 ? '' : ` ${leftOut(waiting)}`;
  return `<p class="recon">${count}${parts.length === 0 ? '' : `: ${parts.join(', ')}`}.${left}</p>`;
}

export function paymentsHtml(
  rows: readonly PaymentRow[],
  state: PaymentsState = freshPayments,
  now: number = Math.floor(Date.now() / 1000),
): string {
  const searching = narrowed(state);
  const unknown =
    state.saved === undefined ? '' : `<p class="recon">${asOfHtml(state.saved)} ${IN_TRANSIT_UNKNOWN}</p>`;
  const recon = `${searching && rows.length > 0 ? '' : statementHtml(totals(rows))}${unknown}`;
  if (rows.length === 0)
    return `${recon}<div class="tbl"><div class="empty">${icon('card')}<b>No payments yet</b></div></div>`;
  const matches = filterPayments(rows, state, now);
  const shownMoves = movements(matches);
  const pages = Math.max(1, Math.ceil(shownMoves.length / PAGE_SIZE));
  state.page = Math.min(state.page, pages - 1);
  const { page } = state;
  const first = page * PAGE_SIZE;
  const shown = shownMoves.slice(first, first + PAGE_SIZE);
  const chips = `${searchChipHtml(state.query)}${chipsHtml(paymentFacets, state.picks)}`;
  const referenced = rows.some((row) => row.memo !== undefined);
  const asked = state.query.trim();
  const lookUp =
    isTxHash(asked) || isStellarHash(asked)
      ? `<a class="btn" href="deposit.html?tx=${asked}">Look it up in Find a deposit</a>`
      : '';
  const table =
    shown.length === 0
      ? `<div class="empty">` +
        (state.query.trim() === ''
          ? '<b>No payments match</b><span>Clear a filter above to see more.</span>'
          : `<b>No payments match "${escapeHtml(state.query.trim())}"</b>` +
            `<span>${
              state.elsewhere === true
                ? 'The search box lists other results for this. Pick one there.'
                : 'Search by customer, amount, reference, invoice, network, sender or transaction.'
            }</span>` +
            `${lookUp}<button class="btn" type="button" data-clear-search>Clear search</button>`) +
        `</div>`
      : `<table><thead><tr><th>Amount</th><th>Status</th><th>Customer</th>${referenced ? '<th class="hide-sm">Reference</th>' : ''}` +
        `<th class="hide-sm">Counterparty</th><th class="hide-sm">Network</th><th class="hide-sm">Date (UTC)</th></tr>` +
        `</thead><tbody>${shown.map((move) => paymentRow(move, referenced)).join('')}</tbody></table>`;
  const range = shownMoves.length === 0 ? '0' : `${String(first + 1)}-${String(first + shown.length)}`;
  const pager =
    shownMoves.length === 0
      ? ''
      : `<div class="pg"><span>Showing ${range} of ${String(shownMoves.length)}</span><span class="acts">` +
        `<button class="btn" type="button" data-ppage="-1"${page === 0 ? ' disabled' : ''}>Previous</button>` +
        `<button class="btn" type="button" data-ppage="1"${page >= pages - 1 ? ' disabled' : ''}>Next</button></span>` +
        `</div>`;
  const waiting = shownMoves.length - exportable(shownMoves).length;
  const unsent = waiting === 0 ? '' : `<p class="recon">${leftOut(waiting)}</p>`;
  const summary = searching && shownMoves.length > 0 ? resultLine(shownMoves) : unsent;
  return `${recon}${chips}${summary}<div class="tbl">${table}${pager}</div>`;
}
