import { custom, decodeAbiParameters, getAddress, parseTransaction, type Hex } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { describe, expect, it } from 'vitest';
import { depositFactoriesOf } from '../deploy/record.ts';
import { DEPLOYMENTS } from '../live/fake.ts';
import { receiverBytes32 } from '../watch/reader.ts';
import { NODE_STUBS, receiptOf } from './rpc-stubs.ts';
import { MIN_SWEEP } from './sweep.ts';
import { deployFactory, parseArtifact } from './deploy.ts';

const HASH = `0x${'ab'.repeat(32)}` as const;
const INIT = `0x${'cd'.repeat(32)}` as const;
const FACTORY = getAddress(`0x${'12'.repeat(20)}`);
const account = privateKeyToAccount('0x0123456789012345678901234567890123456789012345678901234567890123');
const ctor = [
  { name: 'usdc', type: 'address' },
  { name: 'messenger', type: 'address' },
  { name: 'domain', type: 'uint32' },
  { name: 'receiver', type: 'bytes32' },
  { name: 'bps', type: 'uint256' },
  { name: 'min', type: 'uint256' },
] as const;
const artifact = {
  abi: [{ type: 'constructor', inputs: ctor, stateMutability: 'nonpayable' }] as const,
  bytecode: '0x6000' as Hex,
};

function chain(status = '0x1') {
  const sent: Hex[] = [];
  const transport = custom({
    request({ method, params }: { method: string; params?: unknown }) {
      if (method === 'eth_sendRawTransaction') sent.push((params as Hex[])[0] ?? '0x');
      const answers: Record<string, unknown> = {
        ...NODE_STUBS,
        eth_sendRawTransaction: HASH,
        eth_call: INIT,
        eth_getTransactionReceipt: receiptOf(HASH, status, FACTORY),
      };
      return method in answers ? Promise.resolve(answers[method]) : Promise.reject(new Error(`unexpected ${method}`));
    },
  });
  return { transport, sent };
}

