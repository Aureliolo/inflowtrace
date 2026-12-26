import { Account, Asset, Memo, Operation, TransactionBuilder } from '@stellar/stellar-sdk/base';
import { parseUnits } from 'viem';
import { STELLAR_DECIMALS } from '../cctp.ts';
import { formatUsdc, UNIT } from '../recovery/usdc.ts';
import {
  assetOf,
  depositOf,
  memoOf,
  NETWORKS,
  PAYMENT_TYPES,
  type AccountRecord,
  type horizon,
  type HorizonIo,
  type Network,
  type Operation as HorizonOperation,
  type Payment,
} from './horizon.ts';
import { printable, type History, type Owner } from './owner.ts';
import { ownerFrom, readSender } from './rows.ts';

const FEE_STROOPS = '10000';
const VALID_SECONDS = 3600;
const MANY_ADDRESSES = 20;

type Refusal =
  | 'not-found'
  | 'already'
  | 'several'
  | 'muxed'
  | 'closed'
  | 'listed'
  | 'flag'
  | 'shared'
  | 'trustline'
  | 'maybe'
  | 'busy'
  | 'unread';

const QUESTIONED: ReadonlySet<Refusal> = new Set(['muxed', 'listed', 'flag', 'shared']);

export type SendBack =
  | { readonly ok: true; readonly deposit: Payment; readonly owner: Owner; readonly sequence?: string }
  | {
      readonly ok: false;
      readonly code: Refusal;
      readonly text: string;
      readonly link?: string;
      readonly ask: boolean;
      readonly deposit?: Payment;
    };

interface Listing {
  name: string;
  tags?: string[];
}

const utc = (time: string): string => `${time.slice(0, 10)} ${time.slice(11, 16)} UTC`;

const hexOf = (base64: string): string =>
  Array.from(atob(base64), (byte) => byte.charCodeAt(0).toString(16).padStart(2, '0')).join('');

function counted(op: HorizonOperation, network: Network) {
  const asset = assetOf(op, network);
  const { from, to, amount } = op;
  if (!op.transaction_successful || !PAYMENT_TYPES.has(op.type) || asset === undefined) return [];
  if (from === undefined || to === undefined || amount === undefined) return [];
  const { memo_type: type, memo = '' } = op.transaction;
  return [
    {
      from,
      to,
      asset,
      amount: parseUnits(amount, STELLAR_DECIMALS),
      token: BigInt(op.paging_token),
      time: op.created_at,
      hash: op.transaction_hash,
      memo: memoOf(op),
      returns: type === 'return' ? hexOf(memo) : undefined,
    },
  ];
}

type Counted = ReturnType<typeof counted>[number];

const memosIn = (payments: readonly Counted[]): number => new Set(payments.flatMap((p) => p.memo ?? [])).size;

function sharedText(
  payments: readonly Counted[],
  recent: readonly HorizonOperation[],
  sender: string,
  owner: Owner,
): string | undefined {
  const big = payments.filter((p) => p.amount >= UNIT);
  const paid = Map.groupBy(
    big.filter((p) => p.from === sender && p.to !== sender),
    (p) => p.to,
  );
  const used = Math.max(owner.answer === 'shared' ? owner.memos : 0, ...Array.from(paid.values(), memosIn));
  if (used >= 2) return `The sender used ${String(used)} memos at one address, so it may pay for several customers.`;
  const received = memosIn(big.filter((p) => p.to === sender && p.from !== sender));
  if (received >= 2)
    return `The sender receives payments with ${String(received)} different memos, so customers may share it.`;
  if (paid.size > MANY_ADDRESSES)
    return `The sender paid ${String(paid.size)} addresses in its last 200 payments, so customers may share it.`;
  const muxed = recent.some(
    (op) => (op.from === sender && op.from_muxed !== undefined) || (op.to === sender && op.to_muxed !== undefined),
  );
  return muxed ? 'The sender uses muxed addresses, so it may pay for several customers.' : undefined;
}

function listedText({ name, tags = [] }: Listing): string {
  const memo = tags.includes('memo-required') ? ' It needs a memo, and we do not know which one.' : '';
  return `StellarExpert lists the sender as ${printable(name)}. Its customers may share that account.${memo}`;
}

