import { Keypair } from '@stellar/stellar-sdk';
import { describe, expect, it, vi } from 'vitest';
import { APPROVE_USAGE, runApprove } from './approve-cli.ts';
import { formatExact } from './format.ts';
import { runRecover } from './cli.ts';
import { verify, type Decision } from './decide.ts';
import { alice, bob, deposit, evmSender, treasury } from './fixtures.ts';

const json = (value: unknown): string =>
  JSON.stringify(value, (_, v: unknown) => (typeof v === 'bigint' ? v.toString() : v));
const approver = Keypair.fromRawEd25519Seed(Buffer.alloc(32, 5));
const approversFile = json({ approvers: [{ name: 'Test approver', publicKey: approver.publicKey() }] });
const NOW = new Date('2026-12-15T12:00:00Z');

function desk(deposits: unknown[]) {
  const files = new Map<string, string>([['approvers.json', approversFile]]);
  const input: Record<string, string> = { d: json(deposits), c: json({ treasury, customers: [alice, bob] }) };
  runRecover(
    ['d', 'c', '--decisions', 'decisions.json'],
    (p) => input[p] ?? '',
    (p, text) => {
      files.set(p, text);
    },
  );
  const approve = (
    args: string[],
    env: Record<string, string | undefined> = { STELLAR_APPROVER_SECRET: approver.secret() },
  ) =>
    runApprove(['decisions.json', '--approvers', 'approvers.json', ...args], {
      read: (p) => {
        const text = files.get(p);
        if (text === undefined) throw Object.assign(new Error('missing'), { code: 'ENOENT' });
        return text;
      },
      write: (p, text) => {
        files.set(p, text);
      },
      env,
      now: () => NOW,
    });
  const records = (): Decision[] =>
    (
      JSON.parse(files.get('approvals.json') ?? '{"approvals":[]}') as { approvals: Record<string, unknown>[] }
    ).approvals.map(
      (a) =>
        ({
          ...a,
          amount: BigInt(a['amount'] as string),
          customerId: a['customerId'] === null ? null : BigInt(a['customerId'] as string),
          candidates: (a['candidates'] as string[]).map(BigInt),
        }) as unknown as Decision,
    );
  const recover = (extra: string[]) =>
    runRecover(
      ['d', 'c', ...extra],
      (p) => files.get(p) ?? input[p] ?? '',
      (p, text) => {
        files.set(p, text);
      },
    );
  return { approve, records, files, recover };
}

const refundCase = [deposit({ txHash: 'tx1' })];
const settledOnChain = {
  network: 'testnet',
  ledger: 1,
  eventId: 'e',
  settled: { kind: 'refund', txHash: 'f'.repeat(64) },
};

const stateOf = (r: { out: string }): string =>
  r.out.includes('Not approved. The record') ? 'INVALID' : r.out.includes('Approved decision') ? 'approved' : 'none';

