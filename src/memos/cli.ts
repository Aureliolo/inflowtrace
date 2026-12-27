import { StrKey } from '@stellar/stellar-sdk/base';
import { parse, usageError } from '../live/args.ts';
import { short } from '../recovery/format.ts';
import { formatUsdc } from '../recovery/usdc.ts';
import { messageOf, type CliResult } from '../result.ts';
import { check, total, type Tally } from './check.ts';
import {
  beforeHistory,
  horizon,
  NETWORKS,
  type HorizonIo,
  type Network,
  type Payment,
  type Unchecked,
} from './horizon.ts';
import { notCheckedText } from './not-checked.ts';
import { ANSWERS, evidence, printable, type Owner } from './owner.ts';
import { digitsText, oddMemos, STROOP, type OddMemo } from './odd.ts';
import { ownerOfDeposit, readSender, type SenderRead } from './rows.ts';
import {
  checkSendBack,
  fieldsOf,
  headingOf,
  MAINNET_NEXT,
  passLines,
  questionOf,
  unsignedOf,
  type SendBack,
} from './send-back.ts';
import { checkWithdrawal, isBlankMemo, paymentOf, type Withdrawal } from './withdrawal.ts';

export const MEMOS_USAGE =
  'inflowtrace memos <G address> [more addresses] [--from <date>] [--to <date>] [--check-from <date>] [--testnet] [--json] [--send-back <hash>], or inflowtrace memos --before-sending <address> [--memo <memo>] [--asset USDC|XLM] [--amount <n>] [--testnet] [--json]';

const DAY_MS = 86_400_000;
const DEFAULT_DAYS = 7;
const SHORT_PERIOD =
  "This period is under seven days, so fewer of a sender's memos are seen and an owner can be wrong.";

interface Request {
  accounts: string[];
  from: string;
  to: string;
  checkFrom: string | undefined;
  network: Network;
  json: boolean;
  sendBack: string | undefined;
}

interface Before {
  before: Withdrawal;
  network: 'mainnet' | 'testnet';
  json: boolean;
}

function dayOf(text: string, option: string): number {
  const time = Date.parse(`${text}T00:00:00Z`);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(text) || Number.isNaN(time) || !new Date(time).toISOString().startsWith(text))
    throw new Error(`${option} must be a date such as 2026-12-31.`);
  return time;
}

const iso = (time: number): string => new Date(time).toISOString().replace('.000Z', 'Z');

function request(args: string[], now: Date): Request | Before {
  const { values, positionals } = parse({
    args,
    allowPositionals: true,
    options: {
      from: { type: 'string' },
      to: { type: 'string' },
      'check-from': { type: 'string' },
      testnet: { type: 'boolean' },
      json: { type: 'boolean' },
      'send-back': { type: 'string' },
      'before-sending': { type: 'string' },
      memo: { type: 'string' },
      asset: { type: 'string' },
      amount: { type: 'string' },
    },
  });
  const { 'before-sending': address, memo, asset, amount } = values;
  if (address !== undefined) {
    const other = [values.from, values.to, values['check-from'], values['send-back']].some((v) => v !== undefined);
    if (positionals.length > 0 || other)
      throw new Error(
        '--before-sending takes one address and no other option but --memo, --asset, --amount, --testnet and --json.',
      );
    return {
      before: { address, memo, asset: paymentOf(asset, amount), amount },
      network: values.testnet === true ? 'testnet' : 'mainnet',
      json: values.json === true,
    };
  }
  if ([memo, asset, amount].some((v) => v !== undefined))
    throw new Error('--memo, --asset and --amount go with --before-sending.');
  if (positionals.length === 0) throw new Error('Name at least one account.');
  for (const account of positionals) {
    if (!StrKey.isValidEd25519PublicKey(account)) throw new Error(`${account} is not a Stellar G address.`);
  }
  const sendBack = values['send-back']?.toLowerCase();
  if (sendBack !== undefined) {
    const dated = values.from !== undefined || values.to !== undefined || values['check-from'] !== undefined;
    if (positionals.length !== 1 || dated)
      throw new Error('--send-back takes one account and no other option but --testnet and --json.');
    if (!/^[0-9a-f]{64}$/.test(sendBack)) throw new Error('--send-back needs a 64 character transaction hash.');
  }
  const tomorrow = (Math.floor(now.getTime() / DAY_MS) + 1) * DAY_MS;
  const to = values.to === undefined ? tomorrow : dayOf(values.to, '--to');
  const from = values.from === undefined ? to - DEFAULT_DAYS * DAY_MS : dayOf(values.from, '--from');
  if (from >= to) throw new Error('--from must be before --to.');
  if (from > now.getTime()) throw new Error('The period must not start after now.');
  const text = values['check-from'];
  const checkFrom = text === undefined ? undefined : dayOf(text, '--check-from');
  if (checkFrom !== undefined && (checkFrom < from || checkFrom >= to))
    throw new Error('--check-from must lie between --from and --to.');
  return {
    accounts: [...new Set(positionals)],
    from: iso(from),
    to: iso(to),
    checkFrom: checkFrom === undefined ? undefined : iso(checkFrom),
    network: values.testnet === true ? NETWORKS.testnet : NETWORKS.public,
    json: values.json === true,
    sendBack,
  };
}

