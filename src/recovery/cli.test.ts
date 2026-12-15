import { describe, expect, it } from 'vitest';
import { recoverReport, runRecover } from './cli.ts';
import { account, alice, bob, deposit, evmSender, treasury } from './fixtures.ts';

const json = (value: unknown): string => JSON.stringify(value, (_, v: unknown) => (typeof v === 'bigint' ? v.toString() : v));
const customersFile = json({ treasury, customers: [alice, bob] });

describe('runRecover', () => {
  it('reads both files, exits 0 and prints the report', () => {
    const files: Record<string, string> = { d: json([deposit()]), c: customersFile };
    const r = runRecover(['d', 'c'], (path) => files[path] ?? '');
    expect(r.code).toBe(0);
    expect(r.out).toContain('NO_MEMO');
  });
  it('exits 2 on missing arguments or an unreadable file', () => {
    expect(runRecover(['d'], () => '').code).toBe(2);
    expect(runRecover(['d', 'c'], () => 'not json').code).toBe(2);
  });
});

describe('recoverReport', () => {
  it('prints each exception with its reason and the top three candidates', () => {
    const many = Array.from({ length: 4 }, (_, i) => ({ ...bob, id: BigInt(300 + i), knownSenders: [evmSender] }));
    const file = json({ treasury, customers: [alice, ...many] });
    const out = recoverReport(json([deposit({ sender: evmSender })]), file);
    const lines = out.trimEnd().split('\n');
    expect(lines[0]).toBe('tx1  100.0000000  NO_MEMO: The deposit went to a shared account and carried no memo, so nothing says whose it is.');
    expect(lines).toHaveLength(4);
    expect(lines[1]).toBe('  1. Alice Ltd (id 258), score 50: The same sender address was seen before for this customer.');
    expect(lines[2]).toContain('(id 300)');
  });
  it('says so when no candidate has evidence', () => {
    expect(recoverReport(json([deposit()]), customersFile)).toContain('  No likely owner.');
  });
  it('uses attributed deposits in the same file as history', () => {
    const paid = deposit({ txHash: 'tx0', sender: '0x' + '99'.repeat(20), memo: { type: 'id', value: '777' } });
    const stray = deposit({ txHash: 'tx2', sender: paid.sender });
    expect(recoverReport(json([paid, stray]), customersFile)).toContain('Bob GmbH (id 777)');
  });
  it('reports a clean batch', () => {
    const paid = deposit({ memo: { type: 'id', value: '258' }, destination: account });
    expect(recoverReport(json([paid]), customersFile)).toBe('No exceptions.\n');
  });
});
