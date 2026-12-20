import { Account, Address, Keypair, Networks, Operation, Asset, TransactionBuilder, nativeToScVal } from '@stellar/stellar-sdk';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import type { RpcFetch } from '../scan/rpc.ts';
import { deskBody } from '../demo/page.ts';
import { decide } from '../recovery/decide.ts';
import { json, parseApprovals, parseApprovers } from '../recovery/approve.ts';
import { deposit } from '../recovery/fixtures.ts';
import { parseDeposits } from '../recovery/load.ts';
import type { Deposit } from '../recovery/types.ts';
import { recordedText } from './home.ts';
import { approvalsNote, arrange, failureLine, loadDesk, netStatus, relayerLine, recordedNotice, staleNotice, HOSTED_RELAYER, snapshotDesk, statusLine, viewOf, type DeskView } from './desk-model.ts';
import { config, stray } from './testing.ts';

const payer = Keypair.random().publicKey();
const asset = 'USDC:GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5';
const cursor = `${(1000n << 32n).toString().padStart(19, '0')}-0000000000`;
const event = {
  id: '0000000000000000001-0000000000',
  contractId: config.deployments.usdc,
  ledger: 900,
  ledgerClosedAt: '2026-12-15T12:00:00Z',
  txHash: 'ab'.repeat(32),
  topic: [nativeToScVal('transfer', { type: 'symbol' }), new Address(payer).toScVal(), new Address(config.deployments.treasury.id).toScVal(), nativeToScVal(asset, { type: 'string' })].map((t) => t.toXdr('base64')),
  value: nativeToScVal(250_0000000n, { type: 'i128' }).toXdr('base64'),
};
const envelopeXdr = new TransactionBuilder(new Account(payer, '1'), { fee: '100', networkPassphrase: Networks.TESTNET })
  .addOperation(Operation.payment({ destination: payer, asset: Asset.native(), amount: '1' }))
  .setTimeout(0)
  .build()
  .toEnvelope()
  .toXdr('base64');

function testnet(): { fetchFn: RpcFetch; urls: string[] } {
  const urls: string[] = [];
  let pages = 0;
  const fetchFn: RpcFetch = (url, init) => {
    urls.push(url);
    const { method } = JSON.parse(init.body) as { method: string };
    const results: Record<string, () => unknown> = {
      getHealth: () => ({ oldestLedger: 10, latestLedger: 1000 }),
      getEvents: () => ({ events: pages++ === 0 ? [event] : [], cursor, latestLedger: 1000 }),
      getTransaction: () => ({ envelopeXdr }),
    };
    return Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve({ result: results[method]?.() }) });
  };
  return { fetchFn, urls };
}

const empty: RpcFetch = (_url, init) => {
  const { method } = JSON.parse(init.body) as { method: string };
  const result = method === 'getHealth' ? { oldestLedger: 10, latestLedger: 1000 } : { events: [], cursor, latestLedger: 1000 };
  return Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve({ result }) });
};

const recorded = (eventId: string) => ({ ...deposit({ txHash: eventId.padEnd(64, '0') }), chain: { network: 'testnet' as const, ledger: 50, eventId } });

describe('the recorded snapshot', () => {
  it('holds the open strays of the recorded run, so the settle action outlives the RPC window', () => {
    const held = parseDeposits(readFileSync(new URL('../../docs/desk-snapshot.json', import.meta.url), 'utf8'));
    expect(held.filter((d) => d.chain?.settled === undefined).length).toBeGreaterThanOrEqual(2);
  });

  it('holds every open stray the README lists, and the credited one that keeps 888 from ranking a credit', () => {
    const readme = readFileSync(new URL('../../docs/deployment.md', import.meta.url), 'utf8');
    const open = (readme.split('left open')[1] ?? '').split('They stay open')[0] ?? '';
    const listed = [...open.matchAll(/stellar\.expert\/explorer\/testnet\/tx\/([0-9a-f]{64})/g)].map((m) => m[1]);
    expect(listed).toHaveLength(2);
    const held = parseDeposits(readFileSync(new URL('../../docs/desk-snapshot.json', import.meta.url), 'utf8')).map((d) => d.txHash);
    for (const hash of listed) expect(held).toContain(hash);
    expect(held.some((hash) => hash.startsWith('82b17a8b'))).toBe(true);
  });

  it('shows the open strays with their suggestions, then the done ones, when the RPC returns nothing', async () => {
    const snapshot = parseDeposits(readFileSync(new URL('../../docs/desk-snapshot.json', import.meta.url), 'utf8'));
    const { items } = await loadDesk(empty, config, undefined, undefined, snapshot);
    const strays = items.filter((i) => i.status === 'stray');
    const suggestion = (prefix: string): string | undefined => strays.find((i) => i.deposit.txHash.startsWith(prefix))?.choice.kind;
    expect(suggestion('7801c936')).toBe('review');
    const hook999 = strays.find((i) => i.deposit.txHash.startsWith('37de9c74'));
    expect(hook999?.candidates).toHaveLength(0);
    expect(hook999?.choice.kind).toBe('refund');
    expect(suggestion('346d1216')).toBe('refund');
    expect(strays.find((i) => i.deposit.txHash.startsWith('82b17a8b'))?.state).toBe('done');
    const page = deskBody(items, config.treasury, []);
    expect(page.indexOf('7801c936')).toBeLessThan(page.indexOf('82b17a8b'));
    expect(page.indexOf('346d1216')).toBeLessThan(page.indexOf('82b17a8b'));
  });

  it('labels the recorded run with the time of its last deposit, as a fallback', async () => {
    const view = await snapshotDesk([{ ...recorded('old'), ledgerTime: 1_797_333_998 }], config);
    expect(view.items).toHaveLength(1);
    expect(statusLine(view, 1_800_000_000)).toBe('');
    expect(recordedNotice(view)).toContain('Showing the recorded run from 15 Dec.');
    expect(recordedNotice(view)).toContain('data-retry');
  });

  it('never dates an empty recorded run to 1970', async () => {
    const view = await snapshotDesk([], config);
    expect(netStatus(view, 1_000_000_000_000, []).text).toBe('The live read failed. Showing the recorded run, no deposits.');
    expect(recordedText(0)).toBe('Recorded run, no deposits');
  });

  it('shows the snapshot beside an empty RPC answer', async () => {
    const view = await loadDesk(empty, config, undefined, undefined, [recorded('old')]);
    expect(view.items).toHaveLength(1);
  });
});

