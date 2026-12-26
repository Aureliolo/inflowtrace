import { readFileSync } from 'node:fs';
import { Address, StrKey, xdr } from '@stellar/stellar-sdk';
import { describe, expect, it } from 'vitest';
import { parseDeployments, receiversOf } from '../deploy/record.ts';
import { FORWARDERS } from './check.ts';
import { runGuard } from './cli.ts';
import { buildCustomerHook, buildHookData } from './hook.ts';

const receivers = (): string[] =>
  receiversOf(parseDeployments(readFileSync(new URL('../../data/deployments.json', import.meta.url), 'utf8')));
const hex = (b: Uint8Array): string => Buffer.from(b).toString('hex');
const word = (value: bigint | number): string => value.toString(16).padStart(64, '0');

const RECEIVER = hex(StrKey.decodeContract('CDU5IUAEQ7MBRGOOK3ZUE7RZTZD6VGYHX2PEEOKN5H6HEM2VUJN2SHX4'));
const FORWARDER = hex(StrKey.decodeContract(FORWARDERS.testnet));
const ZERO = word(0);
const OTHER = 'ab'.repeat(32);
// The DepositForBurn log of the first Ethereum Sepolia burn in docs/deployment.md.
const HASH = '0x992d6154648ba851838d22b135e0118d62b265fabde16d44b76083f909137d5e';
const MESSENGER = '0x8fe6b999dc680ccfdd5bf7eb0974218be2542daa';
const TOPICS = [
  '0x0c8c1cbdc5190613ebd485511d4e2812cfa45eecb79d845893331fedad5130a5',
  '0x0000000000000000000000001c7d4b196cb0c7b01d743fbc6116a902379c7238',
  '0x0000000000000000000000009ef2513068b57e791e193d9bb176216ca7182fc6',
  '0x00000000000000000000000000000000000000000000000000000000000003e8',
];

const instance = xdr.LedgerEntryData.contractData(
  new xdr.ContractDataEntry({
    ext: xdr.ExtensionPoint.v0(),
    contract: new Address(FORWARDERS.testnet).toScAddress(),
    key: xdr.ScVal.scvLedgerKeyContractInstance(),
    durability: xdr.ContractDataDurability.persistent,
    val: xdr.ScVal.scvBool(true),
  }),
).toXdr('base64');

interface Sent {
  amount?: number;
  recipient?: string;
  caller?: string;
  domain?: number;
  hook?: Uint8Array;
}

function log({
  amount = 1_000_120,
  recipient = RECEIVER,
  caller = RECEIVER,
  domain = 27,
  hook = buildCustomerHook(7n),
}: Sent) {
  const data = [
    word(amount),
    recipient,
    word(domain),
    'da6f9ee0786c812344d82817ef19b648b4af120f8bd10bf658e6b99eacff24b8',
    caller,
    word(120),
    word(224),
    word(hook.length),
    hex(hook).padEnd(Math.ceil(hook.length / 32) * 64, '0'),
  ];
  return { address: MESSENGER, topics: TOPICS, data: `0x${data.join('')}` };
}

function chain(receipt: object | null, horizon = 200, account: object = {}, found: object[] = []) {
  const urls: string[] = [];
  const fetch = (url: string, init: RequestInit) => {
    urls.push(url);
    const rpc = init.method === 'POST';
    const status = rpc ? 200 : horizon;
    const entries = typeof init.body === 'string' && init.body.includes('getLedgerEntries');
    const body = rpc ? { result: entries ? { entries: found, latestLedger: 1 } : receipt } : account;
    return Promise.resolve({ ok: status === 200, status, json: () => Promise.resolve(body) });
  };
  return { io: { fetch, sleep: () => Promise.resolve() }, urls };
}

const mined = (sent: Sent = {}) => chain({ status: '0x1', logs: [log(sent)] });
const check = (io: ReturnType<typeof chain>['io'], ...more: string[]) =>
  runGuard(['check', '--tx', HASH, '--chain', 'ethereum-sepolia', ...more], () => '', io, receivers);

const NOTHING = 'Nothing in this burn stops the mint.';
const UNREAD = 'The recipient was not looked up. Add --live to check that it exists and can hold USDC.';
const ACCOUNT = StrKey.encodeEd25519PublicKey(Buffer.alloc(32, 1));
const forwarded = (recipient: string = ACCOUNT): Sent => ({
  recipient: FORWARDER,
  caller: FORWARDER,
  hook: buildHookData({ recipient }),
});
const withMagic = (): Uint8Array => {
  const hook = buildHookData({ recipient: ACCOUNT });
  hook.set(Buffer.from('cctp-forward'));
  return hook;
};
const codes = (out: string): string[] => out.match(/(?<=^- (warning )?)[A-Z_]+/gm) ?? [];

