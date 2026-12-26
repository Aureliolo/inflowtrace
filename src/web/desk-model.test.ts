import { Address, Keypair, nativeToScVal } from '@stellar/stellar-sdk';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import type { RpcFetch } from '../scan/rpc.ts';
import { deskBody } from '../desk/html.ts';
import { decide } from '../recovery/decide.ts';
import { json, parseApprovals, parseApprovers } from '../recovery/approve.ts';
import { deposit } from '../recovery/fixtures.ts';
import { parseDeposits } from '../recovery/load.ts';
import {
  approvalsNote,
  arrange,
  failureLine,
  loadDesk,
  noDataHtml,
  readNewer,
  recordedNotice,
  staleNotice,
  snapshotDesk,
  statusLine,
  viewOf,
  keepDesk,
  savedDesk,
  savedNote,
  isSaved,
  asSaved,
} from './desk-model.ts';
import { config, emptyRpc as empty, envelopeFrom, fakeStorage, stray } from './testing.ts';

const payer = Keypair.random().publicKey();
const asset = 'USDC:GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5';
const cursor = `${(1000n << 32n).toString().padStart(19, '0')}-0000000000`;
const event = {
  id: '0000000000000000001-0000000000',
  contractId: config.deployments.usdc,
  ledger: 900,
  ledgerClosedAt: '2026-12-15T12:00:00Z',
  txHash: 'ab'.repeat(32),
  topic: [
    nativeToScVal('transfer', { type: 'symbol' }),
    new Address(payer).toScVal(),
    new Address(config.deployments.treasury.id).toScVal(),
    nativeToScVal(asset, { type: 'string' }),
  ].map((t) => t.toXdr('base64')),
  value: nativeToScVal(250_0000000n, { type: 'i128' }).toXdr('base64'),
};
const envelopeXdr = envelopeFrom(payer);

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
      getLedgerEntries: () => ({ entries: [] }),
    };
    return Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve({ result: results[method]?.() }) });
  };
  return { fetchFn, urls };
}

const recorded = (eventId: string) => ({
  ...deposit({ txHash: eventId.padEnd(64, '0') }),
  chain: { network: 'testnet' as const, ledger: 50, eventId },
});

describe('the recorded snapshot', () => {
  it('holds the open strays of the recorded run, so the settle action outlives the RPC window', () => {
    const held = parseDeposits(readFileSync(new URL('../../data/desk-snapshot.json', import.meta.url), 'utf8'));
    expect(held.filter((d) => d.chain?.settled === undefined).length).toBeGreaterThanOrEqual(2);
  });

  it('holds every open stray the README lists, and the credited one that keeps 888 from ranking a credit', () => {
    const readme = readFileSync(new URL('../../docs/deployment.md', import.meta.url), 'utf8');
    const open = (readme.split('left open')[1] ?? '').split('They stay open')[0] ?? '';
    const listed = [...open.matchAll(/stellar\.expert\/explorer\/testnet\/tx\/([0-9a-f]{64})/g)].map((m) => m[1]);
    expect(listed).toHaveLength(2);
    const held = parseDeposits(readFileSync(new URL('../../data/desk-snapshot.json', import.meta.url), 'utf8')).map(
      (d) => d.txHash,
    );
    for (const hash of listed) expect(held).toContain(hash);
    expect(held.some((hash) => hash.startsWith('82b17a8b'))).toBe(true);
  });

  it('shows the open strays with their suggestions, then the done ones, when the RPC returns nothing', async () => {
    const snapshot = parseDeposits(readFileSync(new URL('../../data/desk-snapshot.json', import.meta.url), 'utf8'));
    const { items } = await loadDesk(empty, config, { snapshot });
    const strays = items.filter((i) => i.status === 'stray');
    const suggestion = (prefix: string): string | undefined =>
      strays.find((i) => i.deposit.txHash.startsWith(prefix))?.choice.kind;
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
    expect(recordedNotice(view)).toContain('The live read failed. Last saved data from 15 Dec.');
    expect(recordedNotice(view)).toContain('data-retry');
  });

  it('never dates an empty recorded run to 1970', async () => {
    const view = await snapshotDesk([], config);
    expect(recordedNotice(view)).toContain('The live read failed. Last saved data.');
  });

  it('reads the approvals of a snapshot deposit under the rule, and says when it cannot', async () => {
    const noEntries: RpcFetch = (url, init) =>
      JSON.stringify(init).includes('getLedgerEntries') ? Promise.reject(new Error('down')) : empty(url, init);
    const open = { ...recorded('old'), txHash: 'a'.repeat(64) };
    const limited = { ...config, deployments: { ...config.deployments, approverLimit: '15000000' } };
    const read = await loadDesk(noEntries, limited, { snapshot: [open] });
    expect(read.deposits[0]?.approvalsUnread).toBe(true);
    const old = await loadDesk(noEntries, config, { snapshot: [open] });
    expect(old.deposits[0]?.approvalsUnread).toBeUndefined();
  });

  it('shows the snapshot beside an empty RPC answer', async () => {
    const view = await loadDesk(empty, config, { snapshot: [recorded('old')] });
    expect(view.items).toHaveLength(1);
  });
});