function canReceive({ balances }: AccountRecord, { asset, amount }: Payment, network: Network): boolean {
  if (asset === 'XLM') return true;
  const line = balances.find((b) => b.asset_code === 'USDC' && b.asset_issuer === network.usdcIssuer);
  if (line?.limit === undefined || line.is_authorized === false) return false;
  const units = (text: string): bigint => parseUnits(text, STELLAR_DECIMALS);
  return units(line.limit) - units(line.balance) - units(line.buying_liabilities ?? '0') >= amount;
}

function refusal(code: Refusal, text: string, deposit?: Payment, link?: string): SendBack {
  return {
    ok: false,
    code,
    text,
    ask: QUESTIONED.has(code),
    ...(deposit !== undefined && { deposit }),
    ...(link !== undefined && { link }),
  };
}

export async function checkSendBack(
  ledger: ReturnType<typeof horizon>,
  io: HorizonIo,
  network: Network,
  account: string,
  hash: string,
  history?: History,
): Promise<SendBack> {
  let service = 'Horizon';
  try {
    // The sequence is read first, so a refund sent after this read makes ours fail.
    const pooled = 'passphrase' in network ? await ledger.account(account) : undefined;
    if ('passphrase' in network && pooled === undefined) throw new Error('The pooled account was not read.');
    const found = ((await ledger.paymentsIn(hash)) ?? []).flatMap((op) => {
      const deposit = depositOf(op, account, network);
      return deposit?.memo === null ? [{ deposit, muxed: op.from_muxed }] : [];
    });
    const [first] = found;
    if (!first)
      return refusal(
        'not-found',
        `Horizon shows no deposit of 1 unit or more without a memo to this account in transaction ${hash}.`,
      );
    const { deposit, muxed } = first;
    const sender = await ledger.account(deposit.sender);
    let listing: Listing | undefined;
    if ('directory' in network) {
      service = 'StellarExpert';
      const response = await io.fetch(network.directory + deposit.sender, { method: 'GET', headers: {} });
      if (response.status !== 404) {
        const body = response.ok ? ((await response.json()) as Listing | null) : null;
        if (body === null) throw new Error('StellarExpert did not answer.');
        listing = body;
      }
      service = 'Horizon';
    }
    const recent = (await ledger.recent(deposit.sender)) ?? [];
    const read = await readSender(ledger, account, deposit);
    const owner = ownerFrom(read, deposit.time, [], deposit, history);

    const refuse = (code: Refusal, text: string, link?: string): SendBack => refusal(code, text, deposit, link);
    const payments = recent.flatMap((op) => counted(op, network));
    const later = payments.filter((p) => p.from === account && p.to === deposit.sender && p.token > deposit.token);
    const returns = later.filter((p) => p.returns === deposit.hash);
    const [sent] = returns;
    if (sent) {
      const returned = returns.reduce((sum, p) => (p.asset === deposit.asset ? sum + p.amount : sum), 0n);
      const part =
        sent.asset === deposit.asset && returned < deposit.amount
          ? ` Only ${formatUsdc(returned)} of ${formatUsdc(deposit.amount)} ${deposit.asset} came back.`
          : '';
      return refuse(
        'already',
        `Sent back ${formatUsdc(sent.amount)} ${sent.asset} on ${utc(sent.time)} in transaction ${sent.hash}.${part}`,
        `tx/${sent.hash}`,
      );
    }
    if (found.length > 1)
      return refuse('several', 'This transaction holds several payments to this account. Handle it by hand.');
    if (muxed !== undefined)
      return refuse('muxed', `The sender paid from ${muxed}, one customer of a shared account.`, `account/${muxed}`);
    if (sender === undefined) return refuse('closed', "The sender's account no longer exists.");
    if (listing !== undefined) return refuse('listed', listedText(listing));
    if (sender.data['config.memo_required'] === btoa('1'))
      return refuse('flag', "The sender's account needs a memo, and we do not know which one.");
    const shared = sharedText(payments, recent, deposit.sender, owner);
    if (shared !== undefined) return refuse('shared', shared);
    if (!canReceive(sender, deposit, network))
      return refuse('trustline', `The sender cannot receive ${formatUsdc(deposit.amount)} USDC now.`);
    const maybe = later.find((p) => p.asset === deposit.asset && p.returns === undefined);
    if (maybe)
      return refuse(
        'maybe',
        `This account paid the sender ${formatUsdc(maybe.amount)} ${maybe.asset} on ${utc(maybe.time)}, after the deposit. ` +
          `That may be the refund. Check transaction ${maybe.hash}.`,
        `tx/${maybe.hash}`,
      );
    if (!recent.some((op) => op.paging_token === String(deposit.token)))
      return refuse(
        'busy',
        "The sender's recent payments do not include this deposit, so an earlier refund could be missed.",
      );
    return { ok: true, deposit, owner, ...(pooled && { sequence: pooled.sequence }) };
  } catch {
    return refusal('unread', `${service} gave no answer, so the check is not finished.`);
  }
}

