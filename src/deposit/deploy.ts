import {
  createPublicClient,
  createWalletClient,
  parseAbi,
  type Abi,
  type Account,
  type Hex,
  type Transport,
} from 'viem';
import { CHAINS, STELLAR_DOMAIN, type ChainName } from '../burn/chains.ts';
import { MAX_FAST_BPS } from '../burn/fee.ts';
import { depositFactoryOn, FACTORY_FIELD, type Deployments } from '../deploy/record.ts';
import { receiverBytes32 } from '../watch/reader.ts';
import { MIN_SWEEP } from './sweep.ts';

const initCodeHash = parseAbi(['function DEPOSIT_INIT_CODE_HASH() view returns (bytes32)']);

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

export async function deployFactory(
  record: Deployments,
  artifact: FactoryArtifact,
  account: Account,
  transport: Transport,
  replace = false,
  network: ChainName = 'ethereum-sepolia',
): Promise<Deployments> {
  const chain = CHAINS[network];
  const existing = depositFactoryOn(record, network);
  if (existing && !replace)
    throw new Error(
      `A deposit factory is already recorded on ${network} at ${existing.address}. Pass --replace to deploy a new one and keep the old one in the history.`,
    );
  const client = createPublicClient({ chain: chain.viemChain, transport });
  const wallet = createWalletClient({ account, chain: chain.viemChain, transport });
  const deployTx = await wallet.deployContract({
    abi: artifact.abi,
    bytecode: artifact.bytecode,
    args: [
      chain.usdc,
      chain.tokenMessenger,
      STELLAR_DOMAIN,
      receiverBytes32(record.receiver.id),
      MAX_FAST_BPS,
      MIN_SWEEP,
    ],
  });
  const receipt = await client.waitForTransactionReceipt({ hash: deployTx });
  if (receipt.status !== 'success' || !receipt.contractAddress)
    throw new Error(`The factory deploy ${deployTx} did not succeed.`);
  const hash = await client.readContract({
    address: receipt.contractAddress,
    abi: initCodeHash,
    functionName: 'DEPOSIT_INIT_CODE_HASH',
  });
  const previous = { ...record };
  delete previous.history;
  delete previous.customerIds;
  for (const other of Object.keys(FACTORY_FIELD) as ChainName[])
    if (other !== network) Reflect.deleteProperty(previous, FACTORY_FIELD[other]);
  const replaced = existing ? { history: [...(record.history ?? []), previous] } : {};
  return {
    ...record,
    ...replaced,
    [FACTORY_FIELD[network]]: { address: receipt.contractAddress, initCodeHash: hash, deployTx },
  };
}
