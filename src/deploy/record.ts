import { StrKey } from '@stellar/stellar-sdk/base';

export interface DeployedContract {
  id: string;
  wasmHash: string;
  uploadTx: string;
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
}

function contract(value: unknown, what: string): DeployedContract {
  const c = value as Record<string, unknown> | null;
  const { id, wasmHash, uploadTx, deployTx } = c ?? {};
  if (typeof id !== 'string' || !StrKey.isValidContract(id)) throw new Error(`${what}.id must be a contract address.`);
  if (typeof wasmHash !== 'string' || typeof uploadTx !== 'string' || typeof deployTx !== 'string') {
    throw new Error(`${what} needs wasmHash, uploadTx and deployTx.`);
  }
  return { id, wasmHash, uploadTx, deployTx };
}

export function parseDeployments(json: string): Deployments {
  const raw = JSON.parse(json) as Record<string, unknown>;
  const { network, deployedAt, deployer, usdc, transmitter } = raw;
  if (network !== 'testnet') throw new Error('network must be "testnet".');
  if (typeof deployedAt !== 'string' || typeof deployer !== 'string') throw new Error('deployedAt and deployer must be strings.');
  if (typeof usdc !== 'string' || typeof transmitter !== 'string') throw new Error('usdc and transmitter must be contract addresses.');
  return { network, deployedAt, deployer, usdc, transmitter, treasury: contract(raw['treasury'], 'treasury'), receiver: contract(raw['receiver'], 'receiver') };
}