export function refundXdr(
  deposit: Payment,
  account: string,
  sequence: string,
  network: typeof NETWORKS.testnet,
  now: Date,
): string {
  const asset = deposit.asset === 'XLM' ? Asset.native() : new Asset('USDC', network.usdcIssuer);
  return new TransactionBuilder(new Account(account, sequence), {
    fee: FEE_STROOPS,
    networkPassphrase: network.passphrase,
    timebounds: { minTime: 0, maxTime: Math.floor(now.getTime() / 1000) + VALID_SECONDS },
  })
    .addOperation(Operation.payment({ destination: deposit.sender, asset, amount: formatUsdc(deposit.amount) }))
    .addMemo(Memo.return(deposit.hash))
    .build()
    .toXdr();
}

export function unsignedOf(
  { deposit, sequence }: Extract<SendBack, { ok: true }>,
  account: string,
  network: Network,
  now: Date,
): { xdr: string; note: string } | undefined {
  if (!('passphrase' in network) || sequence === undefined) return undefined;
  const until = utc(new Date(now.getTime() + VALID_SECONDS * 1000).toISOString());
  return {
    xdr: refundXdr(deposit, account, sequence, network, now),
    note: `Valid until ${until}. Sign it with the pooled account. If that account sends anything else first, this transaction fails and nothing moves.`,
  };
}

export const headingOf = (result: SendBack): string => {
  if (result.ok) return 'No sign against a refund';
  return result.code === 'already' ? 'Sent back' : 'Do not refund yet';
};

export function passLines(
  { deposit, owner }: Extract<SendBack, { ok: true }>,
  network: Network,
  possibleFrom = 0,
): string[] {
  const lines = [
    `The sender's account exists and can receive ${deposit.asset}. It does not ask for a memo.`,
    'directory' in network
      ? 'StellarExpert does not list it.'
      : 'StellarExpert lists mainnet accounts only, so it was not asked.',
    `Its last 200 payments show no sign of several customers. Since the deposit, this account has sent it no ${deposit.asset}, apart from any refund whose return memo names another transaction.`,
    'This is not proof. An exchange that nobody has listed can pass. Check your own books first. This check does not see claimable balances or refunds from or to other accounts.',
  ];
  if (owner.answer === 'likely' || (owner.answer === 'possible' && owner.earlier >= possibleFrom))
    lines.push(
      `The sender used memo ${printable(JSON.stringify(owner.owner ?? ''))} before. Crediting that customer may be the better step. Ask first.`,
    );
  return lines;
}

export const fieldsOf = ({ sender, asset, amount, hash }: Payment) =>
  [
    ['Pay to', sender],
    ['Asset', asset],
    ['Amount', formatUsdc(amount)],
    ['Return memo', hash],
  ] as const;

export const MAINNET_NEXT =
  'Enter these in your own system. The return memo marks this deposit as sent back. Inflowtrace builds no mainnet transaction.';

export const questionOf = ({ time, amount, asset, hash }: Payment, sender: string): string =>
  `On ${utc(time)} we received ${formatUsdc(amount)} ${asset} with no memo from your account ${sender}, transaction ${hash}. ` +
  'Which of your customers sent it, and which memo should a refund carry?';
