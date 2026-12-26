import { encodeMuxedAccount, encodeMuxedAccountToAddress, StrKey } from '@stellar/stellar-sdk';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { filesIn, freshBuild, root } from '../built.ts';
import { depositAddress } from '../deposit/address.ts';

const dist = join(root, 'dist');
const scratch = join(dist, 'package-test');
const doc = readFileSync(join(root, 'docs', 'guard.md'), 'utf8');
const blocks = [...doc.matchAll(/```(?:ts|js)\n([\s\S]*?)```/gu)].map(([, code = '']) => code);
const [example = '', lookup = '', burn = '', attest = ''] = blocks;
const withdrawal =
  /## Check a withdrawal[\s\S]*?```js\n([\s\S]*?)```/u.exec(
    readFileSync(join(root, 'docs', 'reference.md'), 'utf8'),
  )?.[1] ?? '';
const recorded = join(root, 'test', 'fixtures', 'withdrawal', 'mainnet.json');
const kraken = 'GA5XIGA5C7QTPTWXQHY6MCJRMTRZDOSHR6EFIBNDQTCQHG262N4GGKTM';
const account = StrKey.encodeEd25519PublicKey(Buffer.alloc(32, 1));
const muxed = encodeMuxedAccountToAddress(encodeMuxedAccount(account, '43'));

// Answers Horizon and the Base Sepolia RPC offline, and prints each transaction it is asked to send.
const chain = `
import { decodeFunctionData, parseAbi as signatures, parseTransaction } from 'viem';

const known = signatures([
  'function approve(address spender, uint256 amount)',
  'function depositForBurnWithHook(uint256 amount, uint32 destinationDomain, bytes32 mintRecipient, address burnToken, bytes32 destinationCaller, uint256 maxFee, uint32 minFinalityThreshold, bytes hookData)',
]);
const usdcLine = {
  asset_code: 'USDC', asset_issuer: 'GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5',
  balance: '0', limit: '1000', buying_liabilities: '0', is_authorized: true,
};
const word = '0x' + '1'.repeat(64);
const results = {
  eth_chainId: '0x14a34', eth_getTransactionCount: '0x0', eth_estimateGas: '0x30000', eth_gasPrice: '0x1',
  eth_maxPriorityFeePerGas: '0x1', eth_blockNumber: '0x10',
  eth_getBlockByNumber: { number: '0x10', baseFeePerGas: '0x1', timestamp: '0x1', transactions: [] },
};
let approved = false;
function answer({ id, method, params }) {
  let result = results[method];
  if (method === 'eth_call') result = '0x' + (approved ? 'f' : '0').repeat(64);
  if (method === 'eth_sendRawTransaction') {
    approved = true;
    const tx = parseTransaction(params[0]);
    const { functionName, args } = decodeFunctionData({ abi: known, data: tx.data });
    console.log('TX ' + JSON.stringify([tx.chainId, tx.to, functionName, args], (_, v) => (typeof v === 'bigint' ? String(v) : v)));
    result = word;
  }
  if (method === 'eth_getTransactionReceipt')
    result = { transactionHash: params[0], blockHash: word, blockNumber: '0x10', status: '0x1', logs: [], type: '0x2' };
  return result === undefined
    ? { jsonrpc: '2.0', id, error: { code: -32601, message: 'no such method' } }
    : { jsonrpc: '2.0', id, result };
}
globalThis.fetch = async (input, init) => {
  const request = new Request(input, init);
  if (request.method === 'GET') return Response.json({ sequence: '1', data: {}, balances: [usdcLine] });
  const body = await request.json();
  return Response.json(Array.isArray(body) ? body.map(answer) : answer(body));
};
process.env.EVM_PRIVATE_KEY = '0x' + '2'.repeat(64);
process.env.EVM_RPC_URL_BASE_SEPOLIA = 'http://rpc.invalid';
`;

function save(source: string): string {
  const file = join(scratch, 'example.mts');
  writeFileSync(file, source);
  return file;
}

function run(source: string, ...args: string[]): string {
  return execFileSync(process.execPath, [save(source), ...args], { encoding: 'utf8', timeout: 60_000 }).trim();
}

