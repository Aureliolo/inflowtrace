import { StrKey } from '@stellar/stellar-sdk/base';
import { escapeHtml } from '../desk/html.ts';
import { check } from '../memos/check.ts';
import {
  BeforeHistory,
  horizon,
  NETWORKS,
  type GetFetch,
  type HorizonIo,
  type Network,
  type Payment,
  type Unchecked,
} from '../memos/horizon.ts';
import { notCheckedText } from '../memos/not-checked.ts';
import { oddMemos, STROOP } from '../memos/odd.ts';
import { historyOf, printable, type Owner } from '../memos/owner.ts';
import { historiesBySender, ownerFrom, readSender, type SenderRead } from '../memos/rows.ts';
import {
  fieldsOf,
  headingOf,
  MAINNET_NEXT,
  passLines,
  questionOf,
  unsignedOf,
  type SendBack,
} from '../memos/send-back.ts';
import { STEADY_FROM } from '../recovery/steady.ts';
import { UNIT } from '../recovery/usdc.ts';
import { badge } from './badges.ts';
import { icon } from './icons.ts';
import { oddList, type OddList } from './odd-memos.ts';
import { dateOf, dayOf } from './payments.ts';
import { offerCardHtml } from './refund-offer-model.ts';
import { copyHtml, rowsSkeletonHtml, shortId } from './shared.ts';

export const EXAMPLES = [
  ['Coinbase', 'GDQP2KPQGKIHYJGXNUIYOMHARUARCA7DJT5FO2FFOOKY3B2WSQHG4W37'],
  ['Bitpanda', 'GABRNO3RCFT5VS3JZ5K6A5PBVI47BKKNO6SH3XFQQHIPCW5AWIU3F4SL'],
  ['Gate.io', 'GBC6NRTTQLRCABQHIR5J4R4YDJWFWRAO4ZRQIM2SVI5GSIZ2HZ42RINW'],
  ['Kraken', 'GA5XIGA5C7QTPTWXQHY6MCJRMTRZDOSHR6EFIBNDQTCQHG262N4GGKTM'],
] as const;

export const DEMO_ACCOUNT = 'GBOZ72DK4DV642KVXCCOBAMUVGF4KRMEMVHNPQ7BRHXDHMDHDQLG4N2E';

const nameFor = (account: string): string =>
  account === DEMO_ACCOUNT ? 'the Testnet demo' : (EXAMPLES.find(([, id]) => id === account)?.[0] ?? shortId(account));

export const networkOf = (account: string): Network => (account === DEMO_ACCOUNT ? NETWORKS.testnet : NETWORKS.public);

const DAY_MS = 86_400_000;
const WEEK_DAYS = 7;
const DEMO_DAYS = 90;
const HIDDEN_DAYS = 3;
const ENOUGH_DAYS = 4;
const MAX_PAGES = 20;
const MAX_SENDER_REQUESTS = 200;
export const PACE = { paceMs: 300, waitsMs: [2000] };
const EXPERT = 'https://stellar.expert/explorer';
const REAL_DEPOSITS = 'https://github.com/Aureliolo/inflowtrace/blob/main/docs/real-deposits.md';
const TYPO_COMMAND = 'https://github.com/Aureliolo/inflowtrace/blob/main/docs/reference.md#memos-that-do-not-fit';
const TYPO_PAYMENTS = [
  ['13 Dec, 06:14', '0.30 USDC, memo 399245431', 'fad696a6e128cbcc9737f861acd2275a2afc597ab95b96e2cf735e65897394d1'],
  [
    '13 Dec, 06:26',
    '20.14 USDC, memo 3992454321, one digit too many',
    '20654beaae4e3592fa8c5fa86c5f89e734ab24c34c1fb0f752e9140b46a00e54',
  ],
  [
    '14 Dec, 17:01',
    '19.14 USDC came back, 1 USDC less',
    '7f0210362e79eb29421e775b8cef7e977bbe36c7fd9e60834a29b3b2e6686e28',
  ],
] as const;

export interface MemoRead {
  readonly account?: string;
  readonly network: Network;
  readonly phase: 'reading' | 'checking' | 'done' | 'invalid' | 'missing' | 'unreadable' | 'busy' | 'offline';
  readonly now: number;
  readonly deposits: readonly Payment[];
  readonly left?: readonly Unchecked[];
  readonly historyStart?: string | undefined;
  readonly owners: ReadonlyMap<bigint, Owner | 'failed'>;
  readonly oddSent?: ReadonlyMap<bigint, SenderRead>;
  readonly oldestAt?: string;
  readonly capped: boolean;
  readonly limited?: boolean;
  readonly unreached?: boolean;
  readonly checking?: readonly [number, number];
}

const iso = (time: number): string => `${new Date(time).toISOString().slice(0, 19)}Z`;
const daysOf = ({ network }: MemoRead): number => (network === NETWORKS.testnet ? DEMO_DAYS : WEEK_DAYS);
const nameOf = ({ network }: MemoRead): string => (network === NETWORKS.testnet ? 'testnet' : 'mainnet');
const sinceOf = (read: MemoRead): string => {
  const window = iso(read.now - daysOf(read) * DAY_MS);
  const { historyStart = window } = read;
  return historyStart > window ? historyStart : window;
};
const cutByHistory = (read: MemoRead): boolean => read.historyStart === sinceOf(read);
const backTo = (read: MemoRead): string => {
  const since = sinceOf(read);
  if (!read.capped && (read.phase === 'checking' || read.phase === 'done')) return since;
  const oldest = read.oldestAt ?? since;
  return oldest > since ? oldest : since;
};

