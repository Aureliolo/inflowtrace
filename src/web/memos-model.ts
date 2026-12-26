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
import { UNIT } from '../recovery/usdc.ts';
import { badge } from './badges.ts';
import { icon } from './icons.ts';
import { oddMemosHtml } from './odd-memos.ts';
import { dateOf, dayOf } from './payments.ts';
import { copyHtml, rowsSkeletonHtml, shortId } from './shared.ts';

export const EXAMPLES = [
  ['Coinbase', 'GDQP2KPQGKIHYJGXNUIYOMHARUARCA7DJT5FO2FFOOKY3B2WSQHG4W37'],
  ['Bitpanda', 'GABRNO3RCFT5VS3JZ5K6A5PBVI47BKKNO6SH3XFQQHIPCW5AWIU3F4SL'],
  ['Gate.io', 'GBC6NRTTQLRCABQHIR5J4R4YDJWFWRAO4ZRQIM2SVI5GSIZ2HZ42RINW'],
  ['Kraken', 'GA5XIGA5C7QTPTWXQHY6MCJRMTRZDOSHR6EFIBNDQTCQHG262N4GGKTM'],
] as const;

export const DEMO_ACCOUNT = 'GBOZ72DK4DV642KVXCCOBAMUVGF4KRMEMVHNPQ7BRHXDHMDHDQLG4N2E';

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
  let read: MemoRead = { network, phase: 'reading', now: io.now().getTime(), deposits: [], owners, capped: false };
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

function ownerLine(rows: readonly (Owner | 'failed' | undefined)[], read: MemoRead): [string, string] {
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
  const value = named === '' ? (parts.shift() ?? '0 named') : named;
  const warning = named === '' && shared > 0 ? 'Not safe to refund to the sender.' : '';
  const rest = parts.length === 0 ? '' : `${parts.join(', ')}.`;
  return [value, [warning, rest].filter(Boolean).join(' ')];
}

const cell = (label: string, value: string, caption: string): string =>
  `<section class="cell"><div class="kpi-h">${label}</div><div class="kpi-v">${value}</div>` +
  `<div class="kpi-c">${caption}</div></section>`;

export function stripHtml(read: MemoRead): string {
  if (read.deposits.length === 0) return '';
  const rows = noMemo(read);
  const sum = (asset: Payment['asset']): string =>
    money(rows.filter((row) => row.asset === asset).reduce((total, row) => total + row.amount, 0n));
  const label =
    read.capped || cutByHistory(read)
      ? `No memo, since ${shortDay(backTo(read))}`
      : `No memo, last ${String(daysOf(read))} days`;
  const [owner, others] = ownerLine(
    rows.map((row) => read.owners.get(row.token)),
    read,
  );
  return (
    `<div class="strip">` +
    cell(
      label,
      count(rows.length),
      `Of ${plural(read.deposits.length, 'deposit')}. ${sum('XLM')} XLM and ${sum('USDC')} USDC.` +
        (failed(read) ? ' Incomplete.' : ''),
    ) +
    cell('Owner', owner, others) +
    `</div>`
  );
}

const external = (path: string, text: string, network: Network): string =>
  `<a class="mono" href="${EXPERT}/${network === NETWORKS.testnet ? 'testnet' : 'public'}/${escapeHtml(path)}" target="_blank" rel="noreferrer noopener">` +
  `${escapeHtml(shortId(text))}</a>`;

const memoText = (memo: string): string => `Memo "${escapeHtml(printable(memo))}"`;

