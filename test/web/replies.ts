import {
  Account,
  Address,
  Contract,
  Keypair,
  Networks,
  StrKey,
  Transaction,
  TransactionBuilder,
  nativeToScVal,
  scValToNative,
  xdr,
} from '@stellar/stellar-sdk';
import type { Page, Route } from 'playwright';
import sandboxSender from '../../data/sandbox-sender.json' with { type: 'json' };
import { CHAINS, USDC_ASSET } from '../../src/burn/chains.ts';
import { approverOf } from '../../src/deploy/record.ts';
import { STELLAR_TOKEN_MESSENGER_MINTER } from '../../src/scan/message.ts';
import { EXAMPLES } from '../../src/web/memos-model.ts';
import { config } from '../../src/web/testing.ts';

export type ContractSays = 'refuse' | 'accept' | 'down';

export interface Chain {
  receipt: 'none' | 'success' | 'failed' | 'down';
  count: number;
  asked: number;
  lastAt: number;
}

interface Money {
  held: bigint;
  events: object[];
}

export type TestMode = ReturnType<typeof testModeReplies>;

export const LEDGER = 2_000_000;
export const cors = {
  'access-control-allow-origin': '*',
  'access-control-allow-headers': '*',
  'access-control-allow-methods': '*',
};
export const answers = (status: number, body: object) => ({
  status,
  headers: cors,
  contentType: 'application/json',
  body: JSON.stringify(body),
});
const balanceEntry = (amount: bigint): string => {
  const val = xdr.ScVal.scvMap([
    new xdr.ScMapEntry({ key: xdr.ScVal.scvSymbol('amount'), val: nativeToScVal(amount, { type: 'i128' }) }),
  ]);
  return xdr.LedgerEntryData.contractData(
    new xdr.ContractDataEntry({
      ext: xdr.ExtensionPoint.v0(),
      contract: new Address(config.deployments.usdc).toScAddress(),
      key: xdr.ScVal.scvVoid(),
      durability: xdr.ContractDataDurability.persistent,
      val,
    }),
  ).toXdr('base64');
};
const stellarReply = (method: string): { result: unknown } | { error: { code: number; message: string } } => {
  if (method === 'getHealth')
    return {
      result: {
        status: 'healthy',
        latestLedger: LEDGER,
        oldestLedger: LEDGER - 100_000,
        ledgerRetentionWindow: 100_000,
      },
    };
  if (method === 'getEvents')
    return {
      result: {
        events: [],
        cursor: `${(BigInt(LEDGER) << 32n).toString().padStart(19, '0')}-0000000001`,
        latestLedger: LEDGER,
      },
    };
  if (method === 'getLedgerEntries')
    return { result: { entries: [{ xdr: balanceEntry(123_400_000n) }], latestLedger: LEDGER } };
  if (method === 'getLatestLedger') return { result: { id: '0'.repeat(64), protocolVersion: 23, sequence: LEDGER } };
  return { error: { code: -32601, message: 'Method not found' } };
};
const evmReply = (method: string): unknown => {
  if (method === 'eth_blockNumber') return '0x100000';
  if (method === 'eth_getLogs') return [];
  if (method === 'eth_getTransactionReceipt') return null;
  if (method === 'eth_call') return '0x' + '0'.repeat(64);
  return '0x0';
};
const [POOL, SENDER] = [EXAMPLES[0][1], EXAMPLES[1][1]];
const horizonRecords = (url: URL): unknown[] => {
  const deposit = (days: number, memo?: string) => ({
    paging_token: String(100 - days),
    type: 'payment',
    transaction_successful: true,
    created_at: new Date(Date.now() - days * 86_400_000).toISOString(),
    transaction_hash: 'c'.repeat(64),
    from: SENDER,
    to: POOL,
    amount: '25.0000000',
    asset_type: 'native',
    transaction: { memo_type: memo === undefined ? 'none' : 'text', ...(memo !== undefined && { memo }) },
  });
  const opened = { ...deposit(30), paging_token: '1', type: 'create_account', account: SENDER };
  const records = [deposit(1), deposit(2, '1234'), deposit(6, '1234')];
  return url.pathname.includes(POOL) ? records : [...records, opened];
};
// Stellar's test network for the refund trial: an offer can be claimed once.
const testnetReplies = () => {
  const claimed = new Set<string>();
  return (route: Route, json: (data: unknown) => Promise<void>): Promise<void> | undefined => {
    const request = route.request();
    const [, root, id, part] = new URL(request.url()).pathname.split('/');
    if (part === 'operations') return json({ _embedded: { records: [] } });
    if (root === 'accounts' && id !== undefined && part === undefined)
      return json({ sequence: '100', data: {}, balances: [] });
    if (root !== 'transactions' || request.method() !== 'POST') return undefined;
    const envelope = new URLSearchParams(request.postData() ?? '').get('tx') ?? '';
    const [operation] = (TransactionBuilder.fromXdr(envelope, Networks.TESTNET) as Transaction).operations;
    if (operation?.type !== 'claimClaimableBalance') return json({ successful: true });
    if (claimed.has(operation.balanceId))
      return route.fulfill(
        answers(400, {
          extras: { result_codes: { transaction: 'tx_failed', operations: ['op_does_not_exist'] } },
        }),
      );
    claimed.add(operation.balanceId);
    return json({ successful: true });
  };
};