const noMemo = ({ deposits }: MemoRead): Payment[] =>
  deposits.filter((deposit) => deposit.memo === null).toSorted((a, b) => Number(b.token - a.token));

function withLater(found: Owner, week: ReadonlySet<string> = new Set()): Owner {
  const another = [...week].some((memo) => memo !== found.owner);
  const { earlier, withoutMemo = 0 } = found;
  return found.owner !== undefined && another ? { answer: 'shared', earlier, memos: 2, withoutMemo } : found;
}

export async function readMemos(
  account: string,
  io: HorizonIo,
  current: () => boolean,
  show: (read: MemoRead) => void,
  network: Network = NETWORKS.public,
): Promise<MemoRead> {
  const owners = new Map<bigint, Owner | 'failed'>();
  let read: MemoRead = {
    account,
    network,
    phase: 'reading',
    now: io.now().getTime(),
    deposits: [],
    owners,
    capped: false,
  };
  const update = (change: Partial<MemoRead>): MemoRead => {
    read = { ...read, ...change };
    if (current()) show(read);
    return read;
  };
  if (!StrKey.isValidEd25519PublicKey(account)) return update({ phase: 'invalid' });
  let status = 0;
  let requests = 0;
  // A RangeError is not retried by the reader, so a run that was replaced stops at once.
  const fetch: GetFetch = async (url, init) => {
    if (!current()) throw new RangeError('This read was replaced.');
    status = 0;
    requests += 1;
    const response = await io.fetch(url, init);
    status = response.status;
    return response;
  };
  const ledger = horizon(network, { ...io, fetch, say: () => undefined }, PACE);
  update({});
  let since: string;
  let pages = 0;
  let opened: boolean;
  try {
    read = { ...read, historyStart: await ledger.historyStart() };
    since = sinceOf(read);
    const all = await ledger.deposits(account, account, {
      cursor: undefined,
      since,
      maxPages: MAX_PAGES,
      onPage: (payments, oldestAt, left) => {
        pages += 1;
        update({
          deposits: [...read.deposits, ...payments],
          left: [...(read.left ?? []), ...left],
          ...(oldestAt !== undefined && { oldestAt }),
          capped: pages === MAX_PAGES && oldestAt !== undefined && oldestAt >= since,
        });
      },
    });
    if (all === undefined) return update({ phase: 'missing' });
    ({ opened } = all);
  } catch (error) {
    if (error instanceof BeforeHistory) return update({ phase: 'unreadable', historyStart: error.from });
    return update({ phase: status === 429 || status >= 500 ? 'busy' : 'offline', left: [] });
  }
  const week = read.deposits.toSorted((a, b) => Number(a.token - b.token));
  const senders = historiesBySender(week);
  const desk = historyOf(week);
  const asked: Payment[] = [];
  for (const deposit of noMemo(read)) {
    const memos = senders.get(deposit.sender)?.memos.size ?? 0;
    if (memos >= 2) {
      const before = week.filter(
        (d) => d.sender === deposit.sender && d.token < deposit.token && d.hash !== deposit.hash,
      );
      owners.set(deposit.token, { answer: 'shared', earlier: 0, memos, withoutMemo: historyOf(before).bare.size });
    } else asked.push(deposit);
  }
  update({ phase: 'checking', ...(opened && { capped: false }) });
  // Asked newest first, so a whole history also answers for the sender's older deposits.
  const whole = new Map<string, SenderRead>();
  const budget = requests + MAX_SENDER_REQUESTS;
  for (const [i, deposit] of asked.entries()) {
    if (!current()) return read;
    const known = whole.has(deposit.sender);
    if (!known && requests >= budget) {
      owners.set(deposit.token, 'failed');
      read = { ...read, limited: true };
      continue;
    }
    // Only a request gives the page a turn to paint, so a redraw without one just blocks it.
    if (!known) update({ checking: [i + 1, asked.length] });
    try {
      const sent = known ? whole.get(deposit.sender) : await readSender(ledger, account, deposit);
      if (sent === undefined || sent.opened) whole.set(deposit.sender, sent);
      owners.set(
        deposit.token,
        withLater(ownerFrom(sent, since, week, deposit, desk), senders.get(deposit.sender)?.memos),
      );
    } catch {
      if (status === 429) return update({ phase: 'busy' });
      owners.set(deposit.token, 'failed');
      read = { ...read, unreached: true };
    }
  }
  const oddSent = new Map<bigint, SenderRead>();
  for (const { deposit, digits } of oddMemos(week) ?? []) {
    if (!current()) return read;
    if (!digits) continue;
    if (requests >= budget) {
      read = { ...read, limited: true };
      continue;
    }
    try {
      oddSent.set(deposit.token, await readSender(ledger, account, deposit, STROOP));
    } catch {
      read = { ...read, unreached: true };
      if (status === 429) break;
    }
  }
  return update({ phase: 'done', oddSent });
}

