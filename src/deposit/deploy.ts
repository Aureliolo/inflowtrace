import { createPublicClient, createWalletClient, parseAbi, type Abi, type Account, type Hex, type Transport } from 'viem';
import { CHAINS, STELLAR_DOMAIN } from '../burn/chains.ts';
import { MAX_FAST_BPS } from '../burn/fee.ts';
import type { Deployments } from '../deploy/record.ts';
import { receiverBytes32 } from '../watch/reader.ts';
import { MIN_SWEEP } from './sweep.ts';

const CHAIN = CHAINS['ethereum-sepolia'];
const initCodeHash = parseAbi(['function DEPOSIT_INIT_CODE_HASH() view returns (bytes32)']);

/** The part of Hardhat's artifact the deploy needs. */
export interface FactoryArtifact {
  abi: Abi;
  bytecode: Hex;
}

export function parseArtifact(text: string): FactoryArtifact {
  const { abi, bytecode } = JSON.parse(text) as Partial<FactoryArtifact>;
  if (!Array.isArray(abi) || typeof bytecode !== 'string' || !/^0x[0-9a-f]+$/i.test(bytecode)) {
    throw new Error('The artifact has no abi and bytecode. Run npm run build:evm first.');
  }
  return { abi, bytecode: bytecode };
}

/** Deploys the factory on Ethereum Sepolia, set to burn to this record's receiver, and returns the record with it added. */
export async function deployFactory(record: Deployments, artifact: FactoryArtifact, account: Account, transport: Transport, replace = false): Promise<Deployments> {
  if (record.depositFactory && !replace) throw new Error(`A deposit factory is already recorded at ${record.depositFactory.address}. Pass --replace to deploy a new one and keep the old one in the history.`);
  const client = createPublicClient({ chain: CHAIN.viemChain, transport });
  const wallet = createWalletClient({ account, chain: CHAIN.viemChain, transport });
  const deployTx = await wallet.deployContract({
    abi: artifact.abi,
    bytecode: artifact.bytecode,
    args: [CHAIN.usdc, CHAIN.tokenMessenger, STELLAR_DOMAIN, receiverBytes32(record.receiver.id), MAX_FAST_BPS, MIN_SWEEP],
  });
  const receipt = await client.waitForTransactionReceipt({ hash: deployTx });
  if (receipt.status !== 'success' || !receipt.contractAddress) throw new Error(`The factory deploy ${deployTx} did not succeed.`);
  const hash = await client.readContract({ address: receipt.contractAddress, abi: initCodeHash, functionName: 'DEPOSIT_INIT_CODE_HASH' });
  const previous = { ...record };
  delete previous.history;
  delete previous.customerIds;
  const replaced = record.depositFactory ? { history: [...(record.history ?? []), previous] } : {};
  return { ...record, ...replaced, depositFactory: { address: receipt.contractAddress, initCodeHash: hash, deployTx } };
}