describe('the guard and the memo checks as a package', () => {
  beforeAll(() => {
    mkdirSync(scratch, { recursive: true });
  });
  afterAll(() => {
    rmSync(scratch, { recursive: true, force: true });
  });

  it('ships a build that matches the source, so a git install needs no build step', () => {
    expect(filesIn(dist, [scratch, join(dist, 'cli')]), 'run npm run build:guard and commit dist').toEqual(
      freshBuild('tsconfig.guard.json'),
    );
  }, 120_000);

  it('refuses an unsafe plan when imported by its package name, as docs/guard.md shows', () => {
    expect(example).toContain("from 'inflowtrace/guard'");
    expect(run(example)).toBe('DESTINATION_CALLER_NOT_RECEIVER');
  });

  it('builds the bytes of the docs/guard.md example without Buffer', () => {
    expect(example).not.toContain('Buffer');
  });

  it('runs the deposit address example of docs/reference.md', () => {
    const source =
      /## Deposit addresses on the EVM testnets[\s\S]*?```js\n([\s\S]*?)```/u.exec(
        readFileSync(join(root, 'docs', 'reference.md'), 'utf8'),
      )?.[1] ?? '';
    expect(source).toContain("from 'inflowtrace/deposit'");
    const record = JSON.parse(readFileSync(join(root, 'data', 'deployments.json'), 'utf8')) as {
      depositFactory: Parameters<typeof depositAddress>[0];
    };
    expect(run(source)).toBe(depositAddress(record.depositFactory, 43n));
  });

  it('type-checks inflowtrace/deposit for a strict project with no Node types', () => {
    const code = `import { depositAddress, type DepositNetwork } from 'inflowtrace/deposit';
const network: DepositNetwork = 'base-sepolia';
export const address: string = depositAddress(43n, network);
`;
    writeFileSync(join(scratch, 'stranger.mts'), code);
    const compilerOptions = { strict: true, noEmit: true, module: 'nodenext', target: 'es2022', types: [] };
    const config = { compilerOptions: { ...compilerOptions, skipLibCheck: true }, files: ['stranger.mts'] };
    writeFileSync(join(scratch, 'tsconfig.json'), JSON.stringify(config));
    const tsc = join(root, 'node_modules', 'typescript', 'bin', 'tsc');
    expect(spawnSync(process.execPath, [tsc, '-p', scratch], { encoding: 'utf8' }).stdout).toBe('');
  }, 120_000);

  it('passes the same plan once destinationCaller is the receiver', () => {
    expect(run(example.replace('destinationCaller: new Uint8Array(32)', 'destinationCaller: receiverBytes'))).toBe(
      'safe to burn',
    );
  });

  it('warns in the docs/guard.md example once the issued ids are left out', () => {
    const unlisted = example.replace('issuedCustomerIds: [7n, 43n, 258n],', '');
    expect(run(unlisted)).toContain('could not check that customer id 43 was issued');
  });

  it('checks a muxed address on the account the reader passes and sends nothing without --send', () => {
    const args = [account, '1', '43'];
    expect(run(chain + burn, ...args).split('\n')).toEqual([
      'safe to burn',
      `Nothing sent. Add --send to burn 1 USDC for ${muxed}`,
    ]);
  });

  it('stops --send before any transaction for an unknown customer or a missing trustline', () => {
    const refused = (source: string, customer: string): string => {
      const args = [save(source), account, '1', customer, '--send'];
      const done = spawnSync(process.execPath, args, { encoding: 'utf8', timeout: 60_000 });
      expect(done.status).toBe(1);
      return done.stdout;
    };
    expect(refused(chain + burn, '443')).toContain('UNKNOWN_CUSTOMER_ID');
    const noTrustline = refused(chain.replace("asset_code: 'USDC'", "asset_code: 'EURC'") + burn, '43');
    expect(noTrustline).toContain('TRUSTLINE_MISSING');
    expect(noTrustline).not.toContain('TX ');
  });

  it('signs exactly the approval and the burn docs/guard.md describes', () => {
    const usdc = '0x036cbd53842c5426634e7929541ec2318f3dcf7e';
    const messenger = '0x8fe6b999dc680ccfdd5bf7eb0974218be2542daa';
    const forwarder = `0x${Buffer.from(StrKey.decodeContract('CA66Q2WFBND6V4UEB7RD4SAXSVIWMD6RA4X3U32ELVFGXV5PJK4T4VSZ')).toString('hex')}`;
    const hook = `0x${'00'.repeat(28)}00000045${Buffer.from(muxed).toString('hex')}`;
    const sent = run(chain + burn, account, '1', '43', '--send')
      .split('\n')
      .filter((line) => line.startsWith('TX '))
      .map((line) => JSON.parse(line.slice(3).toLowerCase()) as unknown);
    expect(sent).toEqual([
      [84532, usdc, 'approve', [messenger, '1000000']],
      [
        84532,
        messenger,
        'depositforburnwithhook',
        ['1000000', 27, forwarder, usdc, forwarder, '0', 2000, hook.toLowerCase()],
      ],
    ]);
  });

  it('type-checks every block of docs/guard.md as the reader pastes them', () => {
    expect(blocks).toHaveLength(4);
    const pasted = { 'example.mts': example + lookup, 'burn.mts': burn, 'attest.mts': attest };
    for (const [name, code] of Object.entries(pasted)) writeFileSync(join(scratch, name), code);
    const config = { extends: '../../tsconfig.json', include: [], files: Object.keys(pasted) };
    writeFileSync(join(scratch, 'tsconfig.json'), JSON.stringify(config));
    const tsc = join(root, 'node_modules', 'typescript', 'bin', 'tsc');
    expect(spawnSync(process.execPath, [tsc, '-p', scratch], { encoding: 'utf8' }).stdout).toBe('');
  }, 120_000);

  it('runs the live lookup pasted under the first block as far as the network', () => {
    const offline = "globalThis.fetch = () => Promise.reject(new Error('offline'));\n";
    expect(() => run(offline + example + lookup)).toThrow(/Error: offline/u);
  }, 120_000);

  it('prints the message and attestation for mint_and_forward once Iris has them', () => {
    const message = { status: 'complete', message: '0xaa', attestation: '0xbb' };
    const hash = `0x${'3'.repeat(64)}`;
    const url = `https://iris-api-sandbox.circle.com/v2/messages/6?transactionHash=${hash}`;
    const body = JSON.stringify({ messages: [message] });
    const iris = `globalThis.fetch = async (url) => (url === '${url}' ? new Response('${body}') : new Response('', { status: 500 }));\n`;
    expect(run(iris + attest, hash).split('\n')).toEqual(['MESSAGE=aa', 'ATTESTATION=bb']);
  });

  it('runs the verify function of docs/webhooks.md', () => {
    const webhooks = readFileSync(join(root, 'docs', 'webhooks.md'), 'utf8');
    const verify = /```js\n([\s\S]*?)```/u.exec(webhooks)?.[1] ?? '';
    const sample = `
const t = Math.floor(Date.now() / 1000);
const v1 = createHmac('sha256', 's').update(t + '.{}').digest('hex');
console.log(verify('s', '{}', 't=' + t + ',v1=' + v1), verify('s', '{} ', 't=' + t + ',v1=' + v1), verify('s', '{}', undefined));
`;
    expect(run(verify + sample)).toBe('true false false');
  });

  it('loads no viem on import, only on the first lookup', () => {
    const seen = new Set<string>();
    const bare: string[] = [];
    const walk = (path: string): void => {
      if (seen.has(path)) return;
      seen.add(path);
      const statics = /^(?:import|export)\s+(?!type\b)(?:[^;'"]*?\sfrom\s+)?'([^']+)'/gmu;
      for (const [, name = ''] of readFileSync(path, 'utf8').matchAll(statics)) {
        if (name.startsWith('.')) walk(join(path, '..', name));
        else bare.push(name);
      }
    };
    walk(join(root, 'src', 'guard', 'index.ts'));
    expect(bare).toContain('@stellar/stellar-sdk/base');
    expect(bare.filter((name) => name.startsWith('viem'))).toEqual([]);
  });

  it('runs the withdrawal example of docs/reference.md against recorded answers', () => {
    expect(withdrawal).toContain("from 'inflowtrace/memos'");
    const stub = `
import { readFileSync } from 'node:fs';
const { kraken } = JSON.parse(readFileSync(${JSON.stringify(recorded)}, 'utf8'));
globalThis.fetch = async (url) => Response.json(String(url).includes('stellar.expert') ? kraken.listing : kraken.account);
`;
    expect(run(stub + withdrawal, kraken, '7')).toBe('send');
    expect(run(stub + withdrawal, kraken).split('\n')).toEqual([expect.stringMatching(/^MEMO_REQUIRED /u), 'hold']);
  });

  it('checks a refund when imported as inflowtrace/memos, and refuses bad input before any read', () => {
    const source = `
import { checkSendBack } from 'inflowtrace/memos';
globalThis.fetch = async () => new Response('{}', { status: 404 });
const found = await checkSendBack({ account: process.argv[2], hash: 'ab'.repeat(32) }, { network: 'testnet' });
const bad = await checkSendBack({ account: 'G', hash: 'ab' }).catch((error) => error.name);
console.log(found.code, bad);
`;
    expect(run(source, account)).toBe('unread TypeError');
  });

  it('exposes only the guard, memos and deposit subpaths, so the CLI and web app stay out of reach', () => {
    const source = "import('inflowtrace/guard').then(() => import('inflowtrace')).catch((e) => console.log(e.code));";
    expect(run(source)).toBe('ERR_PACKAGE_PATH_NOT_EXPORTED');
  });
});