const count = (n: number): string => n.toLocaleString('en-GB');
const plural = (n: number, word: string): string => `${count(n)} ${word}${n === 1 ? '' : 's'}`;
const money = (units: bigint): string =>
  (Number(units) / Number(UNIT)).toLocaleString('en-GB', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const day = (time: string): string =>
  new Date(time).toLocaleDateString('en-GB', { timeZone: 'UTC', day: 'numeric', month: 'short', year: 'numeric' });
const stamp = (time: string): string => `${day(time)}, ${time.slice(11, 16)} UTC`;
const shortDay = (time: string): string => dayOf(Date.parse(time) / 1000);
const periodOf = (read: MemoRead): string =>
  read.capped || cutByHistory(read) ? `since ${shortDay(backTo(read))}` : `in the last ${String(daysOf(read))} days`;

const readingText = (read: MemoRead): string => `Reading the last ${String(daysOf(read))} days.`;

export function statusText(read: MemoRead): string {
  if (read.phase === 'reading') {
    const back = read.oldestAt === undefined ? '' : ` Back to ${stamp(backTo(read))}.`;
    return `${readingText(read)}${back}`;
  }
  if (read.phase === 'checking') {
    const [at, of] = read.checking ?? [];
    return at === undefined ? 'Checking senders.' : `Checking deposit ${String(at)} of ${String(of)}.`;
  }
  return read.phase === 'done'
    ? `Done. ${plural(read.deposits.length, 'deposit')} read, back to ${stamp(backTo(read))}.`
    : '';
}

export const saidText = (read: MemoRead): string => (read.phase === 'reading' ? readingText(read) : statusText(read));

const failed = ({ phase }: MemoRead): boolean => phase === 'busy' || phase === 'offline';

function ownerLine(rows: readonly (Owner | 'failed' | undefined)[], read: MemoRead): string {
  const of = (answer: Owner['answer']): number =>
    rows.filter((row) => row !== 'failed' && row?.answer === answer).length;
  const [likely, possible, shared] = [of('likely'), of('possible'), of('shared')];
  const [unnamed, unknown] = [of('unnamed'), of('unknown')];
  const named = [likely > 0 ? `${count(likely)} likely` : '', possible > 0 ? `${count(possible)} possible` : '']
    .filter(Boolean)
    .join(', ');
  const pending = rows.filter((row) => row === undefined).length;
  const unchecked = rows.filter((row) => row === 'failed').length + (failed(read) ? pending : 0);
  const from = (n: number, kind: string): string =>
    n === 0
      ? ''
      : `${count(n)} from ${n === 1 ? `${kind === 'unknown' ? 'an' : 'a'} ${kind} sender` : `${kind} senders`}`;
  const parts = [
    from(shared, 'shared'),
    from(unknown, 'unknown'),
    unnamed > 0 ? `${count(unnamed)} with no owner named` : '',
    unchecked > 0 ? `${count(unchecked)} not checked` : '',
    !failed(read) && pending > 0 ? `${count(pending)} still to check` : '',
  ].filter(Boolean);
  const total = likely + possible;
  const owners = named === '' ? '' : `${named} owner${total === 1 ? '' : 's'}.`;
  return [owners, parts.length === 0 ? '' : `${parts.join(', ')}.`].filter(Boolean).join(' ');
}

const BACKGROUND_CHECKS = 8;

export const newestRows = (read: MemoRead): Payment[] => noMemo(read).slice(0, BACKGROUND_CHECKS);

export interface Checked {
  readonly result: SendBack;
  readonly at: Date;
}

export interface RefundRun {
  readonly checks: ReadonlyMap<bigint, Checked>;
  readonly running: boolean;
}

const NO_RUN: RefundRun = { checks: new Map(), running: false };

function refundCount(rows: readonly Payment[], checks: RefundRun['checks']): [number, number] {
  const results = rows.flatMap((row) => checks.get(row.token)?.result ?? []);
  return [results.filter((result) => panelHeading(result) !== 'No sign against a refund').length, results.length];
}

export function refundSaid(read: MemoRead, checks: RefundRun['checks']): string {
  const [refused, checked] = refundCount(noMemo(read), checks);
  return checked === 0 ? '' : `Refund check done. ${count(refused)} of ${count(checked)} not clear to refund.`;
}

function refundCell(read: MemoRead, rows: readonly Payment[], { checks, running }: RefundRun): string {
  const owners = ownerLine(
    rows.map((row) => read.owners.get(row.token)),
    read,
  );
  const [refused, checked] = refundCount(rows, checks);
  if (running || read.phase === 'reading' || read.phase === 'checking') return cell('Refund check', 'Checking', owners);
  if (rows.length === 0) return cell('Refund check', '0 <small>to check</small>', owners);
  if (checked === 0) return cell('Refund check', 'Not checked', owners);
  const newest = rows.slice(0, checked).every((row) => checks.has(row.token)) ? ' newest' : '';
  const part = checked < rows.length ? `${count(checked)}${newest} checked.` : '';
  return cell(
    'Refund check',
    `${count(refused)} of ${count(checked)} <small>not clear to refund</small>`,
    [owners, part].filter(Boolean).join(' '),
  );
}

const cell = (label: string, value: string, caption: string): string =>
  `<section class="cell"><div class="kpi-h">${label}</div><div class="kpi-v">${value}</div>` +
  `<div class="kpi-c">${caption}</div></section>`;

const outside = (href: string, text: string): string =>
  `<a href="${href}" target="_blank" rel="noreferrer noopener">${text}</a>`;

const testedCell = (): string =>
  cell(
    'Tested on 10,148 deposits',
    '657 of 665 <small>likely owners right</small>',
    'A separate test of owner naming, 20 to 22 December. Possible owners 422 of 518. ' +
      'One rule was added after seeing these results. ' +
      `Without it, possible owners were 422 of 570. ${outside(REAL_DEPOSITS, 'How we tested')}`,
  );

const periodLabel = (read: MemoRead): string => {
  const on = read.account === undefined ? '' : ` on ${nameFor(read.account)}`;
  return read.capped || cutByHistory(read)
    ? `No memo${on}, since ${shortDay(backTo(read))}`
    : `No memo${on}, last ${String(daysOf(read))} days`;
};

export function stripHtml(read: MemoRead, run: RefundRun = NO_RUN): string {
  const unfinished = read.phase === 'reading' || read.phase === 'checking';
  if (unfinished && noMemo(read).length === 0) {
    const skeleton = '<div class="skel"></div>';
    return `<div class="strip">${cell(periodLabel(read), skeleton, '')}${cell('Refund check', skeleton, '')}${testedCell()}</div>`;
  }
  if (read.deposits.length === 0) return `<div class="strip">${testedCell()}</div>`;
  const rows = noMemo(read);
  const sum = (asset: Payment['asset']): string =>
    money(rows.filter((row) => row.asset === asset).reduce((total, row) => total + row.amount, 0n));
  return (
    `<div class="strip">` +
    cell(
      periodLabel(read),
      count(rows.length),
      `Of ${plural(read.deposits.length, 'deposit')}. ${sum('XLM')} XLM and ${sum('USDC')} USDC.` +
        (failed(read) ? ' Incomplete.' : ''),
    ) +
    refundCell(read, rows, run) +
    testedCell() +
    `</div>`
  );
}

const external = (path: string, text: string, network: Network): string =>
  `<a class="mono" href="${EXPERT}/${network === NETWORKS.testnet ? 'testnet' : 'public'}/${escapeHtml(path)}" target="_blank" rel="noreferrer noopener">` +
  `${escapeHtml(shortId(text))}</a>`;

const memoText = (memo: string): string => `Memo "${escapeHtml(printable(memo))}"`;

type Glyph = 'check' | 'alert' | 'wallet' | 'user' | 'clock';

interface Told {
  readonly tone: string;
  readonly glyph: Glyph;
  readonly label: string;
  readonly fact: string;
  readonly evidence: string;
  readonly next: string;
}

function whyOf({ answer, earlier }: Owner): string {
  const enough = String(STEADY_FROM);
  if (answer === 'likely')
    return ` Likely, because there are ${enough} or more and all of the sender's payments were read.`;
  if (answer !== 'possible') return '';
  return earlier < STEADY_FROM
    ? ` Only possible, because likely needs ${enough} or more.`
    : " Only possible, because likely needs all of the sender's payments read.";
}

function toldOf(found: Owner, mixed: boolean): Told {
  const { answer, owner = '', earlier, memos, withoutMemo = 0, historyCutOffAt } = found;
  const without = withoutMemo === 0 ? '' : `${count(withoutMemo)} without one`;
  const and = without === '' ? '' : `, and ${without}`;
  const had = withoutMemo === 1 ? 'deposit had' : 'deposits had';
  const bare = withoutMemo === 0 ? '' : ` ${count(withoutMemo)} earlier ${had} no memo.`;
  const times = earlier === 1 ? 'once' : `${count(earlier)} times`;
  const named = { fact: `Memo ${escapeHtml(printable(owner))}, ${times}`, next: 'Confirm before crediting.' };
  const told = (
    {
      likely: {
        tone: 'ok',
        glyph: 'check',
        label: 'Likely owner',
        ...named,
        evidence: `${memoText(owner)}. ${count(earlier)} earlier deposits with a memo from this sender, all with it${and}.`,
      },
      possible: {
        tone: 'warn',
        glyph: 'alert',
        label: 'Possible owner',
        ...named,
        evidence: `${memoText(owner)}, on ${plural(earlier, 'earlier deposit')} with a memo${and}.`,
      },
      shared: {
        tone: '',
        glyph: 'wallet',
        label: 'Shared sender',
        fact: `${count(memos)} memos used`,
        evidence:
          `This sender used ${plural(memos, 'memo')}${mixed ? ' in the deposits read' : ''}.${bare} ` +
          'A shared sender is one account that pays for several customers.',
        next: 'Ask before refunding.',
      },
      unknown: {
        tone: '',
        glyph: 'user',
        label: 'Unknown sender',
        fact: 'No earlier memo',
        evidence: `No earlier deposit with a memo from this sender was seen${without === '' ? '' : `, only ${without}`}.`,
        next: 'Ask the sender.',
      },
      unnamed: {
        tone: '',
        glyph: 'user',
        label: 'No owner named',
        fact: 'New memos each time',
        evidence: 'This account gets a new memo for almost every deposit.',
        next: 'Ask the sender.',
      },
    } satisfies Record<Owner['answer'], Told>
  )[answer];
  const cut = historyCutOffAt === undefined ? '' : ` Read back to ${day(historyCutOffAt)} only.`;
  return { ...told, evidence: `${told.evidence}${cut}${whyOf(found)}` };
}

function answerOf(deposit: Payment, read: MemoRead, mixed: boolean): Told {
  const found = read.owners.get(deposit.token);
  if (found !== undefined && found !== 'failed') return toldOf(found, mixed);
  const label = found === 'failed' || failed(read) ? 'Not checked' : 'Checking';
  const evidence = label === 'Checking' ? 'The sender is not checked yet.' : 'The sender is not checked.';
  return { tone: '', glyph: 'clock', label, fact: '', evidence, next: '' };
}

export function firstRow(read: MemoRead): bigint | undefined {
  const rows = noMemo(read);
  const named = rows.find((row) => {
    const found = read.owners.get(row.token);
    return found !== 'failed' && found?.owner !== undefined;
  });
  return (named ?? rows[0] ?? oddList(read.deposits, read.oddSent)?.rows[0]?.deposit)?.token;
}

export interface Panel {
  readonly token: bigint;
  readonly html: string;
}

export const CHECKING_TEXT = 'Checking the sender and earlier payments. Nothing is sent.';
export const CHECKING_HTML = `<p class="muted">${CHECKING_TEXT}</p>`;

const checkButton = (token: bigint, label: string, attributes = ''): string =>
  `<button class="btn" type="button" data-memo-check="${String(token)}"${attributes}>${label}</button>`;

const copyButton = (value: string, label: string): string =>
  `<button class="btn" type="button" data-copy="${escapeHtml(value)}">${label}</button>`;

const namedOwner = (result: SendBack): boolean => result.ok && result.owner.owner !== undefined;

export const panelHeading = (result: SendBack): string =>
  namedOwner(result) ? 'Ask that customer before refunding' : headingOf(result);

const passHtml = (result: Extract<SendBack, { ok: true }>, network: Network): string => {
  const [first = '', ...rest] = passLines(result, network, 1).map((text) => `<p>${escapeHtml(text)}</p>`);
  if (!namedOwner(result)) return first + rest.join('');
  return `${first}<details class="dt"><summary>${icon('chev')}What was checked, and its limits</summary>${rest.join('')}</details>`;
};

export function panelHtml(result: SendBack, token: bigint, account: string, network: Network, now: Date): string {
  const head = `<h3>${panelHeading(result)}</h3>`;
  const line = (text: string): string => `<p>${text}</p>`;
  const checked = `<p class="muted">Checked ${now.toISOString().slice(11, 16)} UTC</p>`;
  if (!result.ok) {
    const { link, deposit } = result;
    const value = link?.slice(link.indexOf('/') + 1);
    const plain = escapeHtml(result.text);
    const text =
      link === undefined || value === undefined ? plain : plain.replace(value, () => external(link, value, network));
    const again = result.code === 'unread' ? checkButton(token, 'Check again') : '';
    const ask = result.ask && deposit ? copyButton(questionOf(deposit, deposit.sender), 'Copy question') : '';
    return head + line(text) + again + ask + checked;
  }
  const paths: Partial<Record<string, string>> = { 'Pay to': 'account', 'Return memo': 'tx' };
  const fields = fieldsOf(result.deposit).map(([name, value]) => {
    const path = paths[name];
    const shown = path === undefined ? undefined : external(`${path}/${value}`, value, network);
    return `<dt>${name}</dt><dd class="addr">${copyHtml(value, name.toLowerCase(), shown)}</dd>`;
  });
  const unsigned = unsignedOf(result, account, network, now);
  return (
    head +
    passHtml(result, network) +
    `<dl class="kv">${fields.join('')}</dl>` +
    (unsigned ? copyButton(unsigned.xdr, 'Copy unsigned transaction') + line(unsigned.note) : line(MAINNET_NEXT)) +
    checked
  );
}

export interface MemoView {
  readonly selected?: bigint | undefined;
  readonly detail?: boolean;
  readonly panel?: Panel | undefined;
  readonly unpicked?: boolean;
  readonly checks?: RefundRun['checks'];
}

interface Row {
  readonly key: string;
  readonly amount: string;
  readonly time: string;
  readonly badge: string;
  readonly why: string;
}

const verdictOf = (result: SendBack): string =>
  !result.ok && result.code === 'maybe' ? `${panelHeading(result)}: may already be back` : panelHeading(result);

const then = (next: string): string => (next === '' ? '' : `<span class="next">. ${next}</span>`);

const rowHtml = ({ key, amount, time, badge: label, why }: Row, current: boolean): string =>
  `<button type="button" class="row" data-memo-row="${key}"${current ? ' aria-current="true"' : ''}>` +
  `<span class="amt">${amount}</span><span class="when muted">${shortDay(time)}</span>${label}` +
  `<span class="why muted">${why}</span></button>`;

const BACK = `<button type="button" class="btn back" data-memo-back>${icon('back')}Deposits</button>`;

const amountHtml = (tag: 'h2' | 'span', value: string, asset: string, badges: string): string =>
  `<div class="det-h"><${tag} class="amt">${value}<small>${asset}</small></${tag}><span class="acts">${badges}</span></div>`;

const todo = (next: string): string => (next === '' ? '' : `<div><h3>What to do</h3><p>${next}</p></div>`);

function paneHtml(deposit: Payment, read: MemoRead, badges: string, rest: string): string {
  const link = (path: string, text: string): string => external(path, text, read.network);
  const from = read.account === undefined ? '' : `<dt>Paid to</dt><dd>${escapeHtml(nameFor(read.account))}</dd>`;
  return (
    `<section class="det" aria-label="Deposit">${BACK}${amountHtml('h2', money(deposit.amount), deposit.asset, badges)}` +
    `<dl class="kv"><dt>Received</dt><dd>${dateOf(Date.parse(deposit.time) / 1000)} UTC</dd>${from}` +
    `<dt>From</dt><dd>${link(`account/${deposit.sender}`, deposit.sender)}</dd>` +
    `<dt>Transaction</dt><dd>${link(`tx/${deposit.hash}`, deposit.hash)}</dd></dl>${rest}</section>`
  );
}

function depositPane(deposit: Payment, read: MemoRead, told: Told, panel: Panel | undefined, again: boolean): string {
  const own = panel?.token === deposit.token ? panel : undefined;
  const label = again ? 'Check again' : 'Check before refunding';
  const paid = `${money(deposit.amount)} ${deposit.asset} from ${shortId(deposit.sender)}`;
  const name = `${again ? 'Check again before refunding' : label} ${paid}`;
  const attributes = ` aria-label="${escapeHtml(name)}" aria-expanded="${String(own !== undefined)}"`;
  const check = read.phase === 'done' ? `<div>${checkButton(deposit.token, label, attributes)}</div>` : '';
  return paneHtml(
    deposit,
    read,
    badge(told.tone, told.glyph, told.label),
    `<div><h3>Evidence</h3><p>${told.evidence}</p></div>` +
      todo(told.next) +
      check +
      (own ? `<div class="memo-result">${own.html}</div>` : ''),
  );
}

const oddBadge = badge('warn', 'alert', 'Check memo');

function oddPane(row: OddList['rows'][number], read: MemoRead, lede: string): string {
  const notes = row.notes.map((note) => `<p>${note}</p>`).join('');
  return paneHtml(
    row.deposit,
    read,
    oddBadge,
    `<div><h3>Evidence</h3><p>${row.fact}. ${lede}</p>${notes}</div>` +
      (row.notes.some((note) => note.endsWith('Confirm before crediting.')) ? '' : todo('Confirm before crediting.')),
  );
}

const casePayments = (): string =>
  `<ol class="memo-pays">` +
  TYPO_PAYMENTS.map(
    ([sent, payment, hash]) =>
      `<li><span class="muted">${sent} UTC</span><span>${payment}</span>${external(`tx/${hash}`, hash, NETWORKS.public)}</li>`,
  ).join('') +
  `</ol>`;

const casePane = (shown: boolean): string =>
  `<section class="det" aria-label="One digit too many"${shown ? '' : ' hidden'}>${BACK}` +
  amountHtml('span', '20.14', 'USDC', badge('info', 'clock', 'Past case') + badge('warn', 'alert', 'Possible owner')) +
  `<div><h2>One digit too many, 13 December 2026</h2>` +
  `<p class="note">A sender paid an account the StellarExpert directory lists as Binance.</p></div>${casePayments()}` +
  `<p>Inflowtrace names 399245431 as the possible owner, one typo away.</p>` +
  `<p class="note">${outside(TYPO_COMMAND, 'The command that lists it')} ` +
  `for older days. This page reads recent ones only.</p></section>`;

const caseRow = (current: boolean): string =>
  rowHtml(
    {
      key: 'case',
      amount: '20.14 USDC',
      time: '2026-12-13T06:26:00Z',
      badge: badge('warn', 'alert', 'Possible owner'),
      why:
        '<span class="wide">One digit too many</span>' +
        '<span class="next">20.14 USDC, memo 3992454321, one digit too many. Possible owner 399245431.</span>',
    },
    current,
  );

const empty = (glyph: 'check' | 'card', text: string): string =>
  `<div class="empty">${icon(glyph)}<b>${text}</b></div>`;

const group = (title: string): string => `<h2 class="memo-group">${title}</h2>`;

function noMemoList(
  read: MemoRead,
  rows: readonly Payment[],
  toldFor: (deposit: Payment) => Told,
  checks: RefundRun['checks'],
  current?: bigint,
): string {
  if (read.phase === 'invalid' || read.phase === 'missing' || read.phase === 'unreadable') return '';
  if (rows.length > 0) {
    const incomplete = failed(read) ? ` ${badge('warn', 'alert', 'Incomplete')}` : '';
    const list = rows.map((deposit) => {
      const { tone, glyph, label, fact, next } = toldFor(deposit);
      const checked = checks.get(deposit.token);
      return rowHtml(
        {
          key: String(deposit.token),
          amount: `${money(deposit.amount)} ${deposit.asset}`,
          time: deposit.time,
          badge: badge(tone, glyph, label),
          why: checked
            ? `<span class="verdict">${escapeHtml(verdictOf(checked.result))}</span>`
            : `${fact}${then(next)}`,
        },
        deposit.token === current,
      );
    });
    return `${group(`No memo${incomplete}`)}${list.join('')}`;
  }
  if (read.phase === 'reading') return `${group('No memo')}${rowsSkeletonHtml(`Reading Stellar ${nameOf(read)}.`)}`;
  if (failed(read)) return '';
  const all = read.deposits.length;
  if (all === 0) {
    const checkable = read.left?.length ? 'to check ' : '';
    return read.phase === 'done' ? empty('card', `No XLM or USDC deposits ${checkable}${periodOf(read)}.`) : '';
  }
  return empty(
    'check',
    all === 1
      ? `None. The only deposit ${periodOf(read)} carries a memo.`
      : `None. All ${count(all)} deposits ${periodOf(read)} carry a memo.`,
  );
}

function oddRows(odd: OddList | undefined, current?: bigint): string {
  if (!odd) return '';
  if (odd.rows.length === 0) return `${group(odd.title)}<p class="memo-note note">${odd.lede}</p>`;
  const rows = odd.rows.map(({ deposit, fact }) =>
    rowHtml(
      {
        key: String(deposit.token),
        amount: `${money(deposit.amount)} ${deposit.asset}`,
        time: deposit.time,
        badge: oddBadge,
        why: `${fact}${then('Confirm before crediting.')}`,
      },
      deposit.token === current,
    ),
  );
  return `${group(odd.title)}${rows.join('')}`;
}

const NOTHING_OPEN = '<p class="note memo-nothing">Choose a deposit to see it here.</p>';

function splitHtml(read: MemoRead, view: MemoView): string {
  const { selected, detail = false, panel, unpicked = false, checks = NO_RUN.checks } = view;
  const rows = noMemo(read);
  const senders = historiesBySender(read.deposits);
  const toldFor = (row: Payment): Told => answerOf(row, read, (senders.get(row.sender)?.memos.size ?? 0) >= 2);
  const odd = read.phase === 'checking' || read.phase === 'done' ? oddList(read.deposits, read.oddSent) : undefined;
  const oddAt = odd?.rows.find((row) => row.deposit.token === selected);
  const deposit = rows.find((row) => row.token === selected);
  const checked = deposit && checks.get(deposit.token);
  const answered =
    checked && read.account !== undefined && panel?.token !== deposit.token
      ? {
          token: deposit.token,
          html: panelHtml(checked.result, deposit.token, read.account, read.network, checked.at),
        }
      : panel;
  const pane = deposit
    ? depositPane(deposit, read, toldFor(deposit), answered, checked !== undefined)
    : oddAt && odd
      ? oddPane(oddAt, read, odd.lede)
      : '';
  const left = read.phase === 'reading' ? '' : notCheckedHtml(read);
  const past = pane === '' && !unpicked;
  return (
    `<div class="split memo-split" data-m="${detail && (selected === undefined || pane !== '') ? 'detail' : 'list'}"><div class="list">` +
    `${group('Past case, paid to Binance')}${caseRow(past)}` +
    `${noMemoList(read, rows, toldFor, checks, selected)}${oddRows(odd, selected)}${left}</div>` +
    `<div class="det-wrap">${casePane(past)}${pane || (past ? '' : NOTHING_OPEN)}</div></div>`
  );
}

function checkHtml(read: MemoRead): string {
  if (read.phase !== 'checking' && read.phase !== 'done') return '';
  const about = 'Same test on this account';
  if (backTo(read) > iso(read.now - ENOUGH_DAYS * DAY_MS))
    return `<p class="note">${about}: Not enough history was read to run this check.</p>`;
  const tally = check(
    read.deposits.toSorted((a, b) => Number(a.token - b.token)),
    iso(read.now - HIDDEN_DAYS * DAY_MS),
  );
  if (tally.checked === 0) return '';
  const { likely, possible, lastMemo } = tally;
  const line = (rule: string, { right, wrong }: { right: number; wrong: number }): string =>
    `<tr><td>${rule}</td><td class="num">${count(right)}</td><td class="num">${count(wrong)}</td></tr>`;
  const sum = (rule: string, { right, wrong }: { right: number; wrong: number }): string =>
    right + wrong === 0 ? '' : `${rule} ${count(right)} right, ${count(wrong)} wrong.`;
  const guesses = [sum('Likely owner', likely), sum('Possible owner', possible)].filter(Boolean).join(' ');
  return (
    `<details class="panel dt memo-own" id="memo-own"><summary>${icon('chev')}<span>We hid the memo of this account's ` +
    `deposits that have one, last 3 days, and checked our guess: <b>${guesses || 'no owner was named.'}</b></span></summary>` +
    `<p class="lede">We hid the memo of ${plural(tally.checked, 'deposit')} from the last 3 days and named the owner ` +
    `from earlier deposits only.</p><table><thead><tr><th>Rule</th><th>Right</th><th>Wrong</th></tr></thead>` +
    `<tbody>${line('Likely owner', likely)}${line('Possible owner', possible)}` +
    `${line("Sender's last memo (simple rule)", lastMemo)}</tbody></table>` +
    `<p class="lede">${guesses ? 'We named nobody for the other' : 'Deposits checked with no owner named:'} ${count(tally.shared + tally.unknown + tally.unnamed)}. ` +
    `${outside(REAL_DEPOSITS, 'The same check on 10,148 deposits')}</p></details>`
  );
}

const message = (tone: string, text: string, action = '', attributes = ''): string =>
  `<div class="res ${tone}"${attributes}>${icon('alert')}<span>${text}</span>${action}</div>`;

const alertMessage = (text: string, action = ''): string => message('warn', text, action, ' role="alert"');

function addressFault(account: string): string {
  if (account === '') return 'Enter an account address.';
  if (StrKey.isValidContract(account)) return 'That is a contract address, not an account address.';
  if (!/^g/i.test(account)) return 'An account address starts with G.';
  if (account.length !== 56) return `An account address has 56 characters, and this has ${String(account.length)}.`;
  return 'At least one character in this address is wrong.';
}

export const fieldErrorHtml = ({ phase, account = '' }: MemoRead): string =>
  phase === 'invalid' ? message('bad', addressFault(account), '', ' role="alert"') : '';

const RETRY = '<button class="btn" type="button" data-memo-retry>Retry</button>';

function notCheckedHtml({ left = [], network }: MemoRead): string {
  const text = notCheckedText(left, {
    text: escapeHtml,
    account: (id) => external(`${StrKey.isValidContract(id) ? 'contract' : 'account'}/${id}`, id, network),
    transaction: (hash) => external(`tx/${hash}`, hash, network),
  });
  return text && message('info', text);
}

export function bodyHtml(read: MemoRead, view: MemoView = {}): string {
  const only = (notes: string): string => notes + splitHtml(read, view);
  if (read.phase === 'unreadable') {
    const from = read.historyStart === undefined ? 'for a limited time' : `from ${day(read.historyStart)}`;
    return only(alertMessage(`Stellar's server keeps payments only ${from}, so this window cannot be read.`));
  }
  if (read.phase === 'invalid') return only('');
  if (read.phase === 'missing')
    return only(alertMessage(`There is no account with this address on Stellar ${nameOf(read)}.`));
  const cut =
    cutByHistory(read) && read.historyStart !== undefined
      ? message(
          'info',
          `Stellar's server keeps payments only from ${stamp(read.historyStart)}, so nothing before it was read.`,
        )
      : '';
  const notes = [
    cut,
    read.phase === 'done' && read.unreached ? message('warn', 'Could not check every sender.', RETRY) : '',
    read.phase === 'busy' ? alertMessage("Stellar's server is busy.", RETRY) : '',
    read.phase === 'offline' ? alertMessage("Could not reach Stellar's server.", RETRY) : '',
    read.limited ? message('info', 'This read used all its sender requests. Some deposits are not checked.') : '',
    read.capped ? message('info', `Very busy account. Read back to ${stamp(backTo(read))} only.`) : '',
    read.phase === 'done' && noMemo(read).length * 2 > read.deposits.length
      ? message('warn', 'Most deposits here carry no memo, so this may not be a pooled account.')
      : '',
  ].join('');
  return only(notes) + checkHtml(read);
}

export const earlierText = ({ now }: MemoRead): string => `Showing the result read at ${stamp(iso(now))}.`;

export function rereadReason({ phase }: MemoRead): string {
  if (phase === 'busy') return "Stellar's server is busy.";
  return phase === 'offline' ? "Could not reach Stellar's server." : 'Could not check every sender.';
}

export const rereadFailedHtml = (read: MemoRead): string => message('warn', rereadReason(read), RETRY);

const UNREAD: MemoRead = {
  network: NETWORKS.public,
  phase: 'reading',
  now: 0,
  deposits: [],
  owners: new Map(),
  capped: false,
};

export const memosShellHtml = (): string =>
  `<div class="titlerow"><h1>Missing memos</h1><span class="upd" id="memo-status"></span>` +
  `<button class="btn rf-jump" type="button" id="refund-jump">${icon('return')}Try a refund you can take back, on testnet</button>` +
  `<span class="sr" id="memo-said" role="status"></span></div>` +
  `<p class="hint">A deposit with no memo does not say which customer it is for.</p>` +
  `<form class="panel memo-form" id="memo-form" novalidate><div class="fld"><label for="memo-account">Pooled account</label>` +
  `<div class="acts"><input class="mono" id="memo-account" placeholder="G…" autocomplete="off" spellcheck="false" aria-describedby="memo-bad">` +
  `<button class="btn primary" type="submit">Check account</button></div><div id="memo-bad"></div></div><div class="acts"><span>Or try</span>` +
  [...EXAMPLES, ['Testnet demo', DEMO_ACCOUNT] as const]
    .map(
      ([name, address]) =>
        `<button class="btn" type="button" data-memo-example="${address}" aria-pressed="false">${name}</button>`,
    )
    .join('') +
  `</div><p class="hint">Your browser asks Stellar and StellarExpert directly. No address is sent to us.</p></form>` +
  `<div id="memo-strip">${stripHtml(UNREAD)}</div>` +
  `<div id="memo-body">${bodyHtml(UNREAD)}</div>` +
  offerCardHtml() +
  `<p class="foot">A memo is not proof of ownership, these deposits may already be credited, and account names come from ` +
  `StellarExpert. <a href="#sandbox">Try settling one in Test mode</a></p>`;