describe('approve', () => {
  it('leaves an unmatched deposit the treasury already settled out of the suggestions and refuses to sign it', () => {
    const { approve, files, records } = desk([
      deposit({ txHash: 'tx1' }),
      { ...deposit({ txHash: 'tx2' }), chain: settledOnChain },
    ]);
    const written = JSON.parse(files.get('decisions.json') ?? '{}') as {
      strays: { txHash: string }[];
      settled: { txHash: string; kind: string }[];
    };
    expect(written.strays.map((s) => s.txHash)).toEqual(['tx1']);
    expect(written.settled).toEqual([{ txHash: 'tx2', kind: 'refund' }]);
    const refused = approve(['--tx', 'tx2', '--decision', 'refund']);
    expect(refused.code).toBe(1);
    expect(refused.out).toBe('Deposit tx2 is already refunded on chain, so there is nothing to approve.');
    expect(records()).toHaveLength(0);
    expect(approve(['--tx', 'tx1']).code).toBe(0);
  });

  it('signs the suggested decision as the named approver and records who, when and the signature', () => {
    const { approve, records } = desk(refundCase);
    const r = approve(['--tx', 'tx1']);
    expect(r.code).toBe(0);
    const record = records().at(0);
    if (!record) throw new Error('no approval written');
    expect(record).toMatchObject({
      kind: 'refund',
      txHash: 'tx1',
      decidedBy: approver.publicKey(),
      decidedAt: '2026-12-15T12:00:00.000Z',
    });
    expect(verify(record, approver.publicKey())).toBe(true);
  });

  it('lets the approver choose another decision than the suggestion', () => {
    const { approve, records } = desk(refundCase);
    expect(approve(['--tx', 'tx1', '--decision', 'credit:258']).code).toBe(0);
    expect(records()[0]).toMatchObject({ kind: 'credit', customerId: 258n, refundTo: null });
    expect(approve(['--tx', 'tx1', '--decision', 'hold', '--replace']).code).toBe(0);
    expect(records().map((r) => r.kind)).toEqual(['credit', 'hold']);
  });

  it('refuses a second approval of the same stray unless --replace is given, and keeps the first', () => {
    const { approve, records } = desk(refundCase);
    approve(['--tx', 'tx1', '--decision', 'credit:258']);
    const refused = approve(['--tx', 'tx1', '--decision', 'refund']);
    expect(refused.code).toBe(1);
    expect(refused.out).toContain('already has an approval');
    expect(refused.out).toContain('credit by');
    expect(refused.out).toContain('--replace');
    expect(records().map((r) => r.kind)).toEqual(['credit']);
    const replaced = approve(['--tx', 'tx1', '--decision', 'refund', '--replace']);
    expect(replaced.code).toBe(0);
    expect(replaced.out).toContain('Replaced the approval of credit by');
    expect(records().map((r) => r.kind)).toEqual(['credit', 'refund']);
  });

  it('takes a second approver without --replace and keeps both approvals', () => {
    const { approve, records, files } = desk(refundCase);
    const second = Keypair.fromRawEd25519Seed(Buffer.alloc(32, 6));
    const both = [approver, second].map((key, i) => ({ name: `Approver ${String(i)}`, publicKey: key.publicKey() }));
    files.set('approvers.json', json({ approvers: both }));
    approve(['--tx', 'tx1', '--decision', 'refund']);
    const r = approve(['--tx', 'tx1', '--decision', 'refund'], { STELLAR_APPROVER_SECRET: second.secret() });
    expect(r.code).toBe(0);
    expect(r.out).not.toContain('Replaced');
    expect(r.out).toContain(`${approver.publicKey()} also has an approval for this deposit: a refund to`);
    expect(records().map((d) => d.decidedBy)).toEqual([approver.publicKey(), second.publicKey()]);
  });

  it('stops on an approvals file it cannot read instead of overwriting it', () => {
    const { approve, files } = desk(refundCase);
    files.set('approvals.json', 'not json');
    expect(approve(['--tx', 'tx1']).code).toBe(2);
    expect(files.get('approvals.json')).toBe('not json');
  });

  it('refuses to credit a customer that does not exist', () => {
    const { approve, files } = desk(refundCase);
    const r = approve(['--tx', 'tx1', '--decision', 'credit:5']);
    expect(r.code).toBe(1);
    expect(r.out).toContain('does not exist');
    expect(files.has('approvals.json')).toBe(false);
  });

  it('refuses to refund a sender that is not a valid address', () => {
    const { approve } = desk([deposit({ sender: '0x1234' })]);
    const r = approve(['--tx', 'tx1', '--decision', 'refund']);
    expect(r.code).toBe(1);
    expect(r.out).toContain('not a valid address');
  });

  it('needs an explicit decision when the desk suggested none', () => {
    const { approve, records } = desk([deposit({ sender: evmSender, memo: { type: 'text', value: 'zzz' } })]);
    const r = approve(['--tx', 'tx1']);
    expect(r.code).toBe(2);
    expect(r.out).toContain('--decision');
    expect(approve(['--tx', 'tx1', '--decision', 'hold']).code).toBe(0);
    expect(records()[0]?.kind).toBe('hold');
  });

  it('refuses a signer that is not on the approvers list and writes nothing', () => {
    const { approve, files } = desk(refundCase);
    const r = approve(['--tx', 'tx1'], { STELLAR_APPROVER_SECRET: Keypair.random().secret() });
    expect(r.code).toBe(1);
    expect(r.out).toContain('not on the approvers list');
    expect(files.has('approvals.json')).toBe(false);
  });

  it('reads the secret from the environment only, and never prints or writes it', () => {
    const { approve, files } = desk(refundCase);
    expect(approve(['--tx', 'tx1'], {}).code).toBe(2);
    const bad = approve(['--tx', 'tx1'], { STELLAR_APPROVER_SECRET: 'SNOTAKEY' });
    expect(bad.code).toBe(2);
    expect(bad.out).not.toContain('SNOTAKEY');
    const good = approve(['--tx', 'tx1']);
    expect(good.out).not.toContain(approver.secret());
    expect([...files.values()].join('\n')).not.toContain(approver.secret());
  });

  it('names an unmatched deposit that is not in the file, and a missing --tx', () => {
    const { approve } = desk(refundCase);
    expect(approve(['--tx', 'nope']).out).toContain('No unmatched deposit with hash nope');
    expect(approve([]).out).toBe(`Usage: ${APPROVE_USAGE}`);
  });

  it('needs --approvers, so no key is trusted by default', () => {
    const { approve } = desk(refundCase);
    const r = runApprove(['decisions.json', '--tx', 'tx1'], {
      read: () => '',
      write: () => undefined,
      env: { STELLAR_APPROVER_SECRET: approver.secret() },
      now: () => NOW,
    });
    expect(r.code).toBe(2);
    expect(r.out).toBe(`Usage: ${APPROVE_USAGE}`);
    expect(approve(['--tx', 'tx1']).code).toBe(0);
  });

  it('shows the amount, the asset and where the money goes in what it signed', () => {
    const { approve } = desk(refundCase);
    const out = approve(['--tx', 'tx1']).out;
    expect(out).toContain(`refund to ${deposit({}).sender}`);
    expect(out).toContain(formatExact(deposit({}).amount));
    expect(out).toContain(deposit({}).asset);
    expect(approve(['--tx', 'tx1', '--decision', 'credit:258', '--replace']).out).toContain('credit to customer 258');
  });

  it('writes nothing over an approvals file it cannot read', () => {
    const { files } = desk(refundCase);
    const write = vi.fn();
    const r = runApprove(['decisions.json', '--approvers', 'approvers.json', '--tx', 'tx1'], {
      read: (p) => {
        if (p === 'approvals.json') throw Object.assign(new Error('permission denied'), { code: 'EACCES' });
        return files.get(p) ?? '';
      },
      write,
      env: { STELLAR_APPROVER_SECRET: approver.secret() },
      now: () => NOW,
    });
    expect(r.code).not.toBe(0);
    expect(r.out).toContain('permission denied');
    expect(write).not.toHaveBeenCalled();
  });

  it('rejects an unknown --decision', () => {
    expect(desk(refundCase).approve(['--tx', 'tx1', '--decision', 'burn']).code).toBe(2);
  });
});

