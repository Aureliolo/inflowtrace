import { depositFactoriesOf } from '../deploy/record.ts';
import { deskItems, type DeskItem } from '../demo/demo.ts';
import type { Approver } from '../demo/demo.ts';
import type { Decision } from '../recovery/decide.ts';
import { TESTNET_RPC, type RpcFetch } from '../scan/rpc.ts';
import { scan } from '../scan/scan.ts';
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

/** Reads the testnet now and sorts every deposit into paid or stray, as the scan and recover commands do. */
export async function loadDesk(fetchFn: RpcFetch, config: WebConfig, rpcUrl: string = TESTNET_RPC, signed?: Signed): Promise<DeskView> {
  const { deployments, treasury } = config;
  const { deposits, fromLedger, latestLedger } = await scan(fetchFn, { rpcUrl, usdc: deployments.usdc, treasury: deployments.treasury.id, receiver: deployments.receiver.id });
  return {
    items: await arrange(deposits, config, signed),
    treasury,
    deposits,
    fromLedger,
    latestLedger,
    intro: [
      `Read live from the Stellar testnet. Receiver ${deployments.receiver.id}. Treasury ${deployments.treasury.id}.`,
      'The RPC keeps about seven days of events, so older deposits are not shown.',
      'It asks the Circle Iris sandbox for the source burns and keeps its answers in this browser tab. A listed approver can settle a stray here through Freighter. Otherwise the page only reads, and the command line tool does the same.',
    ],
  };
}

export const statusLine = (view: DeskView): string => `Read ledgers ${String(view.fromLedger)} to ${String(view.latestLedger)} of the Stellar testnet.`;