describe('the stretch between the recorded run and the oldest ledger read', () => {
  const upTo = (ledger: number) => {
    const old = recorded('old');
    return { ...old, chain: { ...old.chain, ledger } };
  };
  const unread = async (ledger: number): Promise<boolean | undefined> =>
    (await loadDesk(empty, config, { snapshot: [upTo(ledger)] })).unread;

  it('is unread once the recorded run ends before it, and stays so on a later read', async () => {
    expect(await unread(50)).toBe(true);
    const view = await loadDesk(empty, config, { snapshot: [upTo(50)] });
    expect((await readNewer(empty, config, view)).view.unread).toBe(true);
  });

  it('does not exist while the recorded run still overlaps the read', async () => {
    expect(await unread(900)).toBe(false);
    expect(await unread(109)).toBe(false);
    const view = await loadDesk(empty, config, { snapshot: [upTo(900)] });
    expect((await readNewer(empty, config, view)).view.unread).toBe(false);
  });
});

describe('a settlement read live for a recorded deposit', () => {
  it('replaces the recorded credit with a later release', async () => {
    const nonce = '0x' + '07'.repeat(32);
    const released = {
      ...event,
      contractId: config.deployments.treasury.id,
      topic: [nativeToScVal('released', { type: 'symbol' }).toXdr('base64')],
      value: nativeToScVal({
        amount: 9n,
        customer_id: 43n,
        nonce: new Uint8Array(32).fill(7),
        source_domain: nativeToScVal(0, { type: 'u32' }),
      }).toXdr('base64'),
    };
    const fetchFn: RpcFetch = (url, init) => {
      const { method } = JSON.parse(init.body) as { method: string };
      return method === 'getEvents'
        ? Promise.resolve({
            ok: true,
            status: 200,
            json: () => Promise.resolve({ result: { events: [released], cursor, latestLedger: 1000 } }),
          })
        : empty(url, init);
    };
    const base = recorded('old');
    const credit = { kind: 'credit' as const, txHash: 'cd'.repeat(32), customerId: '43' };
    const held = {
      ...base,
      chain: { ...base.chain, cctp: { sourceDomain: 0, nonce, sender: base.sender }, settled: credit },
    };
    const { deposits } = await loadDesk(fetchFn, config, { snapshot: [held] });
    expect(deposits[0]?.chain?.settled).toMatchObject({ kind: 'release', creditTx: credit.txHash });
  });
});

describe('a live read that fails after a good one', () => {
  it('marks the view as saved, and keeps the older mark of one already saved', async () => {
    const live = await loadDesk(empty, config);
    expect(isSaved(live)).toBe(false);
    const saved = asSaved(live, 100);
    expect(isSaved(saved)).toBe(true);
    expect(asSaved(saved, 200).savedAt).toBe(100);
  });
});

describe('loadDesk', () => {
  it('reads the testnet and sorts a deposit with no memo and no customer id into a stray with a reason', async () => {
    const { fetchFn, urls } = testnet();
    const view = await loadDesk(fetchFn, config, { rpcUrl: 'https://rpc.test' });
    expect(new Set(urls)).toEqual(new Set(['https://rpc.test']));
    expect(view.items).toHaveLength(1);
    expect(view.items[0]).toMatchObject({ status: 'stray', deposit: { txHash: event.txHash, amount: 250_0000000n } });
    expect(view).toMatchObject({ fromLedger: 110, latestLedger: 1000 });
  });

  it('says the answers are kept in this browser', async () => {
    const { intro } = await loadDesk(testnet().fetchFn, config);
    expect(intro.join(' ')).toContain('keeps its answers in this browser. ');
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
    const decision = decide(
      stray.exception,
      { kind: 'hold' },
      {
        customers: config.customers,
        candidates: stray.candidates,
        decidedBy: signer.publicKey(),
        decidedAt: new Date('2026-12-16T09:00:00Z'),
        signer,
      },
    );
    const file = parseApprovals(json({ approvals: [decision] }));
    const approvers = parseApprovers(
      JSON.stringify({ approvers: [{ name: 'Tester', publicKey: signer.publicKey() }] }),
    );
    const shown = async (list = approvers, approvals = file): Promise<string> =>
      deskBody(await arrange(view.deposits, config, { approvals, approvers: list }), config.treasury, []);
    expect(await shown()).toMatch(/Approved by Tester \(.*\) at 2026-12-16T09:00:00.000Z. Signature valid./);
    expect(await shown([])).toContain('Signed by a key not on the approvers list.');
    const forged = file.map((d) => ({ ...d, signature: Buffer.alloc(64, 1).toString('base64') }));
    expect(await shown(approvers, forged)).toContain('Signature does not match.');
    expect(await shown(approvers, [])).toContain('Not approved yet.');
  });
});