type Row = Owner & { account: string; deposit: Payment };

const day = (time: string): string => time.slice(0, 10);

function listText(rows: readonly Row[], since: string, to: string): string {
  const lines = rows.map(
    ({ account, deposit, ...owner }) =>
      `${deposit.time}  ${formatUsdc(deposit.amount)} ${deposit.asset}  from ${short(deposit.sender)} to ${short(account)}\n` +
      `  ${ANSWERS[owner.answer]}: ${evidence(owner)}\n  transaction ${deposit.hash}`,
  );
  const totals = Object.entries(ANSWERS).map(
    ([answer, name]) => `${name} ${String(rows.filter((row) => row.answer === answer).length)}`,
  );
  return [
    ...lines,
    `${String(rows.length)} ${rows.length === 1 ? 'deposit' : 'deposits'} with no memo from ${since} up to ${day(to)}: ${totals.join(', ')}.`,
  ].join('\n');
}

type OddRow = OddMemo & { account: string };

function ownerText({ usual, digits, oneTypo }: OddMemo): string {
  if (usual === undefined) return 'no owner named: ask the sender';
  const seen =
    digits === undefined
      ? `in the deposits read, this sender's only number was ${usual}`
      : `this sender's only ${String(digits.usual)} digit number before was ${usual}${oneTypo ? ', one typo away' : ''}`;
  return `possible owner: ${seen}. A person confirms.`;
}

function oddText(rows: readonly OddRow[], since: string, to: string): string[] {
  if (rows.length === 0) return [];
  const lines = rows.map((row) => {
    const { account, deposit, digits } = row;
    const why = digits
      ? `has ${digitsText(digits.has)}, almost every number here has ${String(digits.usual)}`
      : 'is not a number';
    return (
      `${deposit.time}  ${formatUsdc(deposit.amount)} ${deposit.asset}  from ${short(deposit.sender)} to ${short(account)}\n` +
      `  memo that does not fit: ${printable(JSON.stringify(deposit.memo))} ${why}\n` +
      `  ${ownerText(row)}\n  transaction ${deposit.hash}`
    );
  });
  const what = rows.length === 1 ? 'deposit' : 'deposits';
  return [...lines, `${String(rows.length)} ${what} with a memo that does not fit from ${since} up to ${day(to)}.`];
}

async function oddRowsOf(
  ledger: ReturnType<typeof horizon>,
  account: string,
  deposits: readonly Payment[],
): Promise<OddRow[]> {
  const sentBy = new Map<bigint, SenderRead>();
  for (const { deposit, digits } of oddMemos(deposits) ?? []) {
    if (digits) sentBy.set(deposit.token, await readSender(ledger, account, deposit, STROOP));
  }
  return (oddMemos(deposits, sentBy) ?? []).map((row) => ({ account, ...row }));
}