describe('loadDesk', () => {
  it('reads the testnet and sorts a deposit with no memo and no customer id into a stray with a reason', async () => {
    const { fetchFn, urls } = testnet();
    const view = await loadDesk(fetchFn, config, 'https://rpc.test');
    expect(new Set(urls)).toEqual(new Set(['https://rpc.test']));
    expect(view.items).toHaveLength(1);
    expect(view.items[0]).toMatchObject({ status: 'stray', deposit: { txHash: event.txHash, amount: 250_0000000n } });
    expect(view).toMatchObject({ fromLedger: 110, latestLedger: 1000 });
  });

  it('says when it was updated', async () => {
    expect(statusLine(await loadDesk(testnet().fetchFn, config), 1_800_000_000)).toMatch(/^<svg.*<\/svg>Updated /);
  });

  it('fails with the RPC error when the testnet cannot be read', async () => {
    const down: RpcFetch = () => Promise.resolve({ ok: false, status: 503, json: () => Promise.resolve({}) });
    await expect(loadDesk(down, config)).rejects.toThrow('The RPC answered 503');
  });

  it('shows the signed approval of a loaded file as valid, as the replay desk does', async () => {
    const view = await loadDesk(testnet().fetchFn, config);
    const stray = view.items[0];
    if (stray?.status !== 'stray') throw new Error('expected a stray');
    const signer = Keypair.random();
    const decision = decide(stray.exception, { kind: 'hold' }, { customers: config.customers, candidates: stray.candidates, decidedBy: signer.publicKey(), decidedAt: new Date('2026-12-16T09:00:00Z'), signer });
    const file = parseApprovals(json({ approvals: [decision] }));
    const approvers = parseApprovers(JSON.stringify({ approvers: [{ name: 'Tester', publicKey: signer.publicKey() }] }));
    const shown = async (list = approvers, approvals = file): Promise<string> => deskBody(await arrange(view.deposits, config, { approvals, approvers: list }), config.treasury, []);
    expect(await shown()).toMatch(/Approved by Tester \(.*\) at 2026-12-16T09:00:00.000Z. Signature valid./);
    expect(await shown([])).toContain('Signed by a key not on the approvers list.');
    const forged = file.map((d) => ({ ...d, signature: Buffer.alloc(64, 1).toString('base64') }));
    expect(await shown(approvers, forged)).toContain('Signature does not match.');
    expect(await shown(approvers, [])).toContain('Not approved yet.');
  });
});

describe('viewOf', () => {
  it('keeps a known view and falls back to home for any other fragment', () => {
    expect(viewOf('strays', ['home', 'strays'])).toBe('strays');
    expect(viewOf('main', ['home', 'strays'])).toBe('home');
    expect(viewOf('', ['home', 'strays'])).toBe('home');
  });
});

