import { describe, expect, it, vi } from 'vitest';
import { depositAddress } from '../deposit/address.ts';
import { RECOVER_USAGE, runRecover } from './cli.ts';
import { account, alice, bob, deposit, evmSender, treasury } from './fixtures.ts';

const json = (value: unknown): string =>
  JSON.stringify(value, (_, v: unknown) => (typeof v === 'bigint' ? v.toString() : v));
const customersFile = json({ treasury, customers: [alice, bob] });

function recover(deposits: unknown[], extra: string[] = []): { out: string; files: Map<string, string>; code: number } {
  const files = new Map<string, string>();
  const input: Record<string, string> = { d: json(deposits), c: customersFile };
  const r = runRecover(
    ['d', 'c', ...extra],
    (path) => input[path] ?? '',
    (path, text) => {
      files.set(path, text);
    },
  );
  return { out: r.out, files, code: r.code };
}

describe('runRecover', () => {
  it('prints each stray as the demo does, with its hash, reason, owners and suggested decision', () => {
    const { out, code } = recover([deposit()]);
    expect(code).toBe(0);
    expect(out).toContain('UNMATCHED 0xCdCDCdCd...cDCDcD on Base Sepolia sent 100.0000000 USDC.');
    expect(out).toContain('Hand-written deposit, no chain record. Hash tx1');
    expect(out).toContain('Reason NO_MEMO: The deposit went to a shared account');
    expect(out).toContain('  No likely owner.');
    expect(out).toContain('Suggested decision: refund to 0xCdCDCdCd...cDCDcD on Base Sepolia.');
    expect(out).toContain('Not approved yet.');
    expect(out).not.toMatch(/Signature|Signed/i);
  });
  it('keeps the chain record a scan wrote, so the deposit shows its links and is never hand-written', () => {
    const chain = {
      network: 'testnet',
      ledger: 77,
      eventId: '0000077-0000000001',
      cctp: { sourceDomain: 6, nonce: 'abc123', sender: evmSender },
    };
    const { out } = recover([deposit({ txHash: 'tx5', chain } as never)]);
    expect(out).toContain('Receive on Stellar: tx5 https://stellar.expert/explorer/testnet/tx/tx5');
    for (const line of ['Ledger: 77', 'Event: 77-1', 'CCTP nonce: abc123']) expect(out).toContain(line);
    expect(out).not.toMatch(/hand-written/i);
  });
  it('does not suggest a refund for an unmatched deposit from a deposit address, and says why', () => {
    const factory = {
      address: `0x${'ab'.repeat(20)}`,
      initCodeHash: `0x${'cd'.repeat(32)}`,
      deployTx: `0x${'ef'.repeat(32)}`,
    } as const;
    const depositFactories = [factory];
    const stray = deposit({ sourceChain: 0, hookCustomerId: 999n, sender: depositAddress(factory, 999n) });
    const input: Record<string, string> = { d: json([stray]), c: customersFile };
    const out = runRecover(['d', 'c'], (path) => input[path] ?? '', vi.fn(), { depositFactories }).out;
    expect(out).toContain('needs review');
    expect(out).toContain('swept again to the same customer id');
    expect(out).not.toContain('Suggested decision: refund');
  });
  it('refuses a malformed chain record', () => {
    expect(recover([deposit({ chain: { network: 'mainnet' } } as never)]).code).toBe(2);
  });
  it('needs --approvals and --approvers together, and --csv needs them', () => {
    expect(recover([deposit()], ['--approvals', 'a.json']).code).toBe(2);
    expect(recover([deposit()], ['--csv', 'o.csv']).code).toBe(2);
  });
  it('prints the top three candidates', () => {
    const many = Array.from({ length: 4 }, (_, i) => ({ ...bob, id: BigInt(300 + i), knownSenders: [evmSender] }));
    const files: Record<string, string> = {
      d: json([deposit({ sender: evmSender })]),
      c: json({ treasury, customers: [alice, ...many] }),
    };
    const { out } = runRecover(['d', 'c'], (p) => files[p] ?? '', vi.fn());
    const owners = out.split('\n').filter((line) => /^ {2}\d\. /.test(line));
    expect(owners).toHaveLength(3);
    expect(owners[0]).toBe(
      '  1. Alice Ltd (id 258), score 50: The same sender address was seen before for 5 customers, so it does not say whose this is.',
    );
  });
  it('uses attributed deposits in the same file as history', () => {
    const paid = deposit({ txHash: 'tx0', sender: '0x' + '99'.repeat(20), memo: { type: 'id', value: '777' } });
    const stray = deposit({ txHash: 'tx2', sender: paid.sender });
    expect(recover([paid, stray]).out).toContain('Bob GmbH (id 777)');
  });
  it('reports a clean batch', () => {
    const paid = deposit({ memo: { type: 'id', value: '258' }, destination: account });
    expect(recover([paid]).out).toBe('No exceptions.\n');
  });
  it('exits 2 on missing arguments or an unreadable file', () => {
    expect(runRecover(['d'], () => '', vi.fn()).code).toBe(2);
    expect(runRecover(['d', 'c'], () => 'not json', vi.fn()).code).toBe(2);
  });
  it('lists --html and --decisions in its usage', () => {
    expect(RECOVER_USAGE).toContain('[--html <out.html>]');
    expect(RECOVER_USAGE).toContain('[--decisions <out.json>]');
    expect(RECOVER_USAGE).toContain('--approvals <file> --approvers <file>');
    expect(RECOVER_USAGE).toContain('[--csv <out.csv>]');
    expect(runRecover(['d'], () => '', vi.fn()).out).toContain('--decisions');
  });
  it('writes the page and says so, without losing the text', () => {
    const { out, files } = recover([deposit()], ['--html', 'out/desk.html']);
    expect(out).toContain('UNMATCHED');
    expect(out).toContain('Page written to out/desk.html');
    expect(files.get('out/desk.html')).toContain('Suggested decision');
  });
  it('writes the unsigned suggestions that approve reads', () => {
    const { out, files } = recover(
      [deposit({ sender: evmSender, amount: 250_0000000n }), deposit({ txHash: 'tx9' })],
      ['--decisions', 'decisions.json'],
    );
    expect(out).toContain('Suggestions written to decisions.json');
    const file = JSON.parse(files.get('decisions.json') ?? '') as {
      customerIds: string[];
      strays: { txHash: string; suggested: { kind: string; customerId?: string } }[];
    };
    expect(file.customerIds).toEqual(['258', '777']);
    expect(file.strays.map((s) => [s.txHash, s.suggested])).toEqual([
      ['tx1', { kind: 'credit', customerId: '258' }],
      ['tx9', { kind: 'refund' }],
    ]);
    expect(files.get('decisions.json')).not.toMatch(/signature|decidedBy/);
  });
});