function tallyText(name: string, tally: Tally): string {
  const { likely, possible, lastMemo, refundEverything } = tally;
  const pair = ({ right, wrong }: { right: number; wrong: number }): string =>
    `${String(right)} right, ${String(wrong)} wrong`;
  return [
    name,
    `  deposits checked: ${String(tally.checked)}`,
    `  likely owner: ${pair(likely)}, distinct senders: ${String(tally.likelySenders.length)}`,
    `  possible owner: ${pair(possible)}`,
    `  shared sender: ${String(tally.shared)}`,
    `  unknown sender: ${String(tally.unknown)}`,
    `  no owner named: ${String(tally.unnamed)}`,
    `  simple rule, the sender's last memo: ${pair(lastMemo)}, ${String(lastMemo.silent)} silent`,
    `  simple rule, refund everything: ${pair(refundEverything)}`,
  ].join('\n');
}

async function read({ accounts, from, to, checkFrom, network, json }: Request, io: HorizonIo): Promise<string> {
  const ledger = horizon(network, json ? { ...io, say: () => undefined } : io);
  const start = await ledger.historyStart();
  if (start !== undefined && to <= start) throw new Error(beforeHistory(start));
  if (start !== undefined && checkFrom !== undefined && checkFrom <= start)
    throw new Error(`--check-from must be after ${start}, where the history Horizon keeps begins.`);
  const cut = start !== undefined && start > from;
  const readFrom = cut ? start : from;
  const since = cut ? start : day(from);
  const cursor = await ledger.cursorAt(to);
  const warning = Date.parse(to) - Date.parse(from) < DEFAULT_DAYS * DAY_MS ? [SHORT_PERIOD] : [];
  const left: (Unchecked & { account: string })[] = [];
  const rows: Row[] = [];
  const odd: OddRow[] = [];
  const tallies: (Tally & { account: string })[] = [];
  for (const account of accounts) {
    const all = await ledger.deposits(account, account, { cursor, since: readFrom });
    if (all === undefined) throw new Error(`There is no account ${account} on this network.`);
    const deposits = all.payments.filter((deposit) => deposit.time < to);
    if (checkFrom !== undefined) {
      tallies.push({ account, ...check(deposits, checkFrom) });
      continue;
    }
    left.push(...all.left.filter((item) => item.time < to).map((item) => ({ ...item, account })));
    for (const deposit of deposits.filter((d) => d.memo === null)) {
      rows.push({ account, deposit, ...(await ownerOfDeposit(ledger, account, readFrom, deposits, deposit)) });
    }
    odd.push(...(await oddRowsOf(ledger, account, deposits)));
  }
  if (checkFrom !== undefined) {
    const sum = total(tallies);
    if (json) return JSON.stringify({ from, readFrom, to, checkFrom, accounts: tallies, total: sum }, null, 2);
    return [
      `Memos hidden from ${day(checkFrom)} up to ${day(to)}, history from ${since}.`,
      ...warning,
      ...tallies.map((tally) => tallyText(tally.account, tally)),
      tallyText('Total', sum),
    ].join('\n');
  }
  if (!json) {
    const unchecked = notCheckedText(left, { text: (text) => text, account: short, transaction: (hash) => hash });
    return [
      ...(cut ? [`Horizon keeps payments only from ${start}, so nothing before it was read.`] : []),
      ...warning,
      listText(rows, since, to),
      ...oddText(odd, since, to),
      ...(unchecked ? [unchecked] : []),
    ].join('\n');
  }
  const deposits = rows.map(({ account, deposit, ...owner }) => ({
    account,
    time: deposit.time,
    amount: formatUsdc(deposit.amount),
    asset: deposit.asset,
    sender: deposit.sender,
    ...owner,
    transaction: deposit.hash,
  }));
  const memos = odd.map(({ account, deposit, usual, digits, oneTypo }) => ({
    account,
    time: deposit.time,
    amount: formatUsdc(deposit.amount),
    asset: deposit.asset,
    sender: deposit.sender,
    memo: deposit.memo,
    digits: digits?.has,
    usualDigits: digits?.usual,
    possibleOwner: usual,
    oneTypo,
    transaction: deposit.hash,
  }));
  const notChecked = left.map(({ account, time, amount, asset, issuer, sender, kind, hash }) => ({
    account,
    time,
    amount: formatUsdc(amount),
    asset,
    issuer,
    sender,
    kind,
    transaction: hash,
  }));
  return printable(JSON.stringify({ from, readFrom, to, deposits, oddMemos: memos, notChecked }, null, 2));
}

