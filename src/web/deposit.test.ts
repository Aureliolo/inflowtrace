import { readFileSync } from 'node:fs';
import {
  encodeAbiParameters,
  encodeEventTopics,
  erc20Abi,
  zeroAddress,
  custom,
  type EIP1193Provider,
  type Hex,
  type Log,
} from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { StrKey } from '@stellar/stellar-sdk/base';
import { CHAINS } from '../burn/chains.ts';
import { verifyClaim } from '../claim/claim.ts';
import { FORWARDERS } from '../guard/check.ts';
import { parseDeposits } from '../recovery/load.ts';
import type { Deposit } from '../recovery/types.ts';
import { scan, type ScanResult, type ScannedDeposit } from '../scan/scan.ts';
import {
  EXAMPLE_TX,
  LookupFailed,
  findTransfer,
  holdsCode,
  lookUp,
  signClaim,
  targetsOf,
  readLate,
  sourceTime,
  type Reads,
} from './deposit-model.ts';
import { MESSAGE_RECEIVED } from './deposit-address.ts';
import {
  badHashHtml,
  claimedHtml,
  failureHtml,
  pageHtml,
  resultHtml,
  stepsHtml,
  wrongWalletHtml,
} from './deposit-view.ts';
import { hashInLink, isTxHash } from './shared.ts';
import { depositAddressOf } from './pay-model.ts';
import { SANDBOX_TREASURY, config, withSandboxTreasury } from './testing.ts';

vi.mock('../scan/scan.ts', () => ({ scan: vi.fn() }));

const fixture = readFileSync(new URL('../../test/fixtures/iris-base-deposit.json', import.meta.url), 'utf8');

interface Item {
  message: string;
  status: string;
  destinationMintTxHash?: string | undefined;
  decodedMessage: { destinationDomain: string };
}

const real = (): Item => {
  const [item] = (JSON.parse(fixture) as { messages: Item[] }).messages;
  if (!item) throw new Error('the fixture holds no message');
  return item;
};

const reply = (status: number, body: unknown) => ({ ok: status === 200, status, json: () => Promise.resolve(body) });

const irisOf =
  (item: Item | undefined, refund?: string) =>
  (url: string): ReturnType<Reads['iris']> => {
    if (url.includes('/27?')) return Promise.resolve(reply(200, { messages: [{ destinationMintTxHash: refund }] }));
    return Promise.resolve(item && url.includes('/6?') ? reply(200, { messages: [item] }) : reply(404, {}));
  };

const reads = (item: Item | undefined, refund?: string): Reads => ({
  iris: irisOf(item, refund),
  rpc: () => Promise.reject(new Error('unused')),
  sourceTime: () => Promise.resolve(1798104826),
  code: () => Promise.resolve(undefined),
  open: () => Promise.resolve(undefined),
});

const NONCE = '0x828a7142abc8925677cdcabbcdd7d57997c888b547ae4af962dcdc6c2699192a';
const PAYER = '0x9eF2513068b57e791e193D9bB176216cA7182Fc6';

function deposit(
  hookCustomerId: bigint | null,
  settled?: NonNullable<Deposit['chain']>['settled'],
  amount = 15_000_390n,
): Deposit {
  return {
    txHash: 'b'.repeat(64),
    ledgerTime: 1798104849,
    sourceChain: 6,
    sender: PAYER,
    amount,
    asset: 'USDC:GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5',
    destination: config.deployments.treasury.id,
    memo: null,
    hookCustomerId,
    chain: {
      network: 'testnet',
      ledger: 1,
      eventId: 'e',
      cctp: { sourceDomain: 6, nonce: NONCE, sender: PAYER },
      ...(settled && { settled }),
    },
  };
}

const scanned = (...deposits: Deposit[]): void => {
  settledOnChain(new Map(), ...deposits);
};

function scannedWithBurn(paid: Deposit): void {
  const { chain } = paid;
  if (!chain?.cctp) throw new Error('no CCTP record');
  scanned({ ...paid, chain: { ...chain, cctp: { ...chain.cctp, burnTx: EXAMPLE_TX } } });
}

function settledOnChain(settlements: ScanResult['settlements'], ...deposits: Deposit[]): void {
  vi.mocked(scan).mockResolvedValue({
    deposits: deposits as ScannedDeposit[],
    settlements,
    fromLedger: 1,
    latestLedger: 2,
  });
}

function refundMint(txHash: string): Reads {
  const { messageTransmitter, usdc } = CHAINS['base-sepolia'];
  const log = (address: Hex, topics: unknown, data: Hex): Log => ({
    address,
    topics: topics as [Hex, ...Hex[]],
    data,
    blockHash: '0x1',
    blockNumber: 1n,
    logIndex: 0,
    transactionHash: EXAMPLE_TX,
    transactionIndex: 0,
    removed: false,
  });
  const logs = [
    log(
      usdc,
      encodeEventTopics({ abi: erc20Abi, eventName: 'Transfer', args: { from: zeroAddress, to: PAYER } }),
      encodeAbiParameters([{ type: 'uint256' }], [1n]),
    ),
    log(
      messageTransmitter,
      encodeEventTopics({
        abi: [MESSAGE_RECEIVED],
        eventName: 'MessageReceived',
        args: { caller: PAYER, nonce: NONCE, finalityThresholdExecuted: 2000 },
      }),
      encodeAbiParameters([{ type: 'uint32' }, { type: 'bytes32' }, { type: 'bytes' }], [27, NONCE, '0x']),
    ),
  ];
  return {
    ...reads(undefined),
    iris: (url) => Promise.resolve(url.includes('/27?') ? reply(200, { sourceTxHash: txHash }) : reply(404, {})),
    open: (chain) =>
      Promise.resolve(
        chain === 'base-sepolia'
          ? {
              block: 1n,
              logs,
              head: () => Promise.resolve(1n),
              sent: () => Promise.resolve([]),
              balance: () => Promise.resolve(0n),
            }
          : undefined,
      ),
  };
}