describe('recover with approvals', () => {
  const approvalArgs = ['--approvals', 'approvals.json', '--approvers', 'approvers.json'];

  it('shows an approved stray with who, when and a valid signature, and the newest record wins', () => {
    const { approve, recover } = desk(refundCase);
    approve(['--tx', 'tx1', '--decision', 'credit:258']);
    approve(['--tx', 'tx1', '--decision', 'hold', '--replace']);
    const out = recover(approvalArgs).out;
    expect(out).toContain('Approved by Test approver (');
    expect(out).toContain('at 2026-12-15T12:00:00.000Z. Signature valid.');
    expect(out).toContain('Approved decision: hold, not credited.');
    expect(out).not.toContain('Not approved yet.');
  });

  it('shows a record from a key that is not listed, or altered after signing, as invalid and not approved', () => {
    const { approve, files, recover } = desk(refundCase);
    approve(['--tx', 'tx1']);
    const stranger = JSON.stringify({ approvers: [{ name: 'Someone else', publicKey: Keypair.random().publicKey() }] });
    files.set('other.json', stranger);
    const unlisted = recover(['--approvals', 'approvals.json', '--approvers', 'other.json']).out;
    expect(unlisted).toContain('signed by a key not on the approvers list');
    expect(unlisted).not.toContain('signature does not match');
    files.set('approvals.json', (files.get('approvals.json') ?? '').replace('"refund"', '"hold"'));
    const out = recover(approvalArgs).out;
    expect(out).toContain('Not approved. The record signed by');
    expect(out).toContain('signature does not match');
    expect(out).not.toContain('not on the approvers list');
    expect(out).not.toContain('Signature valid');
  });

  it('shows an approval whose amount differs from the unmatched deposit as invalid', () => {
    const { approve, files } = desk(refundCase);
    approve(['--tx', 'tx1']);
    files.set('d2', json([deposit({ txHash: 'tx1', amount: 5_0000000n })]));
    const out = runRecover(
      ['d2', 'c', ...approvalArgs],
      (p) => files.get(p) ?? (p === 'c' ? json({ treasury, customers: [alice, bob] }) : ''),
      () => undefined,
    ).out;
    expect(out).toContain('signature does not match');
  });

  it('puts the approved strays on the page apart from the suggested ones, and writes valid approvals to CSV', () => {
    const { approve, files, recover } = desk([deposit({ txHash: 'tx1' }), deposit({ txHash: 'tx2' })]);
    approve(['--tx', 'tx1']);
    const out = recover([...approvalArgs, '--html', 'desk.html', '--csv', 'out.csv']).out;
    expect(out).toContain('1 valid approvals written to out.csv');
    const page = files.get('desk.html') ?? '';
    expect(page).toContain('<span>Approved</span><b>1</b>');
    expect(page).toContain('<span>To refund</span><b>1</b>');
    const rows = (files.get('out.csv') ?? '').trim().split('\n');
    expect(rows).toHaveLength(2);
    expect(rows[1]).toContain('tx1,refund');
  });

  it('marks an approval INVALID when the deposit sender no longer matches the signed refund address', () => {
    const { approve, files } = desk(refundCase);
    approve(['--tx', 'tx1']);
    const other = [deposit({ txHash: 'tx1', sender: evmSender })];
    const r = runRecover(
      ['d', 'c', '--approvals', 'approvals.json', '--approvers', 'approvers.json'],
      (p) => files.get(p) ?? { d: json(other), c: json({ treasury, customers: [alice, bob] }) }[p] ?? '',
      () => undefined,
    );
    expect(stateOf(r)).toBe('INVALID');
  });

  it('lets one signed record approve only one of several deposits in the same transaction', () => {
    const cctp = { sourceDomain: 0, nonce: '0x01', sender: evmSender };
    const twin = (id: string) =>
      deposit({ txHash: 'tx1', chain: { network: 'testnet', ledger: 1, eventId: id, cctp } });
    const { approve, files } = desk([twin('1')]);
    approve(['--tx', 'tx1']);
    const both = [twin('1'), twin('2')];
    const csv: string[] = [];
    const r = runRecover(
      ['d', 'c', '--approvals', 'approvals.json', '--approvers', 'approvers.json', '--csv', 'o.csv'],
      (p) => files.get(p) ?? { d: json(both), c: json({ treasury, customers: [alice, bob] }) }[p] ?? '',
      (_, text) => {
        csv.push(text);
      },
    );
    expect(r.out.match(/Approved decision/g)).toHaveLength(1);
    expect(r.out).toContain('1 valid approvals written');
  });
});

