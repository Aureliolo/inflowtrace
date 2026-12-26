import { depositFactoriesOf, type Deployments } from '../deploy/record.ts';
import { deskItems, type DeskItem } from '../desk/items.ts';
import type { Approver } from '../desk/items.ts';
import type { Decision } from '../recovery/decide.ts';
import { withDecisions } from '../scan/decisions.ts';
import { TESTNET_RPC, type RpcFetch } from '../scan/rpc.ts';
import { afterCredit, depositsJson, scan, type Lookups } from '../scan/scan.ts';
import { mergeDeposits, parseDeposits } from '../recovery/load.ts';
import type { Deposit, Treasury } from '../recovery/types.ts';
import { cachePut } from './cache.ts';
import type { WebConfig } from './config.ts';
import { updatedText } from './home.ts';
import { dateOf, dayOf, settlingTreasury } from './payments.ts';
import { issuedBy } from './unmatched.ts';
import { icon } from './icons.ts';
import { addSourceLinks, type IrisLookup, type KeyValueStore } from './iris.ts';

export interface DeskView {
  items: DeskItem[];
  treasury: Treasury;
  deposits: Deposit[];
  fromLedger: number;
  latestLedger: number;
  intro: string[];
  recordedOnly?: true;
  savedAt?: number;
  movedFrom?: number;
  unread?: boolean;
}

export interface Signed {
  approvals?: readonly Decision[];
  approvers?: readonly Approver[];
  lookup?: IrisLookup;
}

export async function arrange(
  deposits: Deposit[],
  { customers, treasury, deployments }: WebConfig,
  { approvals = [], approvers = [], lookup }: Signed = {},
): Promise<DeskItem[]> {
  const items = deskItems({
    deposits,
    records: [],
    customers,
    treasury,
    approvals,
    approvers,
    depositFactories: depositFactoriesOf(deployments),
    issued: (d) => issuedBy(deployments, settlingTreasury(d, deployments)),
  });
  return lookup ? addSourceLinks(items, lookup) : items;
}

const SNAPSHOT_NOTE =
  'The RPC keeps about seven days of events, so older deposits come from a snapshot of the recorded run that the build embeds.';

export async function snapshotDesk(
  snapshot: readonly Deposit[],
  config: WebConfig,
  signed?: Signed,
): Promise<DeskView> {
  const ledgers = snapshot.map((d) => d.chain?.ledger ?? 0);
  const deposits = [...snapshot];
  return {
    items: await arrange(deposits, config, signed),
    treasury: config.treasury,
    deposits,
    fromLedger: Math.min(...ledgers),
    latestLedger: Math.max(...ledgers),
    intro: [SNAPSHOT_NOTE],
    recordedOnly: true,
  };
}

// The scan counts approvals only for the deposits inside its event window.
async function recounted(
  fetchFn: RpcFetch,
  rpcUrl: string,
  deployments: Deployments,
  deposits: Deposit[],
  live: ReadonlySet<string>,
): Promise<Deposit[]> {
  let all = deposits;
  for (const record of [deployments, ...(deployments.history ?? [])]) {
    if ((record.approverLimit ?? record.pqApproverLimit) === undefined) continue;
    const treasury = record.treasury.id;
    const old = all.filter((d) => !live.has(d.txHash) && settlingTreasury(d, deployments) === treasury);
    if (old.length === 0) continue;
    const read = new Map((await withDecisions(fetchFn, rpcUrl, treasury, old)).map((d) => [d.txHash, d]));
    all = all.map((d) => read.get(d.txHash) ?? d);
  }
  return all;
}

interface LoadOptions {
  rpcUrl?: string | undefined;
  signed?: Signed | undefined;
  snapshot?: readonly Deposit[];
  recentLedgers?: number | undefined;
  lookups?: Lookups | undefined;
  fromLedger?: number;
}