const shown = async (from: Reads, snapshot: Deposit[] = []): Promise<string> =>
  resultHtml(await lookUp(from, config, EXAMPLE_TX, snapshot));

beforeEach(() => {
  vi.mocked(scan).mockReset();
  scanned();
});

describe('the lookup', () => {
  it('takes only 0x and 64 hex digits as a hash', () => {
    expect(isTxHash(EXAMPLE_TX)).toBe(true);
    expect(isTxHash(EXAMPLE_TX.slice(0, -1))).toBe(false);
    expect(badHashHtml).toContain('not a transaction hash');
    expect(badHashHtml).not.toContain('64 hex');
  });

  it('shows a refused hash in the page under the field, with no browser bubble', () => {
    const html = pageHtml('0x123');
    expect(html).toContain('aria-invalid="true"><div class="res bad" role="alert">');
    expect(html).not.toContain('pattern=');
    expect(html).toContain(' required ');
    expect(pageHtml(EXAMPLE_TX)).not.toContain('not a transaction hash');
    expect(pageHtml('b'.repeat(64))).not.toContain('not a transaction hash');
  });

  it('puts the search on the coloured side and says what a result will show on the other', () => {
    const [side = '', result = ''] = pageHtml('').split('<main class="right"');
    expect(side).toMatch(/<section class="left"[^]*class="bn"[^]*>Find a deposit<\/h1>[^]*<form[^]*Try an example/);
    expect(side).not.toContain('id="result"');
    expect(result).toMatch(/<div id="result">[^]*shows here[^]*Received on Stellar/);
  });

  it('finds an arrival by its Stellar hash in the books', async () => {
    const recorded = parseDeposits(readFileSync(new URL('../../data/desk-snapshot.json', import.meta.url), 'utf8'));
    const direct = recorded.find((d) => d.sourceChain === 'stellar');
    if (!direct) throw new Error('no Stellar payment in the snapshot');
    const iris = vi.fn(irisOf(real()));
    const html = resultHtml(await lookUp({ ...reads(real()), iris }, config, direct.txHash, recorded));
    expect(html).toContain('Paid out');
    expect(html).toContain('Source network</dt><dd>Stellar');
    expect(html).toContain(direct.txHash.slice(0, 6));
    expect(scan).not.toHaveBeenCalled();
  });

  it('reads Stellar for an arrival the saved books do not hold', async () => {
    scanned({ ...deposit(43n), chain: { network: 'testnet', ledger: 1, eventId: 'e' } });
    const html = resultHtml(await lookUp(reads(real()), config, 'b'.repeat(64), []));
    expect(html).toContain('Credited to customer ID 43');
  });

  it('says which networks it covers for any other Stellar hash', async () => {
    const html = resultHtml(await lookUp(reads(real()), config, 'a'.repeat(64), []));
    expect(html).toContain('No arrival with this Stellar hash');
    expect(html).toContain('This page covers testnet only.');
    expect(html).toContain(
      'Or paste the hash, with 0x in front, from the network you paid on: Ethereum Sepolia, Base Sepolia',
    );
  });

  it('asks the five source chains once each and reads the one that answers', async () => {
    const iris = vi.fn(irisOf(real()));
    const found = await findTransfer(iris, EXAMPLE_TX, targetsOf(config.deployments));
    expect(iris).toHaveBeenCalledTimes(5);
    expect(found).toMatchObject({ chain: 'base-sepolia', customerId: 999n, amount: 15_002_340n, nonce: NONCE });
    expect(found?.target?.kind).toBe('main');
  });

  it('says not found yet and offers to check again', async () => {
    const html = await shown(reads(undefined));
    expect(html).toContain('Not found yet');
    expect(html).toContain('Check again');
  });

  it('says a transfer to another business is not ours', async () => {
    const other = real();
    other.message = other.message.replace(
      /9d4500487d81899ce56f3427e399e47ea9b07be9e42394de9fc723355a25ba90/g,
      '11'.repeat(32),
    );
    const html = await shown(reads(other));
    expect(html).toContain('This transfer did not go to this business.');
    expect(html).not.toContain('999');
  });

  it('says confirming while the source network has not finished', async () => {
    const pending = { ...real(), status: 'pending_confirmations', message: '0x', destinationMintTxHash: undefined };
    expect(await shown(reads(pending))).toContain('Confirming on the source network');
  });

  it('says the customer ID of a pending burn cannot be read yet, never that there is none', async () => {
    const pending = {
      ...real(),
      status: 'pending_confirmations',
      message: '0x',
      destinationMintTxHash: undefined,
      decodedMessage: { destinationDomain: '27' },
    };
    const html = await shown(reads(pending));
    expect(html).toContain('Customer ID on the payment</dt><dd>Cannot be read yet');
    expect(html).not.toContain('<dd>None');
  });

  it('takes the one transaction hash out of a pasted explorer link', () => {
    const stellar = 'b'.repeat(64);
    expect(hashInLink(`https://sepolia.basescan.org/tx/${EXAMPLE_TX}?tab=logs#1`)).toBe(EXAMPLE_TX);
    expect(hashInLink(`https://testnet.snowtrace.io/tx/${EXAMPLE_TX}/`)).toBe(EXAMPLE_TX);
    expect(hashInLink(`https://stellar.expert/explorer/testnet/tx/${stellar}`)).toBe(stellar);
    for (const refused of [
      `https://sepolia.basescan.org/tx/${EXAMPLE_TX}/${stellar}`,
      'https://sepolia.basescan.org/address/0x22791e2f7230459970DA8c9b8a027c5A52a7f57f',
      'https://',
      `https://etherscan.io/tx/${EXAMPLE_TX}`,
      `https://example.com/tx/${EXAMPLE_TX}`,
    ])
      expect(hashInLink(refused)).toBe(refused);
  });

  it('promises no review for a payment held on a replaced Test mode treasury', async () => {
    const test = withSandboxTreasury(config.deployments.treasury.id);
    const { sandbox } = test.deployments;
    if (!sandbox) throw new Error('no Test mode treasury');
    const current = { ...sandbox, treasury: { ...sandbox.treasury, id: StrKey.encodeContract(Buffer.alloc(32, 8)) } };
    const moved = {
      ...test,
      deployments: {
        ...test.deployments,
        treasury: { ...sandbox.treasury, id: SANDBOX_TREASURY },
        history: [],
        sandbox: { ...current, history: [sandbox] },
      },
    };
    vi.mocked(scan).mockImplementation((_, target) =>
      Promise.resolve({
        deposits: (target.treasury === sandbox.treasury.id ? [deposit(999n)] : []) as ScannedDeposit[],
        settlements: new Map(),
        fromLedger: 1,
        latestLedger: 2,
      }),
    );
    const html = resultHtml(await lookUp(reads(real()), moved, 'b'.repeat(64), []));
    expect(html).toContain('<h2>Held on a replaced treasury</h2>');
    expect(html).toContain('This Test mode treasury has been replaced');
    expect(html).toContain('<b>Held</b>');
    expect(html).not.toContain('reviews it');
    expect(html).not.toContain('Held for review');
  });

  it('asks the treasuries side by side, no more than four requests at once', async () => {
    let open = 0;
    let most = 0;
    const rpc: Reads['rpc'] = async () => {
      most = Math.max(most, (open += 1));
      await new Promise((resolve) => setTimeout(resolve, 1));
      open -= 1;
      return reply(200, {});
    };
    vi.mocked(scan).mockImplementation(async (fetchFn) => {
      await fetchFn('', { method: 'POST', headers: {}, body: '' });
      return { deposits: [], settlements: new Map(), fromLedger: 1, latestLedger: 2 };
    });
    const found = await lookUp({ ...reads(real()), rpc }, config, 'a'.repeat(64), []);
    expect(found.state.kind).toBe('stellar-unknown');
    expect(most).toBe(4);
    expect(scan).toHaveBeenCalledTimes(targetsOf(config.deployments).length);
  });

  it('finds the deposit a refund sent back when only the chain holds it', async () => {
    const txHash = 'c'.repeat(64);
    settledOnChain(new Map([[`6:${NONCE}`, { kind: 'refund', txHash }]]), deposit(999n));
    expect(await shown(refundMint(txHash))).toContain(`deposit.html?tx=${'b'.repeat(64)}`);
  });

  it('finds a refunded deposit whose arrival only the saved file still holds', async () => {
    const txHash = 'c'.repeat(64);
    settledOnChain(new Map([[`6:${NONCE}`, { kind: 'refund', txHash }]]));
    expect(await shown(refundMint(txHash), [deposit(999n)])).toContain(`deposit.html?tx=${'b'.repeat(64)}`);
  });

  it('never reads a treasury it could not read as not found', async () => {
    vi.mocked(scan).mockImplementation((_, target) =>
      target.treasury === config.deployments.treasury.id
        ? Promise.resolve({ deposits: [], settlements: new Map(), fromLedger: 1, latestLedger: 2 })
        : Promise.reject(new Error('429')),
    );
    await expect(lookUp(reads(real()), config, 'a'.repeat(64), [])).rejects.toMatchObject({ failure: 'rpc-down' });
  });

  it('says on its way to Stellar before the arrival', async () => {
    const html = await shown(reads({ ...real(), destinationMintTxHash: undefined }));
    expect(html).toContain('On its way to Stellar');
    expect(html).toContain('1.500234 USDC');
    expect(html).toContain('Base Sepolia');
    expect(html).toContain('sepolia.basescan.org/tx/' + EXAMPLE_TX);
  });

  it('says it arrived when Stellar no longer holds the events', async () => {
    const html = await shown(reads(real()));
    expect(html).toContain('Arrived on Stellar');
    expect(html).toContain('This page cannot read what happened next. Check again');
    expect(html).toContain('04a12f8ad946');
  });

  it('still shows the example result once the RPC has dropped its events', async () => {
    const recorded = parseDeposits(readFileSync(new URL('../../data/desk-snapshot.json', import.meta.url), 'utf8'));
    const html = await shown(reads(real()), recorded);
    expect(html).toContain('Refunded to the sender');
  });

  it('does not credit a Test mode payment under an ID that treasury never issued', async () => {
    const test = withSandboxTreasury(SANDBOX_TREASURY);
    const { sandbox } = test.deployments;
    if (!sandbox) throw new Error('no Test mode treasury');
    sandbox.receiver = { ...sandbox.receiver, id: config.deployments.receiver.id };
    const only = {
      ...test,
      deployments: { ...test.deployments, receiver: { ...sandbox.receiver, id: SANDBOX_TREASURY }, history: [] },
    };
    scanned({ ...deposit(43n), destination: SANDBOX_TREASURY });
    const html = resultHtml(await lookUp(reads(real()), only, EXAMPLE_TX, []));
    expect(html).toContain('Held for review');
    expect(html).toContain('never issued');
    expect(html).not.toContain('id="claim"');
  });

  const mintingTo = (contract: string): Item => ({
    ...real(),
    message: real().message.replaceAll(
      Buffer.from(StrKey.decodeContract(config.deployments.receiver.id)).toString('hex'),
      Buffer.from(StrKey.decodeContract(contract)).toString('hex'),
    ),
  });

  const arrival = (item: Item): Deposit => ({
    ...deposit(null),
    txHash: (item.destinationMintTxHash ?? '').replace(/^0x/, ''),
    chain: { network: 'testnet', ledger: 1, eventId: 'e' },
  });

  it('holds a transfer minted straight to the treasury', async () => {
    const item = mintingTo(config.deployments.treasury.id);
    scanned(arrival(item));
    const html = await shown(reads(item));
    expect(html).toContain('Held for review');
    expect(html).toContain('Main treasury');
    expect(html).not.toContain('did not go to this business');
  });

  it('says it arrived, not that it is held, when a direct transfer can no longer be read', async () => {
    const html = await shown(reads(mintingTo(config.deployments.treasury.id)));
    expect(html).toContain('Arrived on Stellar');
    expect(html).not.toContain('Held for review');
  });

  it('says paid out when only the payout is still on chain', async () => {
    const item = mintingTo(config.deployments.treasury.id);
    settledOnChain(new Map([[arrival(item).txHash, { kind: 'payout', txHash: 'c'.repeat(64) }]]));
    expect(await shown(reads(item))).toContain('Paid out');
  });

  it('shows what was paid out, not the larger amount sent, once the arrival is gone', async () => {
    const item = mintingTo(config.deployments.treasury.id);
    const payout = { kind: 'payout' as const, txHash: 'c'.repeat(64), amount: 15_000_390n };
    settledOnChain(new Map([[arrival(item).txHash, payout]]));
    const html = await shown(reads(item));
    expect(html).toContain('Paid out amount</dt><dd>1.500039 USDC');
    expect(html).not.toContain('1.500234');
  });

  it('names a refund or a credit it has read after the arrival is gone', async () => {
    const txHash = 'c'.repeat(64);
    const refund = '0x' + 'd'.repeat(64);
    settledOnChain(new Map([[`6:${NONCE}`, { kind: 'refund', txHash }]]));
    const refunded = await shown(reads(real(), refund));
    expect(refunded).toContain('Refunded to the sender');
    expect(refunded).toContain('sepolia.basescan.org/tx/' + refund);
    settledOnChain(new Map([[`6:${NONCE}`, { kind: 'credit', txHash, customerId: '43' }]]));
    expect(await shown(reads(real()))).toContain('Credited to customer ID 43');
  });

  it('links the payout and shows its amount when it is not the whole transfer', async () => {
    const item = mintingTo(config.deployments.treasury.id);
    const { txHash } = arrival(item);
    const payout = { kind: 'payout' as const, txHash: 'c'.repeat(64) };
    settledOnChain(new Map([[txHash, { ...payout, amount: 1_000_000n }]]), arrival(item));
    const part = await shown(reads(item));
    expect(part).not.toContain('Payout transaction');
    expect(part).toContain(`/tx/${payout.txHash}`);
    expect(part).toContain('Paid out amount</dt><dd>0.10 USDC');
    settledOnChain(new Map([[txHash, { ...payout, amount: 15_000_390n }]]), arrival(item));
    expect(await shown(reads(item))).not.toContain('Paid out amount');
  });

  it('says a transfer minted straight to the treasury was paid out', async () => {
    const item = mintingTo(config.deployments.treasury.id);
    const txHash = (item.destinationMintTxHash ?? '').replace(/^0x/, '');
    const settled = { kind: 'payout' as const, txHash: 'c'.repeat(64) };
    const direct = arrival(item);
    settledOnChain(new Map([[txHash, settled]]), {
      ...direct,
      chain: { network: 'testnet', ledger: 1, eventId: 'e', settled },
    });
    const live = await shown(reads(item));
    settledOnChain(new Map([[txHash, settled]]));
    for (const html of [live, await shown(reads(item), [direct])]) {
      expect(html).toContain('Paid out');
      expect(html).not.toContain('Held for review');
    }
  });

  it('says it cannot tell where a forwarded transfer went', async () => {
    const html = await shown(reads(mintingTo(FORWARDERS.testnet)));
    expect(html).toContain('This page cannot tell');
    expect(html).not.toContain('did not go to this business');
  });

  it('says credited to the customer ID the payment named, with no name', async () => {
    scanned(deposit(43n));
    const html = await shown(reads(real()));
    expect(html).toContain('Credited to customer ID 43');
    expect(html).toContain('1.500039 USDC');
    expect(html).toContain('UTC');
    for (const { label } of config.customers) expect(html).not.toContain(label);
  });

  it.each([
    ['no ID', null, 'The payment names no customer ID.'],
    ['an unknown ID', 999n, 'The payment names customer ID 999, which this treasury never issued.'],
  ])('holds a payment with %s for a person', async (_, id, said) => {
    scanned(deposit(id));
    const html = await shown(reads(real()));
    expect(html).toContain('Held for review');
    expect(html).toContain(said);
    expect(html).toContain('nothing is lost');
  });

  it('holds a tiny payment without blaming the ID', async () => {
    scanned(deposit(43n, undefined, 1n));
    const html = await shown(reads(real()));
    expect(html).toContain('Held for review');
    expect(html).not.toContain('never issued');
  });

  it('says who a hand match credited, and that a person approved it, from the saved file', async () => {
    const settled = { kind: 'credit' as const, txHash: 'c'.repeat(64), customerId: '43' };
    const html = await shown(reads(real()), [deposit(999n, settled)]);
    expect(html).toContain('<h2>Credited to customer ID 43</h2>');
    expect(html).toContain('A person at the business approved this credit.');
    expect(html).toContain('Customer ID on the payment</dt><dd>999');
    expect(html).toContain('<b>Matched by hand to customer ID 43</b>');
    for (const { label } of config.customers) expect(html).not.toContain(label);
    expect(html).toContain('#i-user');
    expect(scan).not.toHaveBeenCalled();
  });

  it('credits a payment to an earlier treasury whose record lists no customer IDs', async () => {
    const { deployments } = config;
    const old = { ...deployments, treasury: { ...deployments.treasury, id: SANDBOX_TREASURY } };
    delete old.customerIds;
    const current = { ...deployments, receiver: { ...deployments.receiver, id: SANDBOX_TREASURY }, history: [old] };
    scanned({ ...deposit(43n), destination: SANDBOX_TREASURY });
    const html = resultHtml(await lookUp(reads(real()), { ...config, deployments: current }, EXAMPLE_TX, []));
    expect(html).toContain('Credited to customer ID 43');
  });

  it('keeps the customer ID of a paid payment the admin released later', async () => {
    const settled = { kind: 'release' as const, txHash: 'c'.repeat(64), customerId: '43' };
    scanned(deposit(43n, settled));
    expect(await shown(reads(real()))).toContain('Credited to customer ID 43');
    scanned(deposit(999n, { ...settled, creditTx: 'd'.repeat(64) }));
    expect(await shown(reads(real()))).toContain('Matched by hand. A person at the business approved this credit.');
  });

  it('shows a saved held payment as refunded once only its refund is still on chain', async () => {
    settledOnChain(new Map([[`6:${NONCE}`, { kind: 'refund', txHash: 'c'.repeat(64) }]]));
    const html = await shown(reads(real()), [deposit(999n)]);
    expect(html).toContain('Refunded to the sender');
    expect(html).not.toContain('id="claim"');
  });

  it('says so when one transaction pays the business twice', async () => {
    const twice = {
      ...reads(real()),
      iris: (url: string) =>
        Promise.resolve(url.includes('/6?') ? reply(200, { messages: [real(), real()] }) : reply(404, {})),
    };
    expect(await shown(twice)).toContain('more than one payment');
    expect(await shown(reads(real()))).not.toContain('more than one payment');
  });

  it('says so when a transaction also pays a deposit address', async () => {
    scanned(deposit(43n));
    const plain: Log = {
      address: CHAINS['base-sepolia'].usdc,
      topics: encodeEventTopics({
        abi: erc20Abi,
        eventName: 'Transfer',
        args: { from: PAYER, to: depositAddressOf(config.deployments, 'base-sepolia', 43n) ?? '0x' },
      }) as [Hex, ...Hex[]],
      data: encodeAbiParameters([{ type: 'uint256' }], [2_000_000n]),
      blockHash: '0x1',
      blockNumber: 1n,
      logIndex: 0,
      transactionHash: EXAMPLE_TX,
      transactionIndex: 0,
      removed: false,
    };
    const open: Reads['open'] = () =>
      Promise.resolve({
        block: 1n,
        logs: [plain],
        head: () => Promise.resolve(1n),
        sent: () => Promise.resolve([]),
        balance: () => Promise.resolve(0n),
      });
    expect(await shown({ ...reads(real()), open })).toContain('more than one payment');
  });

  it('asks the deposit address question beside the Stellar read, not before it', async () => {
    let started = (): void => undefined;
    const scanning = new Promise<void>((resolve) => {
      started = resolve;
    });
    vi.mocked(scan).mockImplementation(() => {
      started();
      return Promise.resolve({ deposits: [], settlements: new Map(), fromLedger: 1, latestLedger: 2 });
    });
    const open: Reads['open'] = async () => {
      await scanning;
      return undefined;
    };
    expect(await shown({ ...reads(real()), open })).toContain('Arrived on Stellar');
  });

  it('says refunded and links the refund on the source network', async () => {
    const settled = { kind: 'refund' as const, txHash: 'c'.repeat(64) };
    const refund = '0x' + 'd'.repeat(64);
    const html = await shown(reads(real(), refund), [deposit(999n, settled)]);
    expect(html).toContain('Refunded to the sender');
    expect(html).toContain('sepolia.basescan.org/tx/' + refund);
  });

  it('finds a Test mode payment and says which treasury it went to', async () => {
    const test = withSandboxTreasury(SANDBOX_TREASURY);
    const { sandbox } = test.deployments;
    if (!sandbox) throw new Error('no Test mode treasury');
    sandbox.receiver = { ...sandbox.receiver, id: config.deployments.receiver.id };
    const only = {
      ...test,
      deployments: { ...test.deployments, receiver: { ...sandbox.receiver, id: SANDBOX_TREASURY }, history: [] },
    };
    const html = resultHtml(await lookUp(reads({ ...real(), destinationMintTxHash: undefined }), only, EXAMPLE_TX, []));
    expect(html).toContain('Test mode treasury');
  });

  it('finds a burn to the receiver of an earlier Test mode pair', async () => {
    const test = withSandboxTreasury(SANDBOX_TREASURY);
    const { sandbox } = test.deployments;
    if (!sandbox) throw new Error('no Test mode treasury');
    const earlier = { ...sandbox, receiver: { ...sandbox.receiver, id: config.deployments.receiver.id } };
    const only = {
      ...test,
      deployments: {
        ...test.deployments,
        receiver: { ...sandbox.receiver, id: SANDBOX_TREASURY },
        history: [],
        sandbox: { ...sandbox, receiver: { ...sandbox.receiver, id: SANDBOX_TREASURY }, history: [earlier] },
      },
    };
    const html = resultHtml(await lookUp(reads({ ...real(), destinationMintTxHash: undefined }), only, EXAMPLE_TX, []));
    expect(html).toContain('Test mode treasury');
  });

  it.each([
    [429, 'rate-limited'],
    [500, 'iris-down'],
  ])('reports status %i from Iris as %s', async (status, failure) => {
    const from = { ...reads(undefined), iris: () => Promise.resolve(reply(status, {})) };
    await expect(shown(from)).rejects.toEqual(new LookupFailed(failure as 'iris-down'));
    expect(failureHtml(failure as 'iris-down')).toContain('Try again');
  });

  it('reports a Stellar read that fails', async () => {
    vi.mocked(scan).mockRejectedValue(new Error('down'));
    await expect(shown(reads(real()))).rejects.toMatchObject({ failure: 'rpc-down' });
  });

  it.each([
    ['an ordinary wallet', undefined, 'This is my payment'],
    ['a delegating wallet', `0xef0100${'1'.repeat(40)}`, 'This is my payment'],
    ['a contract wallet', '0x6080', 'cannot sign this way'],
  ])('offers %s the right way to claim a held payment', async (_, code, text) => {
    scanned(deposit(null));
    const html = await shown({ ...reads(real()), code: () => Promise.resolve(code as `0x${string}` | undefined) });
    expect(html).toContain(text);
    expect(html.includes('id="claim"')).toBe(text === 'This is my payment');
  });

  it('offers the claim form on a held payment found by its Stellar hash', async () => {
    scanned(deposit(null));
    const html = resultHtml(await lookUp(reads(real()), config, deposit(null).txHash, []));
    expect(html).toContain('id="claim"');
    expect(html).toContain('No transaction, no fee, nothing sent to a server.');
  });

  it('does not offer to sign when the paying wallet cannot be checked', async () => {
    scanned(deposit(null));
    const html = await shown({ ...reads(real()), code: () => Promise.reject(new Error('down')) });
    expect(html).toContain('could not check the paying wallet');
    expect(html).not.toContain('id="claim"');
  });

  it('offers no claim on a payment that is already credited', async () => {
    scanned(deposit(43n));
    expect(await shown(reads(real()))).not.toContain('This is my payment');
  });

  it('asks for the hash in one field, keeps it in the address and offers the example', () => {
    const html = pageHtml('"><b>');
    expect(html).toContain('name="tx"');
    expect(html).toContain('method="get"');
    expect(html).toContain(`deposit.html?tx=${EXAMPLE_TX}`);
    expect(html).not.toContain('value=""><b>');
    expect(html).not.toContain('role="status"');
    expect(readFileSync(new URL('deposit.html', import.meta.url), 'utf8')).toContain('id="said" role="status"');
  });

  it('puts the focus back in the field after a search, and takes none on a fresh page', () => {
    expect(pageHtml(EXAMPLE_TX)).toContain(' autofocus ');
    expect(pageHtml('')).not.toContain('autofocus');
  });
});