function answerHtml(found: Owner, mixed: boolean): string {
  const { answer, owner = '', earlier, memos, withoutMemo = 0, historyCutOffAt } = found;
  const without = withoutMemo === 0 ? '' : `${count(withoutMemo)} without one`;
  const and = without === '' ? '' : `, and ${without}`;
  const had = withoutMemo === 1 ? 'deposit had' : 'deposits had';
  const bare = withoutMemo === 0 ? '' : ` ${count(withoutMemo)} earlier ${had} no memo.`;
  const [tone, glyph, label, line] = (
    {
      likely: [
        'ok',
        'check',
        'Likely owner',
        `${memoText(owner)}. ${count(earlier)} earlier deposits with a memo from this sender, all with it${and}.`,
      ],
      possible: [
        'warn',
        'alert',
        'Possible owner',
        `${memoText(owner)}, on ${plural(earlier, 'earlier deposit')} with a memo${and}. Confirm before crediting.`,
      ],
      shared: [
        '',
        'wallet',
        'Shared sender',
        `This sender used ${plural(memos, 'memo')}${mixed ? ' in the deposits read' : ''}.${bare} Ask before refunding.`,
      ],
      unknown: [
        '',
        'search',
        'Unknown sender',
        `No earlier deposit with a memo from this sender was seen${without === '' ? '' : `, only ${without}`}. Ask the sender.`,
      ],
      unnamed: [
        '',
        'search',
        'No owner named',
        'This account gets a new memo for almost every deposit. Ask the sender.',
      ],
    } satisfies Record<Owner['answer'], [string, 'check' | 'alert' | 'wallet' | 'search', string, string]>
  )[answer];
  const cut = historyCutOffAt === undefined ? '' : ` Read back to ${day(historyCutOffAt)} only.`;
  return `${badge(tone, glyph, label)}<div class="muted sm">${line}${cut}</div>`;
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

export function panelHtml(result: SendBack, token: bigint, account: string, network: Network, now: Date): string {
  const head = `<h3>${headingOf(result)}</h3>`;
  const line = (text: string): string => `<p>${text}</p>`;
  if (!result.ok) {
    const { link, deposit } = result;
    const value = link?.slice(link.indexOf('/') + 1);
    const plain = escapeHtml(result.text);
    const text =
      link === undefined || value === undefined ? plain : plain.replace(value, () => external(link, value, network));
    const again = result.code === 'unread' ? checkButton(token, 'Check again') : '';
    const ask = result.ask && deposit ? copyButton(questionOf(deposit, deposit.sender), 'Copy question') : '';
    return head + line(text) + again + ask;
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
    passLines(result, network, 1)
      .map((text) => line(escapeHtml(text)))
      .join('') +
    `<dl class="kv">${fields.join('')}</dl>` +
    (unsigned ? copyButton(unsigned.xdr, 'Copy unsigned transaction') + line(unsigned.note) : line(MAINNET_NEXT))
  );
}

function rowHtml(deposit: Payment, read: MemoRead, mixed: boolean, panel: Panel | undefined): string {
  const found = read.owners.get(deposit.token);
  const received = `${dateOf(Date.parse(deposit.time) / 1000)} UTC`;
  const from = external(`account/${deposit.sender}`, deposit.sender, read.network);
  const transaction = external(`tx/${deposit.hash}`, deposit.hash, read.network);
  const own = panel?.token === deposit.token ? panel : undefined;
  const name = `Check refund of ${money(deposit.amount)} ${deposit.asset} from ${shortId(deposit.sender)}`;
  const attributes = ` aria-label="${escapeHtml(name)}" aria-expanded="${String(own !== undefined)}"`;
  const check = read.phase === 'done' ? `<div>${checkButton(deposit.token, 'Check refund', attributes)}</div>` : '';
  const opened = own ? `<tr class="ex"><td colspan="5">${own.html}</td></tr>` : '';
  const owner =
    found === undefined
      ? `<span class="muted">${failed(read) ? 'Not checked' : 'Checking'}</span>`
      : found === 'failed'
        ? '<span class="muted">Not checked</span>'
        : answerHtml(found, mixed);
  return (
    `<tr id="memo-${String(deposit.token)}"><td class="hide-sm muted">${received}</td><td><span class="num">${money(deposit.amount)} ${deposit.asset}</span>` +
    `<div class="show-sm muted sm">${received}<br>From ${from}<br>Transaction ${transaction}</div></td>` +
    `<td class="hide-sm">${from}</td><td>${owner}${check}</td><td class="hide-sm">${transaction}</td></tr>` +
    opened
  );
}

const empty = (glyph: 'check' | 'card', text: string): string =>
  `<div class="tbl"><div class="empty">${icon(glyph)}<b>${text}</b></div></div>`;

function depositsHtml(read: MemoRead, panel: Panel | undefined): string {
  const rows = noMemo(read);
  const reading = read.phase === 'reading';
  if (rows.length === 0) {
    if (reading) return `<div class="tbl">${rowsSkeletonHtml(`Reading Stellar ${nameOf(read)}.`)}</div>`;
    if (failed(read)) return '';
    const all = read.deposits.length;
    return empty(
      'check',
      all === 1
        ? `None. The only deposit ${periodOf(read)} carries a memo.`
        : `None. All ${count(all)} deposits ${periodOf(read)} carry a memo.`,
    );
  }
  const senders = historiesBySender(read.deposits);
  return (
    `<section class="panel t" aria-label="Deposits with no memo"><div class="ph"><div><h2>Deposits with no memo</h2>` +
    `<p class="lede">We hid the memos of 10,148 real deposits. Likely owners were right 657 times out of 665, ` +
    `possible owners 422 times out of 518.</p></div>` +
    `${failed(read) ? badge('warn', 'alert', 'Incomplete') : ''}</div><table><thead><tr><th class="hide-sm">Received</th>` +
    `<th>Amount</th><th class="hide-sm">From</th><th>Owner</th><th class="hide-sm">Transaction</th></tr></thead>` +
    `<tbody>${rows.map((row) => rowHtml(row, read, (senders.get(row.sender)?.memos.size ?? 0) >= 2, panel)).join('')}</tbody></table></section>`
  );
}

function checkHtml(read: MemoRead): string {
  if (read.phase !== 'checking' && read.phase !== 'done') return '';
  const head = `<section class="panel t" aria-label="Check with the memo hidden"><div class="ph"><div><h2>Check with the memo hidden</h2>`;
  if (backTo(read) > iso(read.now - ENOUGH_DAYS * DAY_MS))
    return `${head}<p class="lede">Not enough history was read to run this check.</p></div></div></section>`;
  const tally = check(
    read.deposits.toSorted((a, b) => Number(a.token - b.token)),
    iso(read.now - HIDDEN_DAYS * DAY_MS),
  );
  if (tally.checked === 0) return '';
  const { likely, possible, lastMemo } = tally;
  const line = (rule: string, { right, wrong }: { right: number; wrong: number }): string =>
    `<tr><td>${rule}</td><td class="num">${count(right)}</td><td class="num">${count(wrong)}</td></tr>`;
  return (
    `${head}<p class="lede">We hid the memo of ${plural(tally.checked, 'deposit')} from the last 3 days and named the owner ` +
    `from earlier deposits only.</p></div></div><table><thead><tr><th>Rule</th><th>Right</th><th>Wrong</th></tr></thead>` +
    `<tbody>${line('Likely owner', likely)}${line('Possible owner', possible)}` +
    `${line("Sender's last memo (simple rule)", lastMemo)}</tbody></table><div class="ph"><p class="lede">` +
    `We named nobody for the other ${count(tally.shared + tally.unknown + tally.unnamed)}. ` +
    `<a href="${REAL_DEPOSITS}" target="_blank" rel="noreferrer noopener">The same check on 10,148 deposits</a></p></div></section>`
  );
}

const message = (tone: string, text: string, action = '', attributes = ''): string =>
  `<div class="res ${tone}"${attributes}>${icon('alert')}<span>${text}</span>${action}</div>`;

const alertMessage = (text: string, action = ''): string => message('warn', text, action, ' role="alert"');

const RETRY = '<button class="btn" type="button" data-memo-retry>Retry</button>';

function notCheckedHtml({ left = [], network }: MemoRead): string {
  const text = notCheckedText(left, {
    text: escapeHtml,
    account: (id) => external(`${StrKey.isValidContract(id) ? 'contract' : 'account'}/${id}`, id, network),
    transaction: (hash) => external(`tx/${hash}`, hash, network),
  });
  return text && message('info', text);
}

export function bodyHtml(read: MemoRead, panel?: Panel): string {
  if (read.phase === 'unreadable') {
    const from = read.historyStart === undefined ? 'for a limited time' : `from ${day(read.historyStart)}`;
    return alertMessage(`Stellar's server keeps payments only ${from}, so this window cannot be read.`);
  }
  const cut =
    cutByHistory(read) && read.historyStart !== undefined
      ? message(
          'info',
          `Stellar's server keeps payments only from ${stamp(read.historyStart)}, so nothing before it was read.`,
        )
      : '';
  if (read.phase === 'invalid')
    return alertMessage('That is not a Stellar account address. It starts with G and has 56 characters.');
  if (read.phase === 'missing')
    return alertMessage(`There is no account with this address on Stellar ${nameOf(read)}.`);
  if (read.phase === 'done' && read.deposits.length === 0)
    return `${cut}${notCheckedHtml(read)}${empty('card', `No XLM or USDC deposits ${read.left?.length ? 'to check ' : ''}${periodOf(read)}.`)}`;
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
    read.phase === 'reading' ? '' : notCheckedHtml(read),
  ].join('');
  if (failed(read) && read.deposits.length === 0) return notes;
  const odd =
    read.phase === 'checking' || read.phase === 'done'
      ? oddMemosHtml(read.deposits, money, (path, text) => external(path, text, read.network), read.oddSent)
      : '';
  return `${notes}${depositsHtml(read, panel)}${odd}${checkHtml(read)}`;
}

