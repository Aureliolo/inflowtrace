import { Account, Address, Keypair, Networks, Operation, Asset, TransactionBuilder, nativeToScVal } from '@stellar/stellar-sdk';
import { describe, expect, it } from 'vitest';
import type { RpcFetch } from '../scan/rpc.ts';
import { deskBody } from '../demo/page.ts';
import { decide } from '../recovery/decide.ts';
import { json, parseApprovals, parseApprovers } from '../recovery/approve.ts';
import { arrange, loadDesk, statusLine } from './desk-model.ts';
import { config } from './testing.ts';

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

/** A testnet that holds one direct deposit into the treasury with no memo. */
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

describe('loadDesk', () => {
  it('reads the testnet and sorts a deposit with no memo and no customer id into a stray with a reason', async () => {
    const { fetchFn, urls } = testnet();
    const view = await loadDesk(fetchFn, config, 'https://rpc.test');
    expect(new Set(urls)).toEqual(new Set(['https://rpc.test']));
    expect(view.items).toHaveLength(1);
    expect(view.items[0]).toMatchObject({ status: 'stray', deposit: { txHash: event.txHash, amount: 250_0000000n } });
    expect(view).toMatchObject({ fromLedger: 110, latestLedger: 1000 });
  });

  it('says which ledgers it read', async () => {
    expect(statusLine(await loadDesk(testnet().fetchFn, config))).toBe('Read ledgers 110 to 1000 of the Stellar testnet.');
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