describe("Circle's transfer, step by step", () => {
  const BURNED = 1798104826;
  const ARRIVED = 1798104849;
  const SENT = 1798104944;
  const BACK = 1798104961;
  const MINT = `0x${'d'.repeat(64)}`;
  const refunded = { kind: 'refund' as const, txHash: 'c'.repeat(64), at: SENT };
  const at = (time: number): string => `${new Date(time * 1000).toISOString().slice(11, 19)} UTC`;
  const clocked = (): Reads => ({
    ...reads(real(), MINT),
    sourceTime: (_, tx) => Promise.resolve(tx === MINT ? BACK : BURNED),
  });
  const times = (html: string): string[] => html.match(/\d\d:\d\d:\d\d UTC/g) ?? [];
  const steps = async (from: Reads, snapshot: Deposit[] = [], tx: string = EXAMPLE_TX): Promise<string> => {
    const found = await lookUp(from, config, tx, snapshot);
    return stepsHtml((await readLate(from, found)) ?? found);
  };

  it('lists a refund with four times, each from its own source', async () => {
    const html = await steps(clocked(), [deposit(999n, refunded)]);
    expect(html).toContain("Circle's transfer, step by step");
    expect(times(html)).toEqual([BURNED, ARRIVED, SENT, BACK].map(at));
    expect(html).toContain('Refund received on Base Sepolia');
    expect(resultHtml(await lookUp(clocked(), config, EXAMPLE_TX, [deposit(999n, refunded)]))).not.toContain(
      '<dt>Sent</dt>',
    );
  });

  it('never lends the arrival time to a burn it could not read', async () => {
    scanned(deposit(43n));
    const html = await steps({ ...reads(real()), sourceTime: () => Promise.reject(new Error('down')) });
    expect(html).toContain('Time not read.');
    expect(times(html)).toEqual([at(ARRIVED)]);
  });

  it('gives an automatic credit no time of its own', async () => {
    scanned(deposit(43n));
    const html = await steps(clocked());
    expect(html).toContain('In the same transaction.');
    expect(times(html)).toEqual([BURNED, ARRIVED].map(at));
  });

  it('names the state of a step, not by its icon alone', async () => {
    expect(await steps(clocked(), [deposit(999n, refunded)])).toContain('<span class="sr">Done</span>');
    scanned(deposit(null));
    const held = await steps(clocked());
    expect(held).toContain('aria-current="step"><span class="sd"><span class="sr">In progress</span>');
  });

  it('gives no time to the step Circle signs', async () => {
    const html = await steps(clocked(), [deposit(999n, refunded)]);
    const [signed = ''] = /Signed by Circle.*?<\/li>/.exec(html) ?? [];
    expect(signed).toContain('Circle publishes no time for this step.');
    expect(signed).toContain("See Circle's answer");
    expect(signed).not.toContain('UTC');
  });

  it('times a release with no earlier credit, and a hand credit before a release', async () => {
    const release = { kind: 'release' as const, txHash: 'c'.repeat(64), customerId: '43', at: SENT };
    const alone = await steps(clocked(), [deposit(43n, release)]);
    expect(alone).toContain('Credited to customer ID 43');
    expect(alone).toContain('In the same transaction.');
    expect(alone).toContain('Released for customer ID 43');
    expect(times(alone).at(-1)).toBe(at(SENT));
    const matched = await steps(clocked(), [deposit(999n, { ...release, creditTx: 'e'.repeat(64), creditAt: BACK })]);
    expect(matched).toContain('Matched by hand');
    expect(times(matched).at(-1)).toBe(at(BACK));
  });

  it('says the time is the second approval when two approvers signed', async () => {
    const said = 'Two approvers signed. This is the time of the second.';
    expect(await steps(clocked(), [deposit(999n, { ...refunded, firstApprover: 'G' })])).toContain(said);
    expect(await steps(clocked(), [deposit(999n, refunded)])).not.toContain(said);
  });

  it('keeps the recorded arrival and refund times once the RPC has dropped its events', async () => {
    const recorded = parseDeposits(readFileSync(new URL('../../data/desk-snapshot.json', import.meta.url), 'utf8'));
    const html = await steps(clocked(), recorded);
    expect(html).toContain('24 Dec, 09:34:09 UTC');
    expect(html).toContain('24 Dec, 09:35:44 UTC');
  });

  it('shows the result before it reads the refund time', async () => {
    const sourceTime = vi.fn<Reads['sourceTime']>(() => Promise.resolve(BURNED));
    const found = await lookUp({ ...clocked(), sourceTime }, config, EXAMPLE_TX, [deposit(999n, refunded)]);
    expect(sourceTime).toHaveBeenCalledTimes(1);
    expect(stepsHtml(found)).toContain('Reading the time.');
  });

  it('keeps the refund link when its time cannot be read, and says when there is no refund yet', async () => {
    const failing: Reads = { ...clocked(), sourceTime: () => Promise.reject(new Error('down')) };
    const unread = await steps(failing, [deposit(999n, refunded)]);
    expect(unread).toContain(`sepolia.basescan.org/tx/${MINT}`);
    expect(times(unread)).toEqual([ARRIVED, SENT].map(at));
    const waiting = await steps({ ...clocked(), iris: irisOf(real()) }, [deposit(999n, refunded)]);
    expect(waiting).toContain('Not found yet.');
    const refusing: Reads = {
      ...clocked(),
      iris: (url) => (url.includes('/27?') ? Promise.resolve(reply(429, {})) : irisOf(real())(url)),
    };
    const refused = resultHtml(await lookUp(refusing, config, EXAMPLE_TX, [deposit(999n, refunded)]));
    expect(refused).toContain("Circle's answer could not be read.");
    expect(refused).toContain('Check again');
  });

  it('gives a hand match with no recorded time no time, never the release time', async () => {
    const release = { kind: 'release' as const, txHash: 'c'.repeat(64), customerId: '43', at: SENT };
    const html = await steps(clocked(), [deposit(999n, { ...release, creditTx: 'e'.repeat(64) })]);
    expect(html).toContain('Matched by hand');
    expect(times(html)).toEqual([BURNED, ARRIVED].map(at));
  });

  it('shows a Stellar hash result before it reads the source network', async () => {
    const paid = deposit(43n);
    scannedWithBurn(paid);
    const sourceTime = vi.fn<Reads['sourceTime']>(() => Promise.resolve(BURNED));
    const found = await lookUp({ ...clocked(), sourceTime }, config, paid.txHash, []);
    expect(sourceTime).not.toHaveBeenCalled();
    expect(stepsHtml(found)).toContain('Reading the time.');
  });

  it('asks Circle by nonce for a burn the arrival does not record', async () => {
    const paid = deposit(null);
    scanned(paid);
    const from: Reads = {
      ...clocked(),
      iris: (url) => Promise.resolve(reply(200, url.includes('?nonce=') ? { sourceTxHash: EXAMPLE_TX } : {})),
    };
    const found = await lookUp(from, config, paid.txHash, []);
    const read = (await readLate(from, found)) ?? found;
    expect(read.deposit?.chain?.cctp?.burnTx).toBe(EXAMPLE_TX);
    expect(times(stepsHtml(read))).toEqual([BURNED, ARRIVED].map(at));
  });

  it('reads the burn time for a Stellar hash, and says when no burn is known', async () => {
    const paid = deposit(43n);
    scanned(paid);
    expect(await steps(clocked(), [], paid.txHash)).toContain('Sending transaction not known.');
    scannedWithBurn(paid);
    expect(times(await steps(clocked(), [], paid.txHash))).toEqual([BURNED, ARRIVED].map(at));
  });

  it('names each transaction once, in the steps and not again in the table', async () => {
    scanned(deposit(999n, refunded));
    const html = await shown(clocked(), [deposit(999n, refunded)]);
    expect(html).toContain("Circle's transfer, step by step");
    for (const label of ['Source transaction', 'Stellar transaction', 'Refund transaction'])
      expect(html).not.toContain(label);
    for (const tx of [EXAMPLE_TX, 'b'.repeat(64), MINT]) expect(html.split(`/tx/${tx}"`)).toHaveLength(2);
    scanned();
    const onTheWay = await shown(reads({ ...real(), destinationMintTxHash: undefined }));
    expect(onTheWay).toContain('Source transaction');
  });

  it('lists nothing before the arrival or for another business, and calls that time Sent', async () => {
    const onTheWay = await shown(reads({ ...real(), destinationMintTxHash: undefined }));
    expect(onTheWay).not.toContain('step by step');
    expect(onTheWay).toContain('<dt>Sent</dt>');
    expect(onTheWay).toContain(at(BURNED));
    const other = real();
    other.message = other.message.replace(
      /9d4500487d81899ce56f3427e399e47ea9b07be9e42394de9fc723355a25ba90/g,
      '11'.repeat(32),
    );
    expect(await shown(reads(other))).not.toContain('step by step');
  });
});