export async function loadDesk(
  fetchFn: RpcFetch,
  config: WebConfig,
  { rpcUrl = TESTNET_RPC, signed, snapshot = [], recentLedgers, lookups, fromLedger }: LoadOptions = {},
): Promise<DeskView> {
  const { deployments, treasury } = config;
  const read = await scan(fetchFn, {
    rpcUrl,
    usdc: deployments.usdc,
    treasury: deployments.treasury.id,
    receiver: deployments.receiver.id,
    recentLedgers,
    lookups,
    fromLedger,
  });
  const recorded = snapshot.map((deposit) => {
    const { chain, txHash } = deposit;
    if (!chain) return deposit;
    const cctp = chain.cctp;
    const live = read.settlements.get(cctp ? `${String(cctp.sourceDomain)}:${cctp.nonce}` : txHash);
    return live && live.txHash !== chain.settled?.txHash
      ? { ...deposit, chain: { ...chain, settled: afterCredit(chain.settled, live) } }
      : deposit;
  });
  const recordedTo = Math.max(...snapshot.map((d) => d.chain?.ledger ?? 0));
  const live = new Set(read.deposits.map((d) => d.txHash));
  const deposits = await recounted(fetchFn, rpcUrl, deployments, mergeDeposits(recorded, read.deposits), live);
  return {
    items: await arrange(deposits, config, signed),
    treasury,
    deposits,
    fromLedger: read.fromLedger,
    latestLedger: read.latestLedger,
    unread: read.fromLedger > recordedTo + 1,
    ...(read.movedFrom !== undefined && { movedFrom: read.movedFrom }),
    intro: [
      `Read live from the Stellar testnet. Receiver ${deployments.receiver.id}. Treasury ${deployments.treasury.id}.`,
      SNAPSHOT_NOTE,
      'It asks the Circle Iris sandbox for the sending transactions and keeps its answers in this browser. ' +
        'A listed approver can settle an unmatched deposit here through Varial (formerly Freighter). ' +
        'Otherwise the page only reads, and the command line tool does the same.',
    ],
  };
}

// A node behind the same address can be a few ledgers late, so the next read starts a little before the last one ended.
const OVERLAP = 20;

const sameDeposits = (a: readonly Deposit[], b: readonly Deposit[]): boolean => {
  const sorted = (deposits: readonly Deposit[]): string =>
    deposits
      .map((deposit) => depositsJson([deposit]))
      .sort()
      .join('');
  return sorted(a) === sorted(b);
};

export async function readNewer(
  fetchFn: RpcFetch,
  config: WebConfig,
  view: DeskView,
  signed?: Signed,
): Promise<{ view: DeskView; changed: boolean }> {
  const from = view.latestLedger - OVERLAP;
  const next = await loadDesk(fetchFn, config, { signed, snapshot: view.deposits, fromLedger: from });
  return {
    view: { ...next, fromLedger: view.fromLedger, unread: view.unread ?? false },
    changed: !sameDeposits(view.deposits, next.deposits),
  };
}

export const recordedAt = (view: Pick<DeskView, 'deposits'>): number =>
  Math.max(0, ...view.deposits.map((d) => d.ledgerTime));

export const isSaved = (view: Pick<DeskView, 'recordedOnly' | 'savedAt'>): boolean =>
  view.recordedOnly === true || view.savedAt !== undefined;

export const asSaved = (view: DeskView, readAt: number): DeskView =>
  isSaved(view) ? view : { ...view, savedAt: readAt };

export function savedNote(view: Pick<DeskView, 'recordedOnly' | 'savedAt' | 'deposits'>): string {
  const from =
    view.recordedOnly === true ? `, last deposit ${dateOf(recordedAt(view))}` : ` from ${dateOf(view.savedAt ?? 0)}`;
  return `${icon('clock')}<span>Saved data${from} UTC. Updating.</span>`;
}

interface Kept {
  readAt: number;
  held?: string;
  fromLedger: number;
  latestLedger: number;
  intro: string[];
  deposits: string;
}

const keptKey = ({ deployments }: WebConfig): string => `desk-read:${deployments.treasury.id}`;

export function keepDesk(
  store: KeyValueStore,
  config: WebConfig,
  { fromLedger, latestLedger, intro, deposits }: DeskView,
  readAt: number,
  held?: bigint,
): void {
  const kept: Kept = {
    readAt,
    ...(held !== undefined && { held: String(held) }),
    fromLedger,
    latestLedger,
    intro,
    deposits: depositsJson(deposits),
  };
  cachePut(store, keptKey(config), JSON.stringify(kept));
}