export const cannedRoute = (problems: string[]) => {
  let directoryReads = 0;
  const testnet = testnetReplies();
  return (route: Route) => {
    const request = route.request();
    if (request.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: cors });
    const body = request.postData() ?? '';
    const method = /"method":"(\w+)"/.exec(body)?.[1] ?? '';
    const id = Number(/"id":(\d+)/.exec(body)?.[1] ?? 1);
    const host = new URL(request.url()).hostname;
    const json = (data: unknown) =>
      route.fulfill({ contentType: 'application/json', headers: cors, body: JSON.stringify(data) });
    if ((host === 'horizon.stellar.org' || host === 'api.stellar.expert') && request.method() !== 'GET')
      problems.push(`memos: ${request.method()} ${request.url()} is not a read.`);
    if (host === 'api.stellar.expert') {
      directoryReads += 1;
      return directoryReads === 1
        ? route.fulfill({ status: 404, headers: cors })
        : json({ name: 'Binance', tags: ['exchange'] });
    }
    if (host === 'horizon.stellar.org') {
      const url = new URL(request.url());
      const [, root, , part] = url.pathname.split('/');
      if (root === 'accounts' && part === undefined) return json({ sequence: '1', data: {}, balances: [] });
      const empty = url.pathname === '/claimable_balances' || url.pathname.endsWith('/operations');
      const records = empty ? [] : horizonRecords(url);
      return json({ _embedded: { records: root === 'transactions' ? records.slice(0, 1) : records } });
    }
    if (host === 'friendbot.stellar.org') return json({ successful: true });
    const tried = host === 'horizon-testnet.stellar.org' ? testnet(route, json) : undefined;
    if (tried) return tried;
    if (host === 'soroban-testnet.stellar.org') return json({ jsonrpc: '2.0', id, ...stellarReply(method) });
    if (new URL(request.url()).pathname === '/webhooks')
      return json([
        {
          id: `evt_${'a'.repeat(64)}`,
          type: 'deposit.unmatched',
          at: 1_797_336_000,
          valid: true,
          body: JSON.stringify({ txHash: 'b'.repeat(64) }),
        },
      ]);
    if (method.startsWith('eth_')) return json({ jsonrpc: '2.0', id, result: evmReply(method) });
    if (host.endsWith('circle.com')) return json({ messages: [] });
    return route.fulfill({ status: 204, headers: cors });
  };
};

export const testPaymentRoute = (offer: () => object) => (route: Route) => {
  const method = route.request().method();
  if (method === 'OPTIONS') return route.fulfill({ status: 204, headers: cors });
  if (method === 'POST')
    return route.fulfill(
      answers(200, { txHash: `0x${'1'.repeat(64)}`, customerId: '7', outcome: 'paid', amount: '1' }),
    );
  return route.fulfill(answers(200, offer()));
};

export const pressRetry = (page: Page): Promise<void> =>
  page.evaluate(() => {
    const press = document.createElement('button');
    press.setAttribute('data-retry', '');
    document.body.append(press);
    press.click();
    press.remove();
  });

