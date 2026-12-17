import { depositFactoriesOf } from '../deploy/record.ts';
import { deskItems, type DeskItem } from '../demo/demo.ts';
import type { Approver } from '../demo/demo.ts';
import type { Decision } from '../recovery/decide.ts';
import { TESTNET_RPC, type RpcFetch } from '../scan/rpc.ts';
import { scan } from '../scan/scan.ts';
import { mergeDeposits } from '../recovery/load.ts';
import type { Deposit, Treasury } from '../recovery/types.ts';
import type { WebConfig } from './config.ts';
import { addSourceLinks, type IrisLookup } from './iris.ts';

export interface DeskView {
  items: DeskItem[];
  treasury: Treasury;
  deposits: Deposit[];
  fromLedger: number;
  latestLedger: number;
  /** The notes at the foot of the desk. */
  intro: string[];
  /** Set while only the recorded snapshot is shown and the RPC has not answered. */
  recordedOnly?: true;
}

/** The signed approvals loaded from the business's file, the list of keys that count, and Iris. */
export interface Signed {
  approvals?: readonly Decision[];
  approvers?: readonly Approver[];
  lookup?: IrisLookup;
}

/** Sorts the deposits into paid or stray, shows each signed approval the loaded file holds, and links the burns Iris knows. */
export async function arrange(deposits: Deposit[], { customers, treasury, deployments }: WebConfig, { approvals = [], approvers = [], lookup }: Signed = {}): Promise<DeskItem[]> {
  const items = deskItems({ deposits, records: [], customers, treasury, approvals, approvers, depositFactories: depositFactoriesOf(deployments) });
  return lookup ? addSourceLinks(items, lookup) : items;
}

const SNAPSHOT_NOTE = 'The RPC keeps about seven days of events, so older deposits come from a snapshot of the recorded run that the build embeds.';

/** What the desk shows before the RPC answers: the recorded deposits alone. */
export async function snapshotDesk(snapshot: readonly Deposit[], config: WebConfig, signed?: Signed): Promise<DeskView> {
  const ledgers = snapshot.map((d) => d.chain?.ledger ?? 0);
  const deposits = [...snapshot];
  return { items: await arrange(deposits, config, signed), treasury: config.treasury, deposits, fromLedger: Math.min(...ledgers), latestLedger: Math.max(...ledgers), intro: [SNAPSHOT_NOTE], recordedOnly: true };
}

/** Reads the testnet now, adds the recorded snapshot, and sorts every deposit into paid or stray, as the scan and recover commands do. */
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
      'It asks the Circle Iris sandbox for the source burns and keeps its answers in this browser tab. A listed approver can settle a stray here through Freighter. Otherwise the page only reads, and the command line tool does the same.',
    ],
  };
}

/** The status when the testnet read failed: the recorded run is all the desk has. */
export const failureLine = (recordedShown: boolean): string => (recordedShown ? 'The testnet could not be reached, so the desk shows the recorded run.' : 'The testnet could not be reached and the desk has no recorded run to show.');

/** What loading an approvals file did to the strays on the desk. */
export function approvalsNote(name: string, records: readonly Pick<Decision, 'txHash'>[], before: readonly DeskItem[], after: readonly DeskItem[]): string {
  const head = `Read ${String(records.length)} approval records from ${name}. Each signature is checked here against the approvers list.`;
  const look = (item: DeskItem): string => (item.status === 'stray' && item.state !== 'done' ? `${item.state}${item.approval?.signature ?? ''}${item.approval?.verdict ?? ''}` : '');
  const changed = after.filter((item) => item.status === 'stray' && look(item) !== look(before.find((b) => b.deposit.txHash === item.deposit.txHash) ?? item)).length;
  if (changed > 0) return `${head} ${String(changed)} ${changed === 1 ? 'stray now shows an approval' : 'strays now show approvals'}.`;
  const settled = new Set(after.flatMap((item) => (item.status === 'stray' && item.state === 'done' ? [item.deposit.txHash] : [])));
  if (records.length > 0 && records.every((r) => settled.has(r.txHash))) return `${head} Every record is for a stray already settled, so nothing changed.`;
  return `${head} None of them changes a stray on this desk.`;
}

export const statusLine = (view: DeskView): string => view.recordedOnly ? 'Showing the recorded run while the testnet is read.' : `Read ledgers ${String(view.fromLedger)} to ${String(view.latestLedger)} of the Stellar testnet.`;