const account = privateKeyToAccount(`0x${'11'.repeat(32)}`);

const wallet = (address: string): EIP1193Provider => ({
  on: () => undefined,
  removeListener: () => undefined,
  request: (async ({ method, params }: { method: string; params?: unknown[] }) => {
    if (method === 'eth_requestAccounts') return [address];
    if (method !== 'personal_sign') throw new Error(`unexpected ${method}`);
    return account.signMessage({ message: { raw: params?.[0] as `0x${string}` } });
  }) as EIP1193Provider['request'],
});

describe('signing a claim', () => {
  const held = (): Deposit => {
    const paid = deposit(null);
    const { chain } = paid;
    if (!chain?.cctp) throw new Error('no CCTP record');
    return { ...paid, sender: account.address, chain: { ...chain, cctp: { ...chain.cctp, burnTx: EXAMPLE_TX } } };
  };

  it('gives a link the claim module accepts', async () => {
    const signed = await signClaim(wallet(account.address), held(), '43', irisOf(real()));
    if (!('code' in signed)) throw new Error('not signed');
    expect(await verifyClaim(signed.code, held())).toMatchObject({ ok: true, customerId: '43' });
    const html = claimedHtml(signed.code, 'https://desk.example/deposit?tx=1');
    const link = `https://desk.example/index.html#claim=${signed.code}`;
    expect(html).toContain(`class="mono claim-link">${link}</p>`);
    expect(html).toContain(`data-copy="${link}"`);
  });

  it('reads the burn again when the page could not', async () => {
    const unread = { ...deposit(43n), sender: account.address };
    const iris: Reads['iris'] = () => Promise.resolve(reply(200, { sourceTxHash: EXAMPLE_TX }));
    expect(await signClaim(wallet(account.address), unread, '43', iris)).toHaveProperty('code');
  });

  it('refuses a customer ID past the 64-bit limit before asking the wallet', async () => {
    expect(await signClaim(wallet(account.address), held(), '18446744073709551616', irisOf(real()))).toEqual({
      badId: true,
    });
    expect(await signClaim(wallet(account.address), held(), '18446744073709551615', irisOf(real()))).toHaveProperty(
      'code',
    );
  });

  it('tells a wallet that did not pay, before any signature', async () => {
    expect(await signClaim(wallet(PAYER), held(), '43', irisOf(real()))).toEqual({ wrongWallet: PAYER });
    expect(wrongWalletHtml(PAYER, account.address)).toContain('did not send the payment');
  });
});

