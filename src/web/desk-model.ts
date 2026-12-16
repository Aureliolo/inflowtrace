import { depositFactoriesOf } from '../deploy/record.ts';
import { deskItems, type DeskItem } from '../demo/demo.ts';
import { TESTNET_RPC, type RpcFetch } from '../scan/rpc.ts';
import { scan } from '../scan/scan.ts';
import type { Treasury } from '../recovery/types.ts';
import type { WebConfig } from './config.ts';

export interface DeskView {
  items: DeskItem[];
  treasury: Treasury;
  fromLedger: number;
  latestLedger: number;
  /** The notes at the foot of the desk. */
  intro: string[];
}

/** Reads the testnet now and sorts every deposit into paid or stray, as the scan and recover commands do. */
export async function loadDesk(fetchFn: RpcFetch, { deployments, customers, treasury }: WebConfig, rpcUrl: string = TESTNET_RPC): Promise<DeskView> {
  const { deposits, fromLedger, latestLedger } = await scan(fetchFn, { rpcUrl, usdc: deployments.usdc, treasury: deployments.treasury.id, receiver: deployments.receiver.id });
  return {
    items: deskItems({ deposits, records: [], customers, treasury, depositFactories: depositFactoriesOf(deployments) }),
    treasury,
    fromLedger,
    latestLedger,
    intro: [
      `Read live from the Stellar testnet. Receiver ${deployments.receiver.id}. Treasury ${deployments.treasury.id}.`,
      'The RPC keeps about seven days of events, so older deposits are not shown.',
      'This page only reads. A decision is signed by a listed approver with the command line tool.',
    ],
  };
}

export const statusLine = (view: DeskView): string => `Read ledgers ${String(view.fromLedger)} to ${String(view.latestLedger)} of the Stellar testnet.`;