describe('guard check --tx', () => {
  it('passes a real burn to our receiver, read from the source chain', async () => {
    const rpc = mined();
    expect(await check(rpc.io)).toEqual({ code: 0, out: NOTHING });
    expect(rpc.urls).toEqual(['https://ethereum-sepolia-rpc.publicnode.com']);
  });

  it('does not call a burn to a contract it does not know lost', async () => {
    const { code, out } = await check(mined({ recipient: OTHER }).io);
    expect(code).toBe(1);
    expect(out.split('\n')[0]).toBe(
      'This burn mints to a contract the guard does not know. Unless that contract exists and can pay the USDC out, it is stuck:',
    );
    expect(codes(out)).toEqual(['MINT_RECIPIENT_NOT_FORWARDER']);
  });

  it.each([
    ['No contract exists there on testnet.', []],
    ['A contract exists there on testnet.', [{ key: 'k', xdr: instance }]],
  ])('looks an unknown recipient contract up with --live: %s', async (said, entries) => {
    const rpc = chain({ status: '0x1', logs: [log({ recipient: OTHER })] }, 200, {}, entries);
    const { code, out } = await check(rpc.io, '--live');
    expect([code, codes(out)]).toEqual([1, ['MINT_RECIPIENT_NOT_FORWARDER']]);
    expect(out).toContain(said);
    expect(out).not.toContain('already fails');
  });

  it('keeps the refusal of an unknown contract when the chain cannot be read', async () => {
    const { io } = mined({ recipient: OTHER });
    const down = {
      ...io,
      fetch: (url: string, init: RequestInit) =>
        typeof init.body === 'string' && init.body.includes('getLedgerEntries')
          ? Promise.reject(new Error('down'))
          : io.fetch(url, init),
    };
    const { code, out } = await check(down, '--live');
    expect([code, codes(out)]).toEqual([1, ['MINT_RECIPIENT_NOT_FORWARDER']]);
    expect(out).toContain('The chain could not be read');
  });

  it('says burn, not plan, when a sent burn already fails', async () => {
    const { code, out } = await check(mined({ caller: OTHER }).io, '--live');
    expect([code, out.split('\n').at(-1)]).toEqual([
      1,
      'The recipient was not looked up, because the burn already fails.',
    ]);
  });

  it('refuses a caller that is not the receiver', async () => {
    const { code, out } = await check(mined({ caller: OTHER }).io);
    expect([code, codes(out)]).toEqual([1, ['DESTINATION_CALLER_NOT_RECEIVER']]);
    expect(out.split('\n')[0]).toBe('The receiver cannot deliver this burn:');
    expect(out).toContain('Only the address named as destinationCaller can deliver it');
    expect(out).not.toContain('spend the message');
  });

  it.each([
    ["Circle's magic bytes", withMagic()],
    ['a 4-byte payload', Buffer.concat([buildHookData({ recipient: ACCOUNT }), Buffer.alloc(4, 1)])],
  ])('passes a forwarder hook with %s', async (_name, hook) => {
    const { code, out } = await check(mined({ ...forwarded(), hook }).io);
    expect([code, out.split('\n').slice(0, 2)]).toEqual([0, [NOTHING, UNREAD]]);
  });

  it('only warns about an open caller on the forwarder route', async () => {
    const { code, out } = await check(mined({ ...forwarded(), caller: ZERO }).io);
    expect([code, codes(out)]).toEqual([0, ['DESTINATION_CALLER_NOT_FORWARDER', 'TRUSTLINE_REQUIRED']]);
    expect(out).toContain("Deliver it through the forwarder's mint_and_forward.");
  });

  it('gives no delivery advice for an open caller on a burn the forwarder refuses', async () => {
    const { code, out } = await check(mined({ ...forwarded(), caller: ZERO, hook: new Uint8Array(4) }).io);
    expect([code, codes(out)]).toEqual([1, ['HOOK_MALFORMED']]);
    expect(out).not.toContain('mint_and_forward');
  });

  it('says how to deliver an open caller burn to our receiver', async () => {
    const { out } = await check(mined({ caller: ZERO }).io);
    expect(out).toContain('Deliver it with inflowtrace relay.');
    expect(out).not.toContain('must be the Inflowtrace receiver');
  });

  it('says a contract recipient was not looked up', async () => {
    const { code, out } = await check(mined(forwarded(StrKey.encodeContract(Buffer.alloc(32, 3)))).io);
    expect([code, out]).toEqual([0, `${NOTHING}\n${UNREAD}`]);
  });

  it('says a forwarder burn to our receiver can be swept, not that it strands', async () => {
    const [ours = ''] = receivers();
    const { code, out } = await check(mined(forwarded(ours)).io);
    expect([code, codes(out)]).toEqual([1, ['HOOK_RECIPIENT_IS_RECEIVER']]);
    expect(out.split('\n')[0]).toBe('This burn would arrive without being booked:');
    expect(out).toContain('anyone can call sweep');
    expect(out).not.toContain('strand');
  });

  it('says nothing about the desk for a small forwarder burn', async () => {
    const { out } = await check(mined({ ...forwarded(), amount: 500_000 }).io);
    expect(codes(out)).toEqual(['TRUSTLINE_REQUIRED']);
  });

  it.each([
    ['RECIPIENT_ACCOUNT_MISSING', 404, {}, 'Create the account'],
    ['TRUSTLINE_MISSING', 200, { sequence: '1', data: {}, balances: [] }, 'Add a trustline'],
  ])('says %s can still be repaired', async (refused, status, account, repair) => {
    const rpc = chain({ status: '0x1', logs: [log(forwarded())] }, status, account);
    const { code, out } = await check(rpc.io, '--live');
    expect([code, codes(out)]).toEqual([1, [refused]]);
    expect(out.split('\n').slice(0, 2)).toEqual([
      'This burn cannot be delivered yet. The USDC is not lost:',
      'If it has already arrived, ignore this.',
    ]);
    expect(out).toContain(repair);
    expect(out).not.toContain('before the burn');
  });

  it('keeps a missing contract as stranded, without telling to act before the burn', async () => {
    const io = mined(forwarded(StrKey.encodeContract(Buffer.alloc(32, 3)))).io;
    const { out } = await check(io, '--live', '--json');
    const { refusals } = JSON.parse(out) as { refusals: { code: string; fix: string }[] };
    expect(refusals.map((r) => [r.code, r.fix])).toEqual([
      ['CONTRACT_NOT_FOUND', 'Check the address on a Stellar explorer.'],
    ]);
  });

  it.each([
    ['an open caller', { caller: ZERO }, 'DESTINATION_CALLER_NOT_RECEIVER'],
    ['an amount below the desk minimum', { amount: 500_000 }, 'AMOUNT_BELOW_MINIMUM'],
    ['no hook', { hook: new Uint8Array() }, 'HOOK_NOT_CUSTOMER_ID'],
  ])('only warns about %s, which does not stop the mint', async (_name, sent, warned) => {
    const { code, out } = await check(mined(sent).io);
    expect([code, out.split('\n')[0], codes(out)]).toEqual([0, NOTHING, [warned]]);
  });

  it('looks the forwarder recipient up with --live, and prints JSON with --json', async () => {
    const io = chain({ status: '0x1', logs: [log(forwarded())] }, 404);
    expect((await check(io.io)).code).toBe(0);
    const { code, out } = await check(io.io, '--live', '--json');
    const { refusals } = JSON.parse(out) as { refusals: { code: string }[] };
    expect([code, refusals.map((r) => r.code)]).toEqual([1, ['RECIPIENT_ACCOUNT_MISSING']]);
  });

  it.each([
    ['no such transaction', null, 'There is no transaction'],
    ['a reverted one', { status: '0x0', logs: [] }, 'reverted'],
    ['no burn', { status: '0x1', logs: [] }, 'holds no CCTP burn'],
    [
      'a burn logged by another contract',
      { status: '0x1', logs: [{ ...log({}), address: `0x${'11'.repeat(20)}` }] },
      'holds no CCTP burn',
    ],
    ['two burns', { status: '0x1', logs: [log({}), log({})] }, 'more than one burn'],
    ['a burn to another chain', { status: '0x1', logs: [log({ domain: 0 })] }, 'not sent to Stellar'],
  ])('cannot read %s', async (_name, receipt, reason) => {
    const { code, out } = await check(chain(receipt).io);
    expect(code).toBe(2);
    expect(out).toMatch(new RegExp(`^Cannot read the burn: .*${reason}`));
  });

  it('asks the backup node before giving up', async () => {
    const rpc = chain(null);
    await check(rpc.io);
    expect(rpc.urls[1]).toBe('https://sepolia.gateway.tenderly.co');
  });

  it.each([
    [['--tx', HASH, '--chain', 'ethereum'], 'The chain must be one of'],
    [['--tx', HASH, '--chain', 'base'], 'Mainnet burns are not read. Check the plan file instead.'],
    [['--tx', '0x12', '--chain', 'base-sepolia'], 'The transaction hash must be'],
    [['--tx', HASH], 'Usage:'],
    [['p.json', '--tx', HASH, '--chain', 'base-sepolia'], 'Usage:'],
    [['p.json', '--chain', 'base-sepolia'], 'Usage:'],
  ])('asks nothing for %j', async (args, reason) => {
    const rpc = mined();
    const { code, out } = await runGuard(['check', ...args], () => '', rpc.io, receivers);
    expect([code, rpc.urls]).toEqual([2, []]);
    expect(out).toContain(reason);
  });
});
