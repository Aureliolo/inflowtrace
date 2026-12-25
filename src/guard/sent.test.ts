import { readFileSync } from 'node:fs';
import { StrKey } from '@stellar/stellar-sdk';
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

function chain(receipt: object | null, horizon = 200) {
  const urls: string[] = [];
  const fetch = (url: string, init: RequestInit) => {
    urls.push(url);
    const rpc = init.method === 'POST';
    const status = rpc ? 200 : horizon;
    const body = rpc ? { result: receipt } : {};
    return Promise.resolve({ ok: status === 200, status, json: () => Promise.resolve(body) });
  };
  return { io: { fetch, sleep: () => Promise.resolve() }, urls };
}

const mined = (sent: Sent = {}) => chain({ status: '0x1', logs: [log(sent)] });
const check = (io: ReturnType<typeof chain>['io'], ...more: string[]) =>
  runGuard(['check', '--tx', HASH, '--chain', 'ethereum-sepolia', ...more], () => '', io, receivers);

const NOTHING = 'Nothing in this burn stops the mint.';
const codes = (out: string): string[] => out.match(/(?<=^- (warning )?)[A-Z_]+/gm) ?? [];

describe('guard check --tx', () => {
  it('passes a real burn to our receiver, read from the source chain', async () => {
    const rpc = mined();
    expect(await check(rpc.io)).toEqual({ code: 0, out: NOTHING });
    expect(rpc.urls).toEqual(['https://ethereum-sepolia-rpc.publicnode.com']);
  });

  it('says a burn to an unknown contract would strand, with the refusal codes', async () => {
    const { code, out } = await check(mined({ recipient: OTHER }).io);
    expect(code).toBe(1);
    expect(out.split('\n')[0]).toBe('This burn would strand the USDC:');
    expect(codes(out)).toEqual(['MINT_RECIPIENT_NOT_FORWARDER', 'DESTINATION_CALLER_NOT_FORWARDER', 'HOOK_MALFORMED']);
  });

  it('refuses a caller that is not the receiver', async () => {
    const { code, out } = await check(mined({ caller: OTHER }).io);
    expect([code, codes(out)]).toEqual([1, ['DESTINATION_CALLER_NOT_RECEIVER']]);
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
    const account = StrKey.encodeEd25519PublicKey(Buffer.alloc(32, 1));
    const sent = { recipient: FORWARDER, caller: FORWARDER, hook: buildHookData({ recipient: account }) };
    const io = chain({ status: '0x1', logs: [log(sent)] }, 404);
    expect((await check(io.io)).code).toBe(0);
    const { code, out } = await check(io.io, '--live', '--json');
    const { refusals } = JSON.parse(out) as { refusals: { code: string }[] };
    expect([code, refusals.map((r) => r.code)]).toEqual([1, ['RECIPIENT_ACCOUNT_MISSING']]);
  });

  it.each([
    ['no such transaction', null, 'There is no transaction'],
    ['a reverted one', { status: '0x0', logs: [] }, 'reverted'],
    ['no burn', { status: '0x1', logs: [] }, 'holds no CCTP burn'],
    ['two burns', { status: '0x1', logs: [log({}), log({})] }, 'more than one burn'],
    ['a burn to another chain', { status: '0x1', logs: [log({ domain: 0 })] }, 'not sent to Stellar'],
  ])('cannot read %s', async (_name, receipt, reason) => {
    const { code, out } = await check(chain(receipt).io);
    expect(code).toBe(2);
    expect(out).toMatch(new RegExp(`^Cannot read the burn: .*${reason}`));
  });

  it.each([
    [['--tx', HASH, '--chain', 'ethereum'], 'The chain must be one of'],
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