describe('reading again', () => {
  it('asks only for the newest ledgers, and says whether anything changed', async () => {
    const view = await loadDesk(testnet().fetchFn, config);
    const same = await readNewer(testnet().fetchFn, config, view);
    expect(same.changed).toBe(false);
    expect(same.view.fromLedger).toBe(view.fromLedger);
    expect(same.view.movedFrom).toBeUndefined();
    const asleep = await readNewer(testnet().fetchFn, config, { ...view, latestLedger: 50 });
    expect(asleep.view.movedFrom).toBe(30);
    const quiet = testnet();
    expect((await readNewer(empty, config, view)).changed).toBe(false);
    const first = await loadDesk(empty, config);
    expect((await readNewer(quiet.fetchFn, config, first)).changed).toBe(true);
    expect(quiet.urls.length).toBeLessThanOrEqual(5);
  });
});

describe('viewOf', () => {
  it('keeps a known view and falls back to home for any other fragment', () => {
    expect(viewOf('strays', ['home', 'strays'])).toBe('strays');
    expect(viewOf('main', ['home', 'strays'])).toBe('home');
    expect(viewOf('', ['home', 'strays'])).toBe('home');
  });
});

describe('failureLine', () => {
  it('says the same plain words whether the desk shows saved data or what it read last', () => {
    expect(failureLine({ recordedOnly: true })).toBe('The live read failed.');
    expect(staleNotice(1_797_333_998)).toMatch(
      /^<svg.*The live read failed\. Last saved data from 15 Dec\..*data-retry/,
    );
    expect(failureLine({})).toBe('The live read failed, so the desk keeps what it read last.');
    expect(failureLine(undefined)).toMatch(/^The live read failed and .*\.$/);
  });
});

describe('approvalsNote', () => {
  const open = stray();
  const records = [{ txHash: open.deposit.txHash }];

  it('says how many unmatched deposits now show an approval', () => {
    expect(approvalsNote('a.json', records, [open], [{ ...open, state: 'approved' }])).toBe(
      'Read 1 approval records from a.json. Each signature is checked here against the approvers list. 1 unmatched deposit now shows an approval.',
    );
  });

  it('says on how many deposits the approvers disagree', () => {
    expect(approvalsNote('a.json', records, [open], [{ ...open, disagreement: 'x' } as typeof open])).toBe(
      'Read 1 approval records from a.json. Each signature is checked here against the approvers list. On 1 unmatched deposit the approvers disagree.',
    );
  });

  it('says every record is for a deposit already resolved', () => {
    const done = { ...open, state: 'done' as const };
    expect(approvalsNote('a.json', records, [done], [done])).toContain(
      'Every record is for a deposit already resolved, so nothing changed.',
    );
  });

  it('does not count a settled stray that merely gained an approval card', () => {
    const done = { ...open, state: 'done' as const };
    const withCard = { ...done, approval: { signature: 'sig', verdict: 'valid' } } as unknown as typeof done;
    expect(approvalsNote('a.json', records, [done], [withCard])).toContain(
      'Every record is for a deposit already resolved, so nothing changed.',
    );
  });

  it('says plainly when no record touches a stray on the desk', () => {
    expect(approvalsNote('a.json', [{ txHash: 'unknown' }], [open], [open])).toContain(
      'None of them changes an unmatched deposit on this desk.',
    );
  });
});

describe('saved reads', () => {
  const memory = () => fakeStorage();

  it('keeps the last good read and gives it back labelled as saved, with no live status line', async () => {
    const view = await loadDesk(testnet().fetchFn, config);
    const store = memory();
    expect(await savedDesk(store, config)).toBeUndefined();
    keepDesk(store, config, view, 1_797_336_000, 5n);
    const saved = await savedDesk(store, config);
    expect(saved?.held).toBe(5n);
    expect(saved?.view.deposits).toEqual(view.deposits);
    expect(saved?.view.items).toHaveLength(view.items.length);
    if (saved === undefined) throw new Error('expected a saved read');
    expect(isSaved(saved.view)).toBe(true);
    expect(isSaved(view)).toBe(false);
    expect(savedNote(saved.view)).toContain('Saved data from 15 Dec, 12:00 UTC. Updating.');
    expect(statusLine(saved.view, 1_797_336_000)).toBe('');
  });

  it('ignores a store that is full or holds something else', async () => {
    const view = await loadDesk(testnet().fetchFn, config);
    const full = {
      getItem: () => 'not json',
      setItem: () => {
        throw new Error('full');
      },
    };
    expect(() => {
      keepDesk(full, config, view, 1);
    }).not.toThrow();
    expect(await savedDesk(full, config)).toBeUndefined();
  });
});

describe('a page with nothing to show', () => {
  it('blames the connection only when the browser is offline', () => {
    expect(noDataHtml(true)).toContain('Test mode data did not load');
    expect(noDataHtml(false)).toContain('Test mode needs a connection');
  });
});