export const earlierText = ({ now }: MemoRead): string => `Showing the result read at ${stamp(iso(now))}.`;

export function rereadReason({ phase }: MemoRead): string {
  if (phase === 'busy') return "Stellar's server is busy.";
  return phase === 'offline' ? "Could not reach Stellar's server." : 'Could not check every sender.';
}

export const rereadFailedHtml = (read: MemoRead): string => message('warn', rereadReason(read), RETRY);

const typoHtml = (): string =>
  `<section class="panel t" aria-label="One wrong digit"><div class="ph"><div><h2>One wrong digit, 13 December 2026</h2>` +
  `<p class="lede">A sender paid an account the StellarExpert directory lists as Binance.</p></div></div>` +
  `<table><thead><tr><th>Sent (UTC)</th><th>Payment</th><th>Transaction</th></tr></thead><tbody>` +
  TYPO_PAYMENTS.map(
    ([sent, payment, hash]) =>
      `<tr><td>${sent}</td><td>${payment}</td><td>${external(`tx/${hash}`, hash, NETWORKS.public)}</td></tr>`,
  ).join('') +
  `</tbody></table><div class="ph"><p class="lede">Inflowtrace names 399245431 as the possible owner, one typo away. ` +
  `<a href="${TYPO_COMMAND}" target="_blank" rel="noreferrer noopener">The command that lists it</a> ` +
  `(this page reads the last seven days only).</p></div></section>`;