function sendBackJson(result: SendBack, network: Network): string {
  const { ok, deposit } = result;
  const answer = {
    ok,
    code: result.ok ? 'pass' : result.code,
    text: result.ok ? passLines(result, network).join(' ') : result.text,
    ask: !result.ok && result.ask,
    deposit: deposit
      ? {
          time: deposit.time,
          amount: formatUsdc(deposit.amount),
          asset: deposit.asset,
          sender: deposit.sender,
          transaction: deposit.hash,
        }
      : null,
  };
  return printable(JSON.stringify(answer, null, 2));
}

function sendBackText(result: SendBack, account: string, network: Network, io: HorizonIo): string {
  const lines = [headingOf(result)];
  if (!result.ok) {
    lines.push(result.text);
    if (result.ask && result.deposit) lines.push('Question:', questionOf(result.deposit, result.deposit.sender));
  } else {
    const unsigned = unsignedOf(result, account, network, io.now());
    lines.push(
      ...passLines(result, network),
      ...fieldsOf(result.deposit).map(([name, value]) => `${name}: ${value}`),
      ...(unsigned ? ['Unsigned transaction:', unsigned.xdr, unsigned.note] : [MAINNET_NEXT]),
    );
  }
  return lines.join('\n');
}

async function sendBackResult(account: string, hash: string, asked: Request, io: HorizonIo): Promise<CliResult> {
  const { network, json } = asked;
  const result = await checkSendBack(horizon(network, io), io, network, account, hash);
  return {
    code: result.ok ? 0 : 1,
    out: json ? sendBackJson(result, network) : sendBackText(result, account, network, io),
  };
}

function passText({ address, memo = '', asset }: Withdrawal, network: Before['network'], listedAs?: string): string {
  const numbered = StrKey.isValidMed25519PublicKey(address) || !isBlankMemo(memo);
  return [
    'Clear on these checks only.',
    asset === 'XLM' ? 'The account exists.' : 'The account exists and its USDC trustline can take the payment.',
    numbered
      ? 'Whether the memo or the number in the address is the right one was not checked.'
      : 'The account does not ask for a memo on chain.',
    network === 'testnet'
      ? 'StellarExpert lists mainnet accounts only, so it was not asked.'
      : [
          ...(listedAs === undefined ? [] : [`StellarExpert lists the address as ${listedAs}.`]),
          `StellarExpert does not mark it unsafe${numbered ? '' : ' or list it as needing a memo or holding money for others'}.`,
          ...(listedAs === undefined ? ['It does not list every exchange.'] : []),
        ].join(' '),
  ].join(' ');
}

const errorJson = (error: string): string => printable(JSON.stringify({ error }, null, 2));

async function beforeSending({ before, network, json }: Before, { fetch, sleep }: HorizonIo): Promise<CliResult> {
  try {
    const result = await checkWithdrawal(before, { network, fetch, sleep });
    const notes = [
      ...result.refusals.map((r) => `- ${r.code}: ${r.text}`),
      ...result.warnings.map((w) => `- warning ${w.code}: ${w.text}`),
    ];
    const heading = result.ok ? 'Not refused, but check this first.' : 'Refused: do not send this payment.';
    const text =
      result.ok && notes.length === 0 ? passText(before, network, result.listedAs) : [heading, ...notes].join('\n');
    const out = json ? printable(JSON.stringify(result, null, 2)) : text;
    return { code: result.ok ? 0 : 1, out };
  } catch (error) {
    const reason = messageOf(error).replaceAll(/\s+/g, ' ');
    const text = `The lookup failed and nothing was confirmed: ${reason}`;
    return { code: 2, out: json ? errorJson(text) : text };
  }
}

export async function runMemos(args: string[], io: HorizonIo): Promise<CliResult> {
  let asked: Request | Before;
  try {
    asked = request(args, io.now());
  } catch (error) {
    return args.includes('--json') ? { code: 2, out: errorJson(messageOf(error)) } : usageError(error, MEMOS_USAGE);
  }
  if ('before' in asked) return beforeSending(asked, io);
  try {
    const [account] = asked.accounts;
    if (asked.sendBack !== undefined && account !== undefined)
      return await sendBackResult(account, asked.sendBack, asked, io);
    return { code: 0, out: await read(asked, io) };
  } catch (error) {
    return { code: 1, out: asked.json ? errorJson(messageOf(error)) : messageOf(error) };
  }
}