describe('whether a paying address is a contract', () => {
  it.each([
    [undefined, false],
    ['0x', false],
    [`0xef0100${'1'.repeat(40)}`, false],
    ['0x6080', true],
  ] as const)('reads code %s as %s', async (code, contract) => {
    const read = () => Promise.resolve(code as `0x${string}` | undefined);
    expect(await holdsCode('base-sepolia', `0x${'35'.repeat(20)}`, read)).toBe(contract);
  });
});

describe('sourceTime', () => {
  const node = (receipt: unknown) =>
    custom(
      {
        request: ({ method }: { method: string }) =>
          Promise.resolve(method === 'eth_getTransactionReceipt' ? receipt : { timestamp: '0x6b3e2f0a' }),
      },
      { retryCount: 0 },
    );
  const receipt = { blockNumber: '0x64', logs: [], status: '0x1', type: '0x2' };

  it('asks the next node when one has pruned the receipt', async () => {
    await expect(sourceTime('ethereum-sepolia', EXAMPLE_TX, [node(null), node(receipt)])).resolves.toBe(0x6b3e2f0a);
  });

  it('rejects when no node has the receipt', async () => {
    await expect(sourceTime('ethereum-sepolia', EXAMPLE_TX, [node(null), node(null)])).rejects.toThrow(
      'could not be found',
    );
  });
});
