import { depositFactoriesOf } from '../deploy/record.ts';
import { deskItems, type DeskItem } from '../demo/demo.ts';
import type { Approver } from '../demo/demo.ts';
import type { Decision } from '../recovery/decide.ts';
import { TESTNET_RPC, type RpcFetch } from '../scan/rpc.ts';
import { scan } from '../scan/scan.ts';
import { mergeDeposits } from '../recovery/load.ts';
import type { Deposit, Treasury } from '../recovery/types.ts';
import type { WebConfig } from './config.ts';
import { updatedText } from './home.ts';
import { icon } from './icons.ts';
import { addSourceLinks, type IrisLookup } from './iris.ts';

export interface DeskView {
  items: DeskItem[];
  treasury: Treasury;
  deposits: Deposit[];
  fromLedger: number;
  latestLedger: number;
  intro: string[];
  recordedOnly?: true;
}

export interface Signed {
  approvals?: readonly Decision[];
  approvers?: readonly Approver[];
  lookup?: IrisLookup;
}

export async function arrange(deposits: Deposit[], { customers, treasury, deployments }: WebConfig, { approvals = [], approvers = [], lookup }: Signed = {}): Promise<DeskItem[]> {
  const items = deskItems({ deposits, records: [], customers, treasury, approvals, approvers, depositFactories: depositFactoriesOf(deployments) });
  return lookup ? addSourceLinks(items, lookup) : items;
}

const SNAPSHOT_NOTE = 'The RPC keeps about seven days of events, so older deposits come from a snapshot of the recorded run that the build embeds.';

export async function snapshotDesk(snapshot: readonly Deposit[], config: WebConfig, signed?: Signed): Promise<DeskView> {
  const ledgers = snapshot.map((d) => d.chain?.ledger ?? 0);
  const deposits = [...snapshot];
  return { items: await arrange(deposits, config, signed), treasury: config.treasury, deposits, fromLedger: Math.min(...ledgers), latestLedger: Math.max(...ledgers), intro: [SNAPSHOT_NOTE], recordedOnly: true };
}

export async function loadDesk(fetchFn: RpcFetch, config: WebConfig, rpcUrl: string = TESTNET_RPC, signed?: Signed, snapshot: readonly Deposit[] = []): Promise<DeskView> {
  const { deployments, treasury } = config;
  const read = await scan(fetchFn, { rpcUrl, usdc: deployments.usdc, treasury: deployments.treasury.id, receiver: deployments.receiver.id });
  const deposits = mergeDeposits(snapshot, read.deposits);
  return {
    items: await arrange(deposits, config, signed),
    treasury,
    deposits,
    fromLedger: read.fromLedger,
    latestLedger: read.latestLedger,
    intro: [
      `Read live from the Stellar testnet. Receiver ${deployments.receiver.id}. Treasury ${deployments.treasury.id}.`,
      SNAPSHOT_NOTE,
      'It asks the Circle Iris sandbox for the source burns and keeps its answers in this browser tab. A listed approver can settle an unmatched deposit here through Freighter. Otherwise the page only reads, and the command line tool does the same.',
    ],
  };
}

export const HOSTED_RELAYER = 'GB6RFYBGQZ2MILVM4ASOKGZYZ3LTLV2XTF75SMS5LFWWYHASDTFH7UVN';

export function relayerLine(deposits: readonly Deposit[], nowMs: number, relayers: readonly string[], sandbox: readonly Deposit[] = []): string {
  const delivered = [...deposits, ...sandbox].filter((d) => relayers.includes(d.chain?.cctp?.deliveredBy ?? '')).map((d) => d.ledgerTime);
  if (delivered.length === 0) return 'Relayer: no delivery recorded yet';
  const minutes = Math.max(0, Math.floor((nowMs / 1000 - Math.max(...delivered)) / 60));
  const hours = Math.floor(minutes / 60);
  const days = Math.floor(hours / 24);
  const ago = minutes < 1 ? 'just now' : minutes < 60 ? `${String(minutes)} min ago` : hours < 24 ? `${String(hours)} h ago` : `${String(days)} ${days === 1 ? 'day' : 'days'} ago`;
  return `Relayer: last delivery ${ago}`;
}

export const viewOf = (hash: string, views: readonly string[]): string => (views.includes(hash) ? hash : 'home');
export const failureLine = (recordedShown: boolean): string => (recordedShown ? 'The testnet could not be reached, so the desk shows the recorded run.' : 'The testnet could not be reached and the desk has no recorded run to show.');

export function approvalsNote(name: string, records: readonly Pick<Decision, 'txHash'>[], before: readonly DeskItem[], after: readonly DeskItem[]): string {
  const head = `Read ${String(records.length)} approval records from ${name}. Each signature is checked here against the approvers list.`;
  const look = (item: DeskItem): string => (item.status === 'stray' && item.state !== 'done' ? `${item.state}${item.approval?.signature ?? ''}${item.approval?.verdict ?? ''}` : '');
  const changed = after.filter((item) => item.status === 'stray' && look(item) !== look(before.find((b) => b.deposit.txHash === item.deposit.txHash) ?? item)).length;
  if (changed > 0) return `${head} ${String(changed)} ${changed === 1 ? 'unmatched deposit now shows an approval' : 'unmatched deposits now show approvals'}.`;
  const settled = new Set(after.flatMap((item) => (item.status === 'stray' && item.state === 'done' ? [item.deposit.txHash] : [])));
  if (records.length > 0 && records.every((r) => settled.has(r.txHash))) return `${head} Every record is for a deposit already resolved, so nothing changed.`;
  return `${head} None of them changes an unmatched deposit on this desk.`;
}

export const statusLine = (view: DeskView, shownAt: number): string => (view.recordedOnly ? 'Showing the recorded run. Live testnet data is loading, so the numbers will change.' : `${icon('clock')}${updatedText(shownAt)}`);