export const memosShellHtml = (): string =>
  `<div class="titlerow"><h1>Missing memos</h1><span class="upd" id="memo-status"></span>` +
  `<span class="sr" id="memo-said" role="status"></span></div>` +
  `<div id="memo-strip"></div>` +
  `<p class="muted lead">Some businesses take every customer's money in one pooled account and tell them apart by a memo, ` +
  `a short note on the payment. Find the deposits with no memo, and what the sender's ` +
  `earlier payments say about the owner.</p>` +
  typoHtml() +
  `<form class="panel memo-form" id="memo-form" novalidate><div class="fld"><label for="memo-account">Pooled account</label>` +
  `<div class="acts"><input class="mono" id="memo-account" placeholder="G…" autocomplete="off" spellcheck="false">` +
  `<button class="btn primary" type="submit">Check account</button></div></div><div class="acts"><span>Or try</span>` +
  [...EXAMPLES, ['Testnet demo', DEMO_ACCOUNT] as const]
    .map(([name, address]) => `<button class="btn" type="button" data-memo-example="${address}">${name}</button>`)
    .join('') +
  `</div><p class="hint">Your browser asks Stellar's public Horizon server directly. Checking a refund also asks StellarExpert about the sender. No address is sent to us.</p></form>` +
  `<div id="memo-body"></div>` +
  `<p class="foot">A memo is not proof of ownership, and the account's owner may already have credited these deposits. ` +
  `Account names come from the StellarExpert directory.<br>To settle a deposit yourself, ` +
  `<a href="#sandbox">open Test mode</a>.</p>`;