export async function savedDesk(
  store: KeyValueStore,
  config: WebConfig,
  signed?: Omit<Signed, 'lookup'>,
): Promise<{ view: DeskView; held?: bigint } | undefined> {
  try {
    const raw = store.getItem(keptKey(config));
    if (raw === null) return undefined;
    const { readAt, held, deposits: json, ...read } = JSON.parse(raw) as Kept;
    const deposits = parseDeposits(json);
    const view = {
      ...read,
      deposits,
      items: await arrange(deposits, config, signed),
      treasury: config.treasury,
      savedAt: readAt,
    };
    return { view, ...(held !== undefined && { held: BigInt(held) }) };
  } catch {
    return undefined;
  }
}

const recordedDay = (time: number): string => (time > 0 ? ` from ${dayOf(time)}` : '');
const savedLine = (time: number): string => `The live read failed. Last saved data${recordedDay(time)}.`;

export const offlineHtml = (message: string): string =>
  `${icon('alert')}<span>${message}</span><button class="btn" type="button" data-retry>Retry</button>`;
export const staleNotice = (readAt = 0): string => offlineHtml(savedLine(readAt));

export const noDataHtml = (online: boolean): string =>
  `<div class="empty" role="status">${icon('alert')}<b>Test mode ${online ? 'data did not load' : 'needs a connection'}</b>` +
  '<span>There is no saved data to show yet. The page tries again by itself.</span>' +
  '<button class="btn" type="button" data-retry>Retry</button></div>';

export const recordedNotice = (view: Pick<DeskView, 'deposits'>): string => offlineHtml(savedLine(recordedAt(view)));

export const viewOf = (hash: string, views: readonly string[]): string => (views.includes(hash) ? hash : 'home');
export const failureLine = (shown: Pick<DeskView, 'recordedOnly'> | undefined): string => {
  if (shown === undefined) return 'The live read failed and the desk has no saved data to show.';
  return shown.recordedOnly === true
    ? 'The live read failed.'
    : 'The live read failed, so the desk keeps what it read last.';
};

export function approvalsNote(
  name: string,
  records: readonly Pick<Decision, 'txHash'>[],
  before: readonly DeskItem[],
  after: readonly DeskItem[],
): string {
  const head = `Read ${String(records.length)} approval records from ${name}. Each signature is checked here against the approvers list.`;
  const look = (item: DeskItem): string =>
    item.status === 'stray' && item.state !== 'done'
      ? `${item.state}${item.approval?.signature ?? ''}${item.approval?.verdict ?? ''}`
      : '';
  const split = after.filter(
    (item) => item.status === 'stray' && item.state !== 'done' && item.disagreement !== undefined,
  ).length;
  const disagree =
    split > 0 ? ` On ${String(split)} unmatched ${split === 1 ? 'deposit' : 'deposits'} the approvers disagree.` : '';
  const changed = after.filter(
    (item) =>
      item.status === 'stray' &&
      item.disagreement === undefined &&
      look(item) !== look(before.find((b) => b.deposit.txHash === item.deposit.txHash) ?? item),
  ).length;
  if (changed > 0)
    return `${head} ${String(changed)} ${changed === 1 ? 'unmatched deposit now shows an approval' : 'unmatched deposits now show approvals'}.${disagree}`;
  if (disagree !== '') return `${head}${disagree}`;
  const settled = new Set(
    after.flatMap((item) => (item.status === 'stray' && item.state === 'done' ? [item.deposit.txHash] : [])),
  );
  if (records.length > 0 && records.every((r) => settled.has(r.txHash)))
    return `${head} Every record is for a deposit already resolved, so nothing changed.`;
  return `${head} None of them changes an unmatched deposit on this desk.`;
}

export const statusLine = (view: DeskView, shownAt: number): string =>
  isSaved(view) ? '' : `${icon('clock')}${updatedText(shownAt)}`;
