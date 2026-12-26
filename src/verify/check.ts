import { xdr } from '@stellar/stellar-sdk';
import { arbitrum, base, mainnet } from 'viem/chains';
import { nodesOf, receiptFrom } from '../guard/sent.ts';
import { NETWORKS, type GetFetch } from '../memos/horizon.ts';
import { messageOf } from '../result.ts';
import { readPersistent } from '../scan/entries.ts';
import { TESTNET_RPC, type RpcFetch } from '../scan/rpc.ts';
import type { Target } from '../ttl/extend.ts';
import type { Citation, Network } from './links.ts';

export type Fetch = RpcFetch & GetFetch;

type Outcome = 'succeeded' | 'failed' | 'missing';

const MAINNETS = {
  ethereum: ['https://ethereum-rpc.publicnode.com', mainnet.rpcUrls.default.http[0]],
  base: ['https://base-rpc.publicnode.com', base.rpcUrls.default.http[0]],
  arbitrum: ['https://arbitrum-one-rpc.publicnode.com', arbitrum.rpcUrls.default.http[0]],
};

async function horizonOutcome(url: string, fetchFn: Fetch): Promise<Outcome> {
  const response = await fetchFn(url, { method: 'GET', headers: {} });
  if (response.status === 404) return 'missing';
  if (!response.ok) throw new Error(`Horizon answered ${String(response.status)}.`);
  const { successful } = (await response.json()) as { successful?: unknown };
  if (typeof successful !== 'boolean') throw new Error('Horizon did not say whether it succeeded.');
  return successful ? 'succeeded' : 'failed';
}

async function receiptOutcome(network: Exclude<Network, `stellar-${string}`>, hash: string, fetchFn: Fetch) {
  const urls =
    network === 'ethereum' || network === 'base' || network === 'arbitrum' ? MAINNETS[network] : nodesOf(network);
  const receipt = await receiptFrom(urls, hash, fetchFn);
  if (!receipt) return 'missing';
  if (receipt.status === '0x1') return 'succeeded';
  if (receipt.status === '0x0') return 'failed';
  throw new Error('The receipt has no status.');
}

const outcomeOf = (network: Network, hash: string, fetchFn: Fetch): Promise<Outcome> => {
  if (network === 'stellar-testnet') return horizonOutcome(`${NETWORKS.testnet.url}/transactions/${hash}`, fetchFn);
  if (network === 'stellar-public') return horizonOutcome(`${NETWORKS.public.url}/transactions/${hash}`, fetchFn);
  return receiptOutcome(network, hash, fetchFn);
};

interface Finding {
  verdict: 'PASS' | 'FAIL' | 'UNREAD';
  line: string;
}

async function finding(subject: string, problem: () => Promise<string | undefined>, proven?: string): Promise<Finding> {
  try {
    const found = await problem();
    return found === undefined
      ? { verdict: 'PASS', line: `PASS    ${subject}${proven === undefined ? '' : `: ${proven}`}` }
      : { verdict: 'FAIL', line: `FAIL    ${subject}: ${found}` };
  } catch (error) {
    return { verdict: 'UNREAD', line: `UNREAD  ${subject}: ${messageOf(error)}` };
  }
}

function transaction({ network, hash, refused, files }: Citation, fetchFn: Fetch): Promise<Finding> {
  if (network === 'unknown')
    return finding(`${hash}  ${files.join(', ')}`, () => Promise.resolve('link not understood'));
  return finding(
    `${network}  ${hash.slice(0, 10)}  ${files.join(', ')}`,
    async () => {
      const outcome = await outcomeOf(network, hash, fetchFn);
      if (outcome === 'missing')
        return network.startsWith('stellar-') ? 'not found on chain' : 'no node we asked has it';
      if (outcome === (refused ? 'failed' : 'succeeded')) return undefined;
      return refused ? 'shown as refused, but it succeeded' : 'shown as done, but it failed';
    },
    refused ? 'refused, as shown' : 'succeeded',
  );
}

const contract = ({ label, id, wasmHash }: Target, fetchFn: Fetch): Promise<Finding> =>
  finding(
    `stellar-testnet  ${id.slice(0, 10)}  data/deployments.json (${label.replace('sandbox', 'Test mode')})`,
    async () => {
      const [found] = await readPersistent(fetchFn, TESTNET_RPC, id, [xdr.ScVal.scvLedgerKeyContractInstance()]);
      const instance = found as xdr.ScContractInstance | undefined;
      if (!instance) return 'no such contract on testnet';
      const { executable } = instance;
      const onChain =
        executable.type === 'contractExecutableWasm' ? Buffer.from(executable.wasmHash.value).toString('hex') : 'none';
      return onChain === wasmHash ? undefined : `its wasm hash is ${onChain}, not the recorded ${wasmHash}`;
    },
  );

export async function verify(
  citations: readonly Citation[],
  contracts: readonly Target[],
  fetchFn: Fetch,
  say: (line: string) => void = () => undefined,
): Promise<{ code: 0 | 1; out: string }> {
  const told = async (check: Promise<Finding>): Promise<Finding> => {
    const found = await check;
    say(found.line);
    return found;
  };
  const findings = await Promise.all([
    ...citations.map((citation) => told(transaction(citation, fetchFn))),
    ...contracts.map((target) => told(contract(target, fetchFn))),
  ]);
  const count = (verdict: Finding['verdict']): number => findings.filter((f) => f.verdict === verdict).length;
  const passed = count('PASS');
  const unread = count('UNREAD');
  const confirmed = `${String(passed)} of ${String(findings.length)} confirmed on chain`;
  const total = unread > 0 ? `${confirmed}, ${String(unread)} unread` : confirmed;
  say(total);
  return {
    code: passed === findings.length && passed > 0 ? 0 : 1,
    out: [...findings.map((f) => f.line), total].join('\n'),
  };
}