describe('deployFactory', () => {
  it('deploys with the Sepolia USDC and messenger, domain 27, our receiver, 10 bps and the 1 USDC minimum, and records it', async () => {
    const { transport, sent } = chain();
    const record = await deployFactory(DEPLOYMENTS, artifact, account, transport);
    expect(record.depositFactory).toEqual({ address: FACTORY, initCodeHash: INIT, deployTx: HASH });
    expect(parseTransaction(sent[0] ?? '0x').chainId).toBe(11155111);
    const data = parseTransaction(sent[0] ?? '0x').data ?? '0x';
    const args = decodeAbiParameters(ctor, `0x${data.slice(6)}`);
    expect(args).toEqual([
      getAddress('0x1c7D4B196Cb0C7B01d743Fbc6116a902379C7238'),
      getAddress('0x8FE6B999Dc680CcFDD5Bf7EB0974218be2542DAA'),
      27,
      receiverBytes32(DEPLOYMENTS.receiver.id),
      10n,
      MIN_SWEEP,
    ]);
  });

  it('deploys on Base Sepolia with the Base USDC and records it apart from the Ethereum Sepolia factory', async () => {
    const { transport, sent } = chain();
    const old = { address: getAddress(`0x${'34'.repeat(20)}`), initCodeHash: INIT, deployTx: HASH };
    const record = await deployFactory(
      { ...DEPLOYMENTS, depositFactory: old },
      artifact,
      account,
      transport,
      false,
      'base-sepolia',
    );
    expect(record.depositFactory).toEqual(old);
    expect(record.baseDepositFactory).toEqual({ address: FACTORY, initCodeHash: INIT, deployTx: HASH });
    expect(parseTransaction(sent[0] ?? '0x').chainId).toBe(84532);
    const data = parseTransaction(sent[0] ?? '0x').data ?? '0x';
    const args = decodeAbiParameters(ctor, `0x${data.slice(6)}`);
    expect(args).toEqual([
      getAddress('0x036CbD53842c5426634e7929541eC2318f3dCF7e'),
      getAddress('0x8FE6B999Dc680CcFDD5Bf7EB0974218be2542DAA'),
      27,
      receiverBytes32(DEPLOYMENTS.receiver.id),
      10n,
      MIN_SWEEP,
    ]);
  });

  it.each([
    ['arbitrum-sepolia', 'arbitrumDepositFactory', 421614, '0x75faf114eafb1BDbe2F0316DF893fd58CE46AA4d'],
    ['op-sepolia', 'opDepositFactory', 11155420, '0x5fd84259d66Cd46123540766Be93DFE6D43130D7'],
    ['avalanche-fuji', 'avalancheDepositFactory', 43113, '0x5425890298aed601595a70AB815c96711a31Bc65'],
  ] as const)('deploys on %s with its USDC and records it in %s', async (network, field, chainId, usdc) => {
    const { transport, sent } = chain();
    const record = await deployFactory(DEPLOYMENTS, artifact, account, transport, false, network);
    expect(record[field]).toEqual({ address: FACTORY, initCodeHash: INIT, deployTx: HASH });
    expect(record.depositFactory).toBeUndefined();
    expect(parseTransaction(sent[0] ?? '0x').chainId).toBe(chainId);
    const data = parseTransaction(sent[0] ?? '0x').data ?? '0x';
    expect(decodeAbiParameters(ctor, `0x${data.slice(6)}`)[0]).toBe(getAddress(usdc));
    expect(depositFactoriesOf(record).map((x) => x.address)).toEqual([FACTORY]);
  });

  it('replaces only the Base Sepolia factory and keeps just that one old factory in the history', async () => {
    const eth = { address: getAddress(`0x${'34'.repeat(20)}`), initCodeHash: INIT, deployTx: HASH };
    const oldBase = { address: getAddress(`0x${'56'.repeat(20)}`), initCodeHash: INIT, deployTx: HASH };
    const recorded = { ...DEPLOYMENTS, depositFactory: eth, baseDepositFactory: oldBase };
    await expect(deployFactory(recorded, artifact, account, chain().transport, false, 'base-sepolia')).rejects.toThrow(
      'already recorded on base-sepolia',
    );
    const record = await deployFactory(recorded, artifact, account, chain().transport, true, 'base-sepolia');
    expect(record.depositFactory).toEqual(eth);
    expect(record.baseDepositFactory?.address).toBe(FACTORY);
    expect(depositFactoriesOf(record).map((x) => x.address)).toEqual([eth.address, FACTORY, oldBase.address]);
  });

  it('refuses to deploy a second factory over a recorded one', async () => {
    const recorded = { ...DEPLOYMENTS, depositFactory: { address: FACTORY, initCodeHash: INIT, deployTx: HASH } };
    await expect(deployFactory(recorded, artifact, account, chain().transport)).rejects.toThrow('already recorded');
  });

  it('replaces a recorded factory on request and keeps the old one in the history', async () => {
    const old = { address: getAddress(`0x${'34'.repeat(20)}`), initCodeHash: INIT, deployTx: HASH };
    const recorded = { ...DEPLOYMENTS, depositFactory: old };
    const record = await deployFactory(recorded, artifact, account, chain().transport, true);
    expect(record.depositFactory?.address).toBe(FACTORY);
    expect(depositFactoriesOf(record).map((x) => x.address)).toEqual([FACTORY, old.address]);
  });

  it('throws when the deploy is mined as a failure', async () => {
    await expect(deployFactory(DEPLOYMENTS, artifact, account, chain('0x0').transport)).rejects.toThrow(
      'did not succeed',
    );
  });
});

describe('parseArtifact', () => {
  it('reads the abi and bytecode and refuses anything else', () => {
    expect(parseArtifact(JSON.stringify(artifact))).toEqual(artifact);
    expect(() => parseArtifact('{}')).toThrow('build:evm');
  });
});
