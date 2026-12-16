import { isValidContract } from '../strkey.ts';

export interface DeployedContract {
  id: string;
  wasmHash: string;
  /** Absent when the wasm was already installed, so the upload sent no transaction. */
  uploadTx?: string;
  deployTx: string;
}

export interface Deployments {
  network: 'testnet';
  deployedAt: string;
  deployer: string;
  usdc: string;
  transmitter: string;
  treasury: DeployedContract;
  receiver: DeployedContract;
  /** The customer ids issued on this deployment. burn checks against them when no customers file is given. */
  customerIds?: string[];
  /** Why this record matters, for a deployment that was replaced. */
  note?: string;
  /** The earlier deployments this one replaced, oldest first. */
  history?: Omit<Deployments, 'history'>[];
}

function contract(value: unknown, what: string): DeployedContract {
  const c = value as Record<string, unknown> | null;
  const { id, wasmHash, uploadTx, deployTx } = c ?? {};
  if (typeof id !== 'string' || !isValidContract(id)) throw new Error(`${what}.id must be a contract address.`);
  if (typeof wasmHash !== 'string' || typeof deployTx !== 'string' || (uploadTx !== undefined && typeof uploadTx !== 'string')) {
    throw new Error(`${what} needs wasmHash and deployTx, and uploadTx must be a string when present.`);
  }
  return { id, wasmHash, deployTx, ...(uploadTx !== undefined && { uploadTx }) };
}

/** Every treasury deployed, newest first. */
export const treasuriesOf = (record: Deployments): { treasury: string; deployedAt: string }[] =>
  [record, ...(record.history ?? []).toReversed()].map((x) => ({ treasury: x.treasury.id, deployedAt: x.deployedAt }));

export function parseDeployments(json: string): Deployments {
  const raw = JSON.parse(json) as Record<string, unknown>;
  const { network, deployedAt, deployer, usdc, transmitter } = raw;
  if (network !== 'testnet') throw new Error('network must be "testnet".');
  if (typeof deployedAt !== 'string' || typeof deployer !== 'string') throw new Error('deployedAt and deployer must be strings.');
  if (typeof usdc !== 'string' || typeof transmitter !== 'string') throw new Error('usdc and transmitter must be contract addresses.');
  const { customerIds } = raw;
  if (customerIds !== undefined && (!Array.isArray(customerIds) || !customerIds.every((id) => typeof id === 'string' && /^[0-9]+$/.test(id)))) {
    throw new Error('customerIds must be a list of whole-number strings.');
  }
  const { history } = raw;
  if (history !== undefined && !Array.isArray(history)) throw new Error('history must be a list of earlier deployments.');
  const earlier = (history as unknown[] | undefined)?.map((old) => {
    const parsed = parseDeployments(JSON.stringify(old));
    delete parsed.history;
    return parsed;
  });
  const { note } = raw;
  if (note !== undefined && typeof note !== 'string') throw new Error('note must be a string.');
  return { network, deployedAt, deployer, usdc, transmitter, ...(note !== undefined && { note }), treasury: contract(raw['treasury'], 'treasury'), receiver: contract(raw['receiver'], 'receiver'), ...(customerIds && { customerIds: customerIds as string[] }), ...(earlier && { history: earlier }) };
}