describe('relayerLine', () => {
  const RELAYER = 'GRELAYER';
  const at = (minutes: number, cctp = true, deliveredBy = RELAYER) => ({ ...deposit(), ledgerTime: 1_000_000 - minutes * 60, ...(cctp && { chain: { network: 'testnet' as const, ledger: 1, eventId: 'e', cctp: { sourceDomain: 6, nonce: 'n', sender: '0x1', deliveredBy } } }) });
  const now = 1_000_000_000;
  const line = (deposits: Deposit[]) => relayerLine(deposits, now, [RELAYER]);

  it('says how long ago the latest cross-chain delivery landed', () => {
    expect(line([at(4), at(90)])).toBe('Relayer: last delivery 4 min ago');
    expect(line([at(90)])).toBe('Relayer: last delivery 1 h ago');
    expect(line([at(60 * 24 * 3)])).toBe('Relayer: last delivery 3 days ago');
  });

  it('says so when no cross-chain delivery is recorded', () => {
    expect(line([at(5, false)])).toBe('Relayer: no delivery recorded yet');
    expect(line([])).toBe('Relayer: no delivery recorded yet');
  });

  it('counts the hosted relayer\'s recorded delivery and not a deployer hand delivery', () => {
    const snap = parseDeposits(readFileSync(new URL('../../docs/desk-snapshot.json', import.meta.url), 'utf8'));
    const hosted = snap.filter((d) => d.chain?.cctp?.deliveredBy === HOSTED_RELAYER);
    expect(hosted.length).toBeGreaterThan(0);
    const t = Math.max(...hosted.map((d) => d.ledgerTime));
    expect(relayerLine(snap, (t + 120) * 1000, [HOSTED_RELAYER])).toBe('Relayer: last delivery 2 min ago');
  });

  it('ignores a delivery made by an account other than the relayer', () => {
    expect(line([at(4, true, 'GSTRANGER'), at(90)])).toBe('Relayer: last delivery 1 h ago');
    expect(line([at(4, true, 'GSTRANGER')])).toBe('Relayer: no delivery recorded yet');
  });
});

describe('failureLine', () => {
  it('says in the desk\'s own words that the testnet could not be reached', () => {
    expect(failureLine({ recordedOnly: true })).toBe('The testnet could not be reached.');
    expect(staleNotice()).toMatch(/^<svg.*The live read failed\. Showing what the desk read last\..*data-retry/);
    expect(failureLine({})).toBe('The testnet could not be reached, so the desk keeps what it read last.');
    expect(failureLine(undefined)).toMatch(/^The testnet could not be reached and .*\.$/);
  });
});

describe('netStatus', () => {
  const RELAYER = 'GRELAYER';
  const now = 1_000_000_000;
  const delivered = (secondsAgo: number): Deposit => ({ ...deposit(), ledgerTime: now - secondsAgo, chain: { network: 'testnet' as const, ledger: 1, eventId: 'e', cctp: { sourceDomain: 6, nonce: 'n', sender: '0x1', deliveredBy: RELAYER } } });
  const viewOf_ = (deposits: Deposit[], recordedOnly?: true): DeskView => ({ items: [], treasury: config.treasury, deposits, fromLedger: 1, latestLedger: 2, intro: [], ...(recordedOnly && { recordedOnly }) });
  const status = (view: DeskView) => netStatus(view, now * 1000, [RELAYER]);

  it('is green only when a delivery landed within the last hour, and idle, not grey, after that', () => {
    expect(status(viewOf_([delivered(600)]))).toEqual({ state: 'ok', text: 'Relayer: last delivery 10 min ago' });
    expect(status(viewOf_([delivered(5 * 3600)]))).toEqual({ state: 'idle', text: 'Relayer: last delivery 5 h ago' });
  });

  it('claims nothing when no delivery is recorded', () => {
    expect(status(viewOf_([]))).toEqual({ state: 'none', text: 'Relayer: no delivery recorded yet' });
  });

  it('says the live read failed and gives the time of the recorded run', () => {
    const result = status(viewOf_([delivered(600)], true));
    expect(result.state).toBe('warn');
    expect(result.text).toMatch(/^The live read failed\. Showing the recorded run, last deposit .* UTC\.$/);
  });
});

describe('approvalsNote', () => {
  const open = stray();
  const records = [{ txHash: open.deposit.txHash }];

  it('says how many unmatched deposits now show an approval', () => {
    expect(approvalsNote('a.json', records, [open], [{ ...open, state: 'approved' }])).toBe('Read 1 approval records from a.json. Each signature is checked here against the approvers list. 1 unmatched deposit now shows an approval.');
  });

  it('says every record is for a deposit already resolved', () => {
    const done = { ...open, state: 'done' as const };
    expect(approvalsNote('a.json', records, [done], [done])).toContain('Every record is for a deposit already resolved, so nothing changed.');
  });

  it('does not count a settled stray that merely gained an approval card', () => {
    const done = { ...open, state: 'done' as const };
    const withCard = { ...done, approval: { signature: 'sig', verdict: 'valid' } } as unknown as typeof done;
    expect(approvalsNote('a.json', records, [done], [withCard])).toContain('Every record is for a deposit already resolved, so nothing changed.');
  });

  it('says plainly when no record touches a stray on the desk', () => {
    expect(approvalsNote('a.json', [{ txHash: 'unknown' }], [open], [open])).toContain('None of them changes an unmatched deposit on this desk.');
  });
});