describe('approve beside a second approver and odd files', () => {
  const second = Keypair.fromRawEd25519Seed(Buffer.alloc(32, 6));
  const asSecond = { STELLAR_APPROVER_SECRET: second.secret() };
  const listed = [approver, second].map((key, i) => ({ name: `Approver ${String(i)}`, publicKey: key.publicKey() }));
  const split = () => {
    const all = desk(refundCase);
    all.files.set('approvers.json', json({ approvers: listed }));
    all.approve(['--tx', 'tx1', '--decision', 'refund']);
    const out = all.approve(['--tx', 'tx1', '--decision', 'credit:258'], asSecond).out;
    return { ...all, out };
  };
  const flags = ['--approvals', 'approvals.json', '--approvers', 'approvers.json'];

  it('says on the page, the text and the JSON that the approvers disagree, and counts neither choice', () => {
    const { recover, files, out } = split();
    const said = `The approvers disagree: ${second.publicKey()} chose credit to customer 258, ${approver.publicKey()} chose a refund to ${deposit({}).sender}. The refund and credit commands refuse until they agree.`;
    expect(out).toContain(said);
    const r = recover([...flags, '--html', 'p.html', '--decisions', 's.json', '--csv', 'v.csv']);
    for (const shown of [r.out, files.get('p.html'), files.get('s.json')]) expect(shown).toContain(said);
    expect(r.out).not.toContain('Approved decision');
    expect(r.out).not.toContain('Not approved yet');
    expect(r.out).toContain('0 valid approvals written');
  });

  it('keeps showing the listed approvers when a newer record is by an unlisted signer', () => {
    const { approve, recover, files } = desk(refundCase);
    files.set('approvers.json', json({ approvers: listed }));
    approve(['--tx', 'tx1'], asSecond);
    files.set('approvers.json', approversFile);
    approve(['--tx', 'tx1']);
    files.set('approvers.json', json({ approvers: [listed[1]] }));
    const r = recover([...flags, '--csv', 'v.csv']);
    expect(stateOf(r)).toBe('approved');
    expect(r.out).toContain('1 valid approvals written');
  });

  it('gives the next command, and names the approvers file as a placeholder', () => {
    const { approve, recover } = desk(refundCase);
    expect(approve(['--tx', 'tx1']).out).toContain(
      'Next: inflowtrace refund approvals.json --tx tx1 --approvers approvers.json --deposits <scan.json>',
    );
    expect(recover(['--decisions', 's.json']).out).toContain('--tx <hash> --approvers <file>');
  });

  it('reports an approver listed twice once', () => {
    const { approve, files } = desk(refundCase);
    files.set('approvers.json', json({ approvers: [...listed, listed[0]] }));
    approve(['--tx', 'tx1']);
    const r = approve(['--tx', 'tx1'], asSecond);
    expect(r.out.split('also has an approval')).toHaveLength(2);
  });

  it('refuses before it signs when the deposit carries no CCTP message, and names payout', () => {
    const chain = { network: 'testnet', ledger: 1, eventId: 'e' };
    const { approve, files } = desk([{ ...deposit({ txHash: 'tx1' }), chain }]);
    for (const choice of ['refund', 'credit:258']) {
      const r = approve(['--tx', 'tx1', '--decision', choice]);
      expect(r.code).toBe(1);
      expect(r.out).toContain('inflowtrace payout --deposit tx1');
    }
    expect(files.has('approvals.json')).toBe(false);
    expect(approve(['--tx', 'tx1', '--decision', 'hold']).code).toBe(0);
  });

  it.each([
    ['approvals.json', '', 'The file is empty.'],
    ['approvals.json', '{"approvals": [', 'not valid JSON'],
    ['approvals.json', '\u{FFFD}\u{FFFD}{\0', 'not UTF-8 text'],
    ['approvals.json', approversFile, 'it has no approvals list'],
    ['approvers.json', '{"approvals": []}', 'it has no approvers list'],
    ['decisions.json', '{"approvals": []}', 'it has no strays list'],
  ])('names %s and what is wrong with it', (name, content, wrong) => {
    const { approve, files } = desk(refundCase);
    files.set(name, content);
    const r = approve(['--tx', 'tx1']);
    expect(r.code).toBe(2);
    expect(r.out.split('\n')[0]).toContain(`${name}: `);
    expect(r.out.split('\n')[0]).toContain(wrong);
  });

  it('reads, checks and writes the approvals file inside the lock', () => {
    const { files } = desk(refundCase);
    const seen: string[] = [];
    const r = runApprove(['decisions.json', '--approvers', 'approvers.json', '--tx', 'tx1'], {
      read: (path) => {
        seen.push(path);
        return files.get(path) ?? '{"approvals": []}';
      },
      write: (path) => {
        seen.push(`write ${path}`);
      },
      lock: (path, run) => {
        seen.push(`lock ${path}`);
        const done = run();
        seen.push('unlock');
        return done;
      },
      env: { STELLAR_APPROVER_SECRET: approver.secret() },
      now: () => NOW,
    });
    expect(r.code).toBe(0);
    expect(seen.slice(2)).toEqual(['lock approvals.json', 'approvals.json', 'write approvals.json', 'unlock']);
  });
});