export const contractRoute = (shared: { contractSays: ContractSays }) => {
  const account = xdr.LedgerEntryData.account(
    new xdr.AccountEntry({
      accountId: Keypair.fromPublicKey(config.deployments.deployer).xdrPublicKey(),
      balance: 0n,
      seqNum: 1n,
      numSubEntries: 0,
      inflationDest: null,
      flags: 0,
      homeDomain: '',
      thresholds: Buffer.alloc(4, 1),
      signers: [],
      ext: xdr.AccountEntryExt.v0(),
    }),
  ).toXdr('base64');
  const codes: Record<string, number> = { settle_refund: 1, release_unrecorded: 10, receive: 6002 };
  return (route: Route) => {
    const { id, method, params } = route.request().postDataJSON() as {
      id: number;
      method: string;
      params?: { transaction?: string; keys?: string[] };
    };
    const accountRead =
      method === 'getLedgerEntries' && xdr.LedgerKey.fromXdr(params?.keys?.[0] ?? '', 'base64').type === 'account';
    if (!accountRead && method !== 'simulateTransaction') return route.fallback();
    if (shared.contractSays === 'down') return route.abort();
    const reply = (result: object) =>
      route.fulfill(answers(200, { jsonrpc: '2.0', id, result: { latestLedger: LEDGER, ...result } }));
    if (accountRead) return reply({ entries: [{ key: params?.keys?.[0], xdr: account }] });
    const [op] = new Transaction(params?.transaction ?? '', Networks.TESTNET).operations;
    if (op?.type !== 'invokeHostFunction' || op.func.type !== 'hostFunctionTypeInvokeContract') return route.abort();
    const name = op.func.invokeContract.functionName.toString();
    if (name !== 'balance' && shared.contractSays === 'refuse') {
      const [signer] = op.func.invokeContract.args;
      const replay =
        name === 'settle_refund' &&
        signer &&
        scValToNative(signer) === approverOf(config.deployments, config.deployments.treasury.id);
      return reply({ error: `HostError: Error(Contract, #${String(replay ? 3 : codes[name])})` });
    }
    return reply({
      minResourceFee: '1',
      results: [{ auth: [], xdr: nativeToScVal(5_000_000n, { type: 'i128' }).toXdr('base64') }],
    });
  };
};

export const testModeReplies = () => {
  const { sandbox } = config.deployments;
  if (!sandbox) throw new Error('The deployments record no Test mode pair.');
  const sc = (value: string, type: 'symbol' | 'string'): string => nativeToScVal(value, { type }).toXdr('base64');
  const at = (id: string): string => new Address(id).toScVal().toXdr('base64');
  const opened = [1, 2].map((n) => ({
    id: `000000000000000000${String(n)}-0000000000`,
    contractId: sandbox.usdc,
    ledger: LEDGER - n,
    ledgerClosedAt: new Date(Date.now() - n * 60_000).toISOString(),
    txHash: String(n).repeat(64),
    topic: [sc('transfer', 'symbol'), at(sandbox.receiver.id), at(sandbox.treasury.id), sc(USDC_ASSET, 'string')],
    value: nativeToScVal(10_000_000n, { type: 'i128' }).toXdr('base64'),
  }));
  const burnEnvelope = (nonce: number): string => {
    const message = Buffer.alloc(376);
    message.fill(nonce, 12, 44);
    message.set(Buffer.from(CHAINS['ethereum-sepolia'].tokenMessenger.slice(2), 'hex'), 56);
    message.set(STELLAR_TOKEN_MESSENGER_MINTER, 76);
    message.set(StrKey.decodeContract(sandbox.receiver.id), 184);
    message.set(Buffer.from(sandboxSender.address.slice(2), 'hex'), 260);
    return new TransactionBuilder(new Account(sandboxSender.stellar, '1'), {
      fee: '100',
      networkPassphrase: Networks.TESTNET,
    })
      .addOperation(new Contract(sandbox.receiver.id).call('receive', nativeToScVal(message, { type: 'bytes' })))
      .setTimeout(0)
      .build()
      .toEnvelope()
      .toXdr('base64');
  };
  const openDeposits = (page: Page, listed: () => typeof opened = () => opened) =>
    page.route('https://soroban-testnet.stellar.org/**', (route) => {
      const body = route.request().postData() ?? '';
      const reply = (result: object) =>
        route.fulfill(answers(200, { jsonrpc: '2.0', id: Number(/"id":(\d+)/.exec(body)?.[1] ?? 1), result }));
      if (body.includes('"getTransaction"'))
        return reply({ envelopeXdr: burnEnvelope(body.includes('1'.repeat(64)) ? 1 : 2) });
      if (body.includes('"getEvents"') && body.includes(at(sandbox.treasury.id)))
        return reply({
          events: listed(),
          cursor: `${(BigInt(LEDGER) << 32n).toString().padStart(19, '0')}-0000000001`,
          latestLedger: LEDGER,
        });
      return route.fallback();
    });
  return { sandbox, sc, at, burnEnvelope, opened, openDeposits };
};

