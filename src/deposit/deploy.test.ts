import { custom, decodeAbiParameters, getAddress, parseTransaction, type Hex } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { describe, expect, it } from 'vitest';
import { DEPLOYMENTS } from '../live/fake.ts';
import { receiverBytes32 } from '../watch/reader.ts';
import { MIN_SWEEP } from './sweep.ts';
import { deployFactory, parseArtifact } from './deploy.ts';

const HASH = `0x${'ab'.repeat(32)}` as const;
const INIT = `0x${'cd'.repeat(32)}` as const;
const FACTORY = getAddress(`0x${'12'.repeat(20)}`);
const account = privateKeyToAccount('0x0123456789012345678901234567890123456789012345678901234567890123');
const ctor = [
  { name: 'usdc', type: 'address' }, { name: 'messenger', type: 'address' }, { name: 'domain', type: 'uint32' },
  { name: 'receiver', type: 'bytes32' }, { name: 'bps', type: 'uint256' }, { name: 'min', type: 'uint256' },
] as const;
const artifact = { abi: [{ type: 'constructor', inputs: ctor, stateMutability: 'nonpayable' }] as const, bytecode: '0x6000' as Hex };

function chain(status = '0x1') {
  const sent: Hex[] = [];
  const transport = custom({
    request({ method, params }: { method: string; params?: unknown }) {
      switch (method) {
        case 'eth_chainId': return Promise.resolve('0xaa36a7');
        case 'eth_getTransactionCount': return Promise.resolve('0x0');
        case 'eth_estimateGas': return Promise.resolve('0x30d40');
        case 'eth_maxPriorityFeePerGas': return Promise.resolve('0x1');
        case 'eth_gasPrice': return Promise.resolve('0x3b9aca00');
        case 'eth_getBlockByNumber': return Promise.resolve({ number: '0x1', baseFeePerGas: '0x3b9aca00', timestamp: '0x1', transactions: [] });
        case 'eth_sendRawTransaction': sent.push((params as Hex[])[0] ?? '0x'); return Promise.resolve(HASH);
        case 'eth_call': return Promise.resolve(INIT);
        case 'eth_getTransactionReceipt': return Promise.resolve({ transactionHash: HASH, status, blockNumber: '0x1', blockHash: HASH, transactionIndex: '0x0', from: '0x0', to: null, cumulativeGasUsed: '0x1', gasUsed: '0x1', effectiveGasPrice: '0x1', logs: [], logsBloom: '0x0', type: '0x2', contractAddress: FACTORY });
        default: return Promise.reject(new Error(`unexpected ${method}`));
      }
    },
  });
  return { transport, sent };
}

describe('deployFactory', () => {
  it('deploys with the Sepolia USDC and messenger, domain 27, our receiver, 10 bps and the 1 USDC minimum, and records it', async () => {
    const { transport, sent } = chain();
    const record = await deployFactory(DEPLOYMENTS, artifact, account, transport);
    expect(record.depositFactory).toEqual({ address: FACTORY, initCodeHash: INIT, deployTx: HASH });
    const data = parseTransaction(sent[0] ?? '0x').data ?? '0x';
    const args = decodeAbiParameters(ctor, `0x${data.slice(6)}` as Hex);
    expect(args).toEqual([getAddress('0x1c7D4B196Cb0C7B01d743Fbc6116a902379C7238'), getAddress('0x8FE6B999Dc680CcFDD5Bf7EB0974218be2542DAA'), 27, receiverBytes32(DEPLOYMENTS.receiver.id), 10n, MIN_SWEEP]);
  });

  it('refuses to deploy a second factory over a recorded one', async () => {
    const recorded = { ...DEPLOYMENTS, depositFactory: { address: FACTORY, initCodeHash: INIT, deployTx: HASH } };
    await expect(deployFactory(recorded, artifact, account, chain().transport)).rejects.toThrow('already recorded');
  });

  it('throws when the deploy is mined as a failure', async () => {
    await expect(deployFactory(DEPLOYMENTS, artifact, account, chain('0x0').transport)).rejects.toThrow('did not succeed');
  });
});

describe('parseArtifact', () => {
  it('reads the abi and bytecode and refuses anything else', () => {
    expect(parseArtifact(JSON.stringify(artifact))).toEqual(artifact);
    expect(() => parseArtifact('{}')).toThrow('build:evm');
  });
});