export const moneyRoute =
  ({ at, burnEnvelope }: TestMode, money: Money) =>
  (route: Route) => {
    const body = route.request().postData() ?? '';
    const method = /"method":"(\w+)"/.exec(body)?.[1];
    const reply = (result: unknown) =>
      route.fulfill(answers(200, { jsonrpc: '2.0', id: Number(/"id":(\d+)/.exec(body)?.[1] ?? 1), result }));
    if (method === 'eth_call' && money.held > 0n) return reply('0x' + money.held.toString(16).padStart(64, '0'));
    if (money.events.length === 0) return route.fallback();
    if (method === 'getTransaction') return reply({ envelopeXdr: burnEnvelope(1) });
    if (method === 'getEvents' && body.includes(at(config.deployments.treasury.id)))
      return reply({
        events: money.events,
        cursor: `${(BigInt(LEDGER) << 32n).toString().padStart(19, '0')}-0000000001`,
        latestLedger: LEDGER,
      });
    return route.fallback();
  };

export const creditEvent = ({ at, sc }: TestMode) => ({
  id: '0000000000000000009-0000000000',
  contractId: config.deployments.usdc,
  ledger: LEDGER - 5,
  ledgerClosedAt: new Date().toISOString(),
  txHash: '9'.repeat(64),
  topic: [
    sc('transfer', 'symbol'),
    at(sandboxSender.stellar),
    at(config.deployments.treasury.id),
    sc(USDC_ASSET, 'string'),
  ],
  value: nativeToScVal(
    { amount: 20_000_000n, to_muxed_id: 7n },
    { type: { amount: ['symbol', 'i128'], to_muxed_id: ['symbol', 'u64'] } },
  ).toXdr('base64'),
});

export const chainRoute = (chain: Chain) => {
  const hex = (n: number): string => '0x' + n.toString(16);
  const answer = (method: string): { result?: unknown; error?: unknown } => {
    if (chain.receipt === 'down') return { error: { code: -32005, message: 'rate limited' } };
    if (method === 'eth_getTransactionReceipt')
      return {
        result:
          chain.receipt === 'none'
            ? null
            : {
                blockHash: '0x' + '1'.repeat(64),
                blockNumber: '0x1',
                transactionHash: '0xabc123',
                transactionIndex: '0x0',
                from: '0x' + '2'.repeat(40),
                to: '0x' + '3'.repeat(40),
                cumulativeGasUsed: '0x1',
                gasUsed: '0x1',
                effectiveGasPrice: '0x1',
                logs: [],
                logsBloom: '0x' + '0'.repeat(512),
                status: chain.receipt === 'success' ? '0x1' : '0x0',
                type: '0x2',
                contractAddress: null,
              },
      };
    if (method === 'eth_getTransactionByHash')
      return {
        result: {
          hash: '0xabc123',
          nonce: '0x5',
          from: '0x' + '2'.repeat(40),
          to: '0x' + '3'.repeat(40),
          value: '0x0',
          input: '0x',
          gas: '0x1',
          gasPrice: '0x1',
          type: '0x0',
          blockHash: null,
          blockNumber: null,
          transactionIndex: null,
          v: '0x1b',
          r: '0x1',
          s: '0x1',
        },
      };
    return { result: hex(chain.count) };
  };
  return async (route: Route) => {
    const body = route.request().postData() ?? '';
    const rpcMethod = /"method":"(eth_getTransactionReceipt|eth_getTransactionByHash|eth_getTransactionCount)"/.exec(
      body,
    )?.[1];
    if (!rpcMethod) return route.fallback();
    chain.asked += 1;
    chain.lastAt = Date.now();
    const reply = answer(rpcMethod);
    const id = /"id":(\d+)/.exec(body)?.[1] ?? '1';
    return route.fulfill({
      contentType: 'application/json',
      body: JSON.stringify({ jsonrpc: '2.0', id: Number(id), ...reply }),
    });
  };
};
