import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ml_dsa44 } from '@noble/post-quantum/ml-dsa.js';
import { Keypair } from '@stellar/stellar-sdk';
import { describe, expect, it, vi } from 'vitest';
import { run, type Io } from './cli.ts';
import { TESTNET_MESSENGER } from './deploy/deploy.ts';
import { parseDeployments } from './deploy/record.ts';
import { DEPLOYMENTS, fakeLive } from './live/fake.ts';
import { verifiedSignatures } from './attack/signatures.ts';
import { pqKeyId } from './refund/pq.ts';

function io(overrides: Partial<Io> = {}): Io {
  return {
    read: () => '',
    write: vi.fn(),
    env: {},
    exec: () => ({ stdout: '', stderr: '' }),
    fetch: () => Promise.reject(new Error('no network in this test')),
    live: () => fakeLive(),
    now: () => new Date('2026-12-15T12:00:00Z'),
    say: vi.fn(),
    ...overrides,
  };
}

const BURN_TX = `0x${'ab'.repeat(32)}`;
const APPROVER = Keypair.fromRawEd25519Seed(Buffer.alloc(32, 9)).publicKey();
const missingError = (): Error => Object.assign(new Error('ENOENT'), { code: 'ENOENT' });
const missing = (): string => {
  throw missingError();
};
const deployExec = vi.fn((_: string, args: string[]) =>
  args[1] === 'upload'
    ? { stdout: 'aa\n', stderr: `/tx/${'a'.repeat(64)}` }
    : args[1] === 'deploy'
      ? { stdout: `${DEPLOYMENTS.receiver.id}\n`, stderr: `/tx/${'b'.repeat(64)}` }
      : { stdout: `${args[1] === 'address' ? DEPLOYMENTS.deployer : 'GX'}\n`, stderr: '' },
);

describe('inflowtrace CLI', () => {
  it.each([['--help'], ['-h'], ['help']])('prints one line per command for %s and exits 0', async (flag) => {
    const r = await run([flag], io());
    expect(r.code).toBe(0);
    const lines = r.out.split('\n').filter((line) => /^ {2}\w+ {2,}\S/.test(line));
    expect(lines.map((line) => line.trim().split(' ')[0])).toEqual([
      'guard',
      'recover',
      'approve',
      'w',
      'burn',
      'relay',
      'watch',
      'refund',
      'credit',
      'release',
      'payout',
      'pay',
      'scan',
      'attack',
      'memos',
      'demo',
      'deploy',
    ]);
    expect(lines.every((line) => line.endsWith('.'))).toBe(true);
  });

  it('starts under plain node, which strips the types itself', () => {
    const r = spawnSync(
      process.execPath,
      [fileURLToPath(new URL('../bin/inflowtrace.js', import.meta.url)), '--help'],
      { encoding: 'utf8' },
    );
    expect(r.status).toBe(0);
    expect(r.stdout).toContain('Commands:');
  }, 120_000);

  it('prints the help and exits 2 with no arguments', async () => {
    const r = await run([], io());
    expect(r.code).toBe(2);
    expect(r.out).toContain('Commands:');
  });

  it('names an unknown command first, then lists the commands', async () => {
    const r = await run(['frobnicate'], io());
    expect(r.code).toBe(2);
    expect(r.out.startsWith('Unknown command: frobnicate\n')).toBe(true);
    expect(r.out).toContain('Commands:');
    expect((await run(['toString'], io())).out).toContain('Unknown command: toString');
  });

  it.each([
    ['guard', 'inflowtrace guard check (<plan.json> | --tx <hash> --chain <name>) [--live] [--json]', '--json'],
    [
      'recover',
      'inflowtrace recover <deposits.json> <customers.json> [--html <out.html>] [--decisions <out.json>]',
      '--decisions <out.json>',
    ],
    ['approve', 'inflowtrace approve <decisions.json> --tx <hash>', '--approvers <file>'],
    ['w', 'inflowtrace w <customerId>', '<customerId>'],
    [
      'burn',
      'inflowtrace burn [--deployments <file>] --chain <ethereum-sepolia|base-sepolia|arbitrum-sepolia|op-sepolia|avalanche-fuji>',
      '--dry-run',
    ],
    [
      'relay',
      'inflowtrace relay [--deployments <file>] --chain <ethereum-sepolia|base-sepolia|arbitrum-sepolia|op-sepolia|avalanche-fuji> <burnTxHash>',
      '<burnTxHash>',
    ],
    [
      'scan',
      'inflowtrace scan [--deployments <file>] [--from-ledger <n>] [--merge] --out <deposits.json>',
      'seven days',
    ],
    ['attack', 'inflowtrace attack [--deployments <file>]', 'STELLAR_RPC_URL'],
    ['demo', 'inflowtrace demo [--live]', '--record <file>'],
    ['deploy', 'inflowtrace deploy', '--force'],
  ])(
    'prints the usage and options of %s for --help',
    async (command, usage, option) => {
      for (const flag of ['--help', '-h']) {
        const r = await run([command, flag], io());
        expect(r.code).toBe(0);
        expect(r.out).toContain(`Usage: ${usage}`);
        expect(r.out).toContain('Options:');
        expect(r.out).toContain(option);
      }
    },
    30_000,
  );

  it.each(['guard', 'recover', 'approve', 'w', 'burn', 'relay', 'scan', 'attack', 'demo', 'deploy'])(
    'lists every option of %s in its usage line',
    async (command) => {
      const { out } = await run([command, '--help'], io());
      const [usage = '', ...rest] = out.split('\n');
      const options = rest.flatMap((line) => /^ {2}(--[a-z-]+)/.exec(line)?.slice(1) ?? []);
      for (const option of options) expect(usage).toContain(option);
    },
    30_000,
  );

  it('lists the positionals of recover before its options', async () => {
    const { out } = await run(['recover', '--help'], io());
    expect(out.indexOf('<customers.json>')).toBeLessThan(out.indexOf('--deployments'));
  });

  it('prints the package version for --version', async () => {
    const { version } = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as {
      version: string;
    };
    expect(await run(['--version'], io())).toEqual({ code: 0, out: version });
  });

  it.each([
    [['guard', 'check', 'p.json', '--verbose'], 'inflowtrace guard check'],
    [['recover', 'a.json', 'b.json', '--verbose'], 'inflowtrace recover'],
    [['approve', 'd.json', '--verbose'], 'inflowtrace approve'],
    [['w', '1', '--verbose'], 'inflowtrace w'],
    [['burn', '--verbose'], 'inflowtrace burn'],
    [['relay', '--verbose', BURN_TX], 'inflowtrace relay'],
    [['scan', '--verbose'], 'inflowtrace scan'],
    [['attack', '--verbose'], 'inflowtrace attack'],
    [['demo', '--verbose'], 'inflowtrace demo'],
    [['deploy', '--verbose'], 'inflowtrace deploy'],
  ])('rejects an unknown flag for %j with the usage line', async (args, usage) => {
    const r = await run(args, io());
    expect(r.code).toBe(2);
    expect(r.out).toContain('--verbose is not an option of this command.');
    expect(r.out).toContain(`Usage: ${usage}`);
  });

  it.each([
    ['recover', '--html'],
    ['demo', '--html'],
    ['scan', '--out'],
    ['deploy', '--out'],
    ['approve', '--tx'],
  ])('words a missing value for %s %s itself', async (command, option) => {
    const r = await run([command, option], io());
    expect(r.code).toBe(2);
    expect(r.out).toContain(`${option} needs a value.`);
    expect(r.out).toContain(`Usage: inflowtrace ${command}`);
    expect(r.out).not.toMatch(/Option '|argument missing|usage:/);
  });

  it('still exits 2 when a command lacks its arguments', async () => {
    expect((await run(['guard'], io())).code).toBe(2);
    expect((await run(['recover'], io())).code).toBe(2);
  });

  it('says the customer id is missing when w gets none', async () => {
    const r = await run(['w'], io({ read: () => JSON.stringify(DEPLOYMENTS) }));
    expect(r.code).toBe(2);
    expect(r.out).toContain('The customer id is missing.');
  });

  it.each([
    [['w', '43'], 0],
    [['deposit-address', '43'], 1],
    [['deploy-factory'], 1],
  ])('reads the contract record that --deployments names for %j', async (args, code) => {
    const read = vi.fn((path: string) => (path === 'own.json' ? JSON.stringify(DEPLOYMENTS) : missing()));
    const r = await run([...args, '--deployments', 'own.json'], io({ read }));
    expect(r.code).toBe(code);
    expect(read).toHaveBeenCalledWith('own.json');
    expect(read.mock.calls.some(([path]) => path.endsWith('deployments.json'))).toBe(false);
  });

  it('says in the help of deploy what --customers does and which key is used', async () => {
    const { out } = await run(['deploy', '--help'], io());
    expect(out).toContain('--customers <ids>  Issues these customer IDs');
    expect(out).toContain('STELLAR_SECRET_KEY is not used.');
  });

  it('routes w, burn and relay to the live commands', async () => {
    const noLive = io({
      read: () => JSON.stringify(DEPLOYMENTS),
      live: () => {
        throw new Error('w needs no live access');
      },
    });
    expect((await run(['w', '43'], noLive)).out).toMatch(/^W/);
    expect(
      (
        await run(
          ['burn', '--chain', 'base-sepolia', '--amount', '1', '--customer', '43', '--any-customer', '--dry-run'],
          io(),
        )
      ).out,
    ).toContain('Dry run');
    expect((await run(['relay', '--chain', 'base-sepolia', BURN_TX], io())).out).toContain('Arrived');
  });

  it('runs the replay demo from the recorded fixtures', async () => {
    const r = await run(['demo'], io({ read: (path) => readFileSync(path, 'utf8') }));
    expect(r.code).toBe(0);
    expect(r.out).toContain('UNMATCHED');
  });

  it('says a missing input file in a plain sentence, with no raw Node error', async () => {
    for (const args of [
      ['guard', 'check', 'nope.json'],
      ['recover', 'nope.json', 'nope2.json'],
    ]) {
      const r = await run(args);
      expect(r.code).toBeGreaterThan(0);
      expect(r.out).toContain('There is no file named nope');
      expect(r.out).not.toMatch(/ENOENT|no such file/);
    }
  });

  it('says a bad --deployments in a plain sentence for recover too', async () => {
    const read = (path: string): string => {
      if (path === 'nope.json') throw new Error('There is no file named nope.json.', { cause: missingError() });
      return '';
    };
    for (const args of [
      ['recover', 'd.json', 'c.json', '--deployments', 'nope.json'],
      ['recover', 'd.json', 'c.json', '--deployments'],
    ]) {
      const r = await run(args, io({ read }));
      expect(r.code).toBeGreaterThan(0);
      expect(r.out).toMatch(/There is no file named nope.json|--deployments needs a file name/);
      expect(r.out).not.toMatch(/ENOENT|no such file|\n\s+at /);
    }
  });

  it('counts a transfer from a treasury contract as its own, but never one from the deployer', async () => {
    const sent = (sender: string, extra: object = {}) =>
      JSON.stringify([
        {
          txHash: 'tx1',
          ledgerTime: 1,
          sourceChain: 'stellar',
          sender,
          amount: '10000000',
          asset: 'USDC:X',
          destination: DEPLOYMENTS.treasury.id,
          memo: null,
          hookCustomerId: null,
          ...extra,
        },
      ]);
    const customers = JSON.stringify({ treasury: { assets: ['USDC:X'] }, customers: [] });
    const desk = (sender: string, extra?: object) =>
      run(
        ['recover', 'd.json', 'c.json'],
        io({ read: (p) => ({ 'd.json': sent(sender, extra), 'c.json': customers })[p] ?? JSON.stringify(DEPLOYMENTS) }),
      );
    const own = await desk(DEPLOYMENTS.treasury.id);
    expect(own.out).toContain('OWN');
    expect(own.out).not.toContain('UNMATCHED');
    expect((await desk(DEPLOYMENTS.deployer)).out).toContain('UNMATCHED');
    expect((await desk('GSTRANGER')).out).toContain('UNMATCHED');
  });

  it('shows a deposit an approver paid out as done in recover, not as an own transfer', async () => {
    const chain = { network: 'testnet', ledger: 1, eventId: 'e', settled: { kind: 'payout', txHash: 'f'.repeat(64) } };
    const deposit = {
      txHash: 'tx1',
      ledgerTime: 1,
      sourceChain: 'stellar',
      sender: DEPLOYMENTS.deployer,
      amount: '5000000',
      asset: 'USDC:X',
      destination: DEPLOYMENTS.treasury.id,
      memo: null,
      hookCustomerId: null,
      chain,
    };
    const customers = JSON.stringify({ treasury: { assets: ['USDC:X'] }, customers: [] });
    const r = await run(
      ['recover', 'd.json', 'c.json'],
      io({
        read: (p) => ({ 'd.json': JSON.stringify([deposit]), 'c.json': customers })[p] ?? JSON.stringify(DEPLOYMENTS),
      }),
    );
    expect(r.out).toContain('UNMATCHED');
    expect(r.out).toContain('Done: paid out.');
    expect(r.out).not.toContain('OWN');
  });

  it('creates the folder for demo --html when it does not exist', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'inflowtrace-'));
    try {
      const page = join(dir, 'new', 'folder', 'desk.html');
      const r = await run(['demo', '--html', page]);
      expect(r.code).toBe(0);
      expect(r.out).toContain('UNMATCHED');
      expect(readFileSync(page, 'utf8')).toContain('Inflowtrace desk');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 60_000);

  it('names the approver a forced deploy keeps before anything is sent', async () => {
    const order: string[] = [];
    const say = vi.fn((line: string) => order.push(line));
    const exec = vi.fn((command: string, args: string[]) => {
      order.push('sent');
      return deployExec(command, args);
    });
    const read = () => JSON.stringify({ ...DEPLOYMENTS, approver: 'GKEPT' });
    await run(['deploy', '--force', '--limit', '1.5'], io({ say, exec, read }));
    expect(order[0]).toBe(
      "The new treasury's approver will be GKEPT, kept from the current record. Pass --approver <address> to name another.",
    );
    expect(order).toContain('sent');
  });

  it('deploys and writes the record to data/deployments.json', async () => {
    const write = vi.fn();
    const r = await run(['deploy', ...MAIN], io({ write, exec: deployExec, read: missing }));
    expect(r.code).toBe(0);
    expect(write.mock.calls[0]?.[0]).toMatch(/data[\\/]deployments\.json$/);
    expect(r.out).toContain(DEPLOYMENTS.receiver.id);
  });

  it('refuses to overwrite an existing deployment record', async () => {
    const write = vi.fn();
    const exec = vi.fn();
    const r = await run(['deploy', ...MAIN], io({ write, exec }));
    expect(r.code).toBe(1);
    expect(r.out).toContain('--force');
    expect(exec).not.toHaveBeenCalled();
    expect(write).not.toHaveBeenCalled();
  });

  it('never overwrites a damaged record, even with --force', async () => {
    const write = vi.fn();
    const exec = vi.fn();
    const r = await run(['deploy', ...MAIN, '--force'], io({ write, exec, read: () => '{"network":' }));
    expect(r.code).toBe(1);
    expect(r.out).toContain('is damaged, so it is left as it is');
    expect(exec).not.toHaveBeenCalled();
    expect(write).not.toHaveBeenCalled();
  });

  it('overwrites the record with --force', async () => {
    const write = vi.fn();
    const r = await run(['deploy', ...MAIN, '--force'], io({ write, exec: deployExec, read: missing }));
    expect(r.code).toBe(0);
    expect(write).toHaveBeenCalledOnce();
  });

  it('keeps the record it overwrites as history', async () => {
    const write = vi.fn();
    const r = await run(
      ['deploy', ...MAIN, '--force'],
      io({ write, exec: deployExec, read: () => JSON.stringify(DEPLOYMENTS) }),
    );
    expect(r.code).toBe(0);
    const written = JSON.parse(write.mock.calls[0]?.[1] as string) as { history: { treasury: { id: string } }[] };
    expect(written.history).toMatchObject([{ treasury: { id: DEPLOYMENTS.treasury.id } }]);
    expect(r.out).toContain('data/attack-deposits.json');
    expect(r.out).toContain('inflowtrace deploy --sandbox --rotate-pq-approver');
  });

  it('keeps a separate approver on the new treasury and in its record', async () => {
    const write = vi.fn();
    const exec = vi.fn((command: string, args: string[]) => deployExec(command, args));
    const approver = Keypair.random().publicKey();
    const r = await run(
      ['deploy', '--force', '--limit', '1.5'],
      io({ write, exec, read: () => JSON.stringify({ ...DEPLOYMENTS, approver }) }),
    );
    expect(r.code).toBe(0);
    expect((JSON.parse(write.mock.calls[0]?.[1] as string) as { approver?: string }).approver).toBe(approver);
    expect(exec.mock.calls.filter(([, args]) => args.includes('add_approver')).map(([, args]) => args.at(-3))).toEqual([
      approver,
    ]);
  });

  it('records a named approver over the one in the record it replaces', async () => {
    const write = vi.fn();
    const read = () => JSON.stringify({ ...DEPLOYMENTS, approver: Keypair.random().publicKey() });
    const r = await run(['deploy', ...MAIN, '--force'], io({ write, exec: deployExec, read }));
    expect(r.code).toBe(0);
    expect((JSON.parse(write.mock.calls[0]?.[1] as string) as { approver?: string }).approver).toBe(APPROVER);
  });

  it('says a live refund also writes refunds.json in the working folder', async () => {
    const r = await run(['refund', '--help'], io());
    expect(r.out).toContain('A live run also writes refunds.json in the working folder.');
  });

  it('carries the sandbox pair over to the new record and keeps it out of the history', async () => {
    const write = vi.fn();
    const r = await run(
      ['deploy', ...MAIN, '--force'],
      io({ write, exec: deployExec, read: () => JSON.stringify({ ...DEPLOYMENTS, sandbox: DEPLOYMENTS }) }),
    );
    expect(r.code).toBe(0);
    const written = JSON.parse(write.mock.calls[0]?.[1] as string) as {
      sandbox: { treasury: { id: string } };
      history: { sandbox?: unknown }[];
    };
    expect(written.sandbox.treasury.id).toBe(DEPLOYMENTS.treasury.id);
    expect(written.history[0]?.sandbox).toBeUndefined();
  });

  const OUT = { approver: join(tmpdir(), 'inflowtrace-approver.txt'), pq: join(tmpdir(), 'inflowtrace-pq.txt') };
  const MAIN = ['--approver', APPROVER, '--limit', '1.5'];
  const LIMITS = ['--limit', '1.5', '--pq-limit', '1.5'];
  const mainRecord = (path: string): string =>
    path.endsWith('deployments.json') ? JSON.stringify(DEPLOYMENTS) : readFileSync(path, 'utf8');
  const OUT_ARGS = ['--approver-secret-out', OUT.approver, '--pq-secret-out', OUT.pq];
  const ok = () => vi.fn(() => Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve({}) }));
  const written = (write: ReturnType<typeof vi.fn>, path: string): string =>
    String(write.mock.calls.find(([p]) => String(p).endsWith(path))?.[1]);

  it('adds a sandbox pair approved only by fresh keys, funds it, keeps the secrets outside the repo and only the public keys in it', async () => {
    const write = vi.fn();
    const exec = vi.fn((command: string, args: string[]) => deployExec(command, args));
    const main = JSON.stringify(DEPLOYMENTS);
    const fetch = ok();
    const r = await run(
      ['deploy', '--sandbox', ...LIMITS, ...OUT_ARGS],
      io({
        write,
        exec,
        fetch,
        read: (path) => (path.endsWith('deployments.json') ? main : readFileSync(path, 'utf8')),
      }),
    );
    expect(r.code).toBe(0);
    const secret = written(write, 'inflowtrace-approver.txt').trim();
    const pair = Keypair.fromSecret(secret);
    const key = JSON.parse(written(write, 'sandbox-approver.json')) as Record<string, string>;
    expect(key['publicKey']).toBe(pair.publicKey());
    const pqSecret = written(write, 'inflowtrace-pq.txt').trim();
    expect(pqSecret).toMatch(/^[0-9a-f]{64}$/);
    const pq = JSON.parse(written(write, 'sandbox-pq-approver.json')) as Record<string, string>;
    expect(Buffer.from(ml_dsa44.keygen(Buffer.from(pqSecret, 'hex')).publicKey).toString('hex')).toBe(pq['publicKey']);
    for (const file of [key, pq]) expect(Object.keys(file).sort()).toEqual(['note', 'publicKey']);
    expect(write.mock.calls.filter(([path]) => !String(path).startsWith(tmpdir())).join('\n')).not.toContain(secret);
    expect(write.mock.calls.filter(([path]) => !String(path).startsWith(tmpdir())).join('\n')).not.toContain(pqSecret);
    const deploys = exec.mock.calls.filter(([, args]) => args[0] === 'contract' && args[1] === 'deploy');
    expect(deploys).toHaveLength(2);
    expect(fetch).toHaveBeenCalledWith(
      `https://friendbot.stellar.org/?addr=${pair.publicKey()}`,
      expect.objectContaining({ method: 'POST' }),
    );
    const record = JSON.parse(written(write, 'deployments.json')) as {
      treasury: unknown;
      history?: unknown;
      sandbox: { customerIds: string[]; pqApprover: string };
    };
    expect(record.treasury).toEqual(DEPLOYMENTS.treasury);
    expect(record.history).toBeUndefined();
    expect(record.sandbox.customerIds).toEqual(['7', '43']);
    expect(exec.mock.calls.filter(([, args]) => args.includes('add_approver')).map(([, args]) => args.at(-3))).toEqual([
      pair.publicKey(),
    ]);
    expect(
      exec.mock.calls.filter(([, args]) => args.includes('add_pq_approver')).map(([, args]) => args.at(-3)),
    ).toEqual([pq['publicKey']]);
    expect(record.sandbox.pqApprover).toMatch(/^[0-9a-f]{64}$/);
    expect(record.sandbox).toMatchObject({
      approver: pair.publicKey(),
      approverLimit: '15000000',
      pqApproverLimit: '15000000',
    });
    const added = exec.mock.calls.map(([, args]) => args.slice(-5).join(' ')).filter((a) => a.startsWith('add_'));
    expect(added).toHaveLength(2);
    for (const call of added) expect(call).toMatch(/--limit 15000000$/);
  });

  it('rotates the sandbox approver: funds a new key, keeps its secret outside the repo, adds it, removes the old one, rewrites the public file', async () => {
    const write = vi.fn();
    const exec = vi.fn((command: string, args: string[]) => deployExec(command, args));
    const fetch = ok();
    const record = JSON.stringify({ ...DEPLOYMENTS, sandbox: DEPLOYMENTS });
    const r = await run(
      ['deploy', '--sandbox', '--rotate-approver', '--approver-secret-out', OUT.approver],
      io({
        write,
        exec,
        fetch,
        read: (path) => (path.endsWith('deployments.json') ? record : JSON.stringify({ publicKey: 'GOLD' })),
      }),
    );
    expect(r.code).toBe(0);
    const key = JSON.parse(written(write, 'sandbox-approver.json')) as { publicKey: string };
    expect(Keypair.fromSecret(written(write, 'inflowtrace-approver.txt').trim()).publicKey()).toBe(key.publicKey);
    expect(write).toHaveBeenCalledTimes(2);
    expect(fetch).toHaveBeenCalledWith(
      `https://friendbot.stellar.org/?addr=${key.publicKey}`,
      expect.objectContaining({ method: 'POST' }),
    );
    const calls = exec.mock.calls.map(([, args]) => args.slice(-3).join(' '));
    expect(calls).toEqual([`add_approver --approver ${key.publicKey}`, 'remove_approver --approver GOLD']);
    expect(exec.mock.calls[0]?.[1]).toContain(DEPLOYMENTS.treasury.id);
  });

  it('records the first rotation even when the second one fails', async () => {
    const write = vi.fn();
    const exec = vi.fn((command: string, args: string[]) => {
      if (args.includes('add_pq_approver')) throw new Error('no network');
      return deployExec(command, args);
    });
    const record = JSON.stringify({ ...DEPLOYMENTS, sandbox: { ...DEPLOYMENTS, approver: 'GOLD' } });
    const r = await run(
      ['deploy', '--sandbox', '--rotate-approver', '--rotate-pq-approver', ...OUT_ARGS],
      io({
        write,
        exec,
        fetch: ok(),
        read: (path) => (path.endsWith('deployments.json') ? record : JSON.stringify({ publicKey: 'GOLD' })),
      }),
    );
    const key = JSON.parse(written(write, 'sandbox-approver.json')) as { publicKey: string };
    expect(r).toEqual({ code: 1, out: `Test mode approver is now ${key.publicKey}\nRotation failed: no network` });
    expect(JSON.parse(written(write, 'deployments.json'))).toMatchObject({ sandbox: { approver: key.publicKey } });
  });

  it.each([
    [['--sandbox', '--approver', APPROVER], '--approver is not used with --sandbox.'],
    [['--sandbox', '--customers', '7'], '--customers is not used with --sandbox.'],
    [['--rotate-approver'], '--rotate-approver is only used with --sandbox.'],
    [['--pq-limit', '1.5'], '--pq-limit is only used with --sandbox.'],
  ])('refuses deploy %j and sends nothing', async (flags, message) => {
    const exec = vi.fn(deployExec);
    const r = await run(['deploy', ...flags], io({ exec }));
    expect(r.code).toBe(2);
    expect(r.out.startsWith(message)).toBe(true);
    expect(exec).not.toHaveBeenCalled();
  });

  it.each([
    ['--limit', ['--rotate-approver', '--limit', '1.5']],
    ['--pq-limit', ['--rotate-pq-approver', '--pq-limit', '1.5']],
    ['--force', ['--rotate-approver', '--force']],
  ])('refuses %s with a rotation and sends nothing', async (flag, flags) => {
    const exec = vi.fn();
    const r = await run(['deploy', '--sandbox', ...flags], io({ exec }));
    expect(r.code).toBe(2);
    expect(r.out.startsWith(`${flag} is not used with a rotation.`)).toBe(true);
    expect(exec).not.toHaveBeenCalled();
  });

  it.each([
    ['--approver-secret-file', '--rotate-approver', '--rotate-pq-approver'],
    ['--approver-secret-out', '--rotate-approver', '--rotate-pq-approver'],
    ['--pq-secret-out', '--rotate-pq-approver', '--rotate-approver'],
  ])('refuses %s without %s and sends nothing', async (flag, needed, rotation) => {
    const exec = vi.fn();
    const r = await run(['deploy', '--sandbox', rotation, flag, 'k.txt'], io({ exec }));
    expect(r.code).toBe(2);
    expect(r.out.startsWith(`${flag} is only used with ${needed} here.`)).toBe(true);
    expect(exec).not.toHaveBeenCalled();
  });

  it('refuses a mistyped --approver before anything is built', async () => {
    const exec = vi.fn(deployExec);
    const r = await run(['deploy', '--approver', 'GTYPO', '--limit', '1.5'], io({ exec, read: missing }));
    expect(r.code).toBe(1);
    expect(r.out).toContain('--approver must be a Stellar account address');
    expect(exec).not.toHaveBeenCalled();
  });

  it('rotates the sandbox post-quantum approver: adds the new key, removes the old one, records the new key id', async () => {
    const write = vi.fn();
    const exec = vi.fn((command: string, args: string[]) => deployExec(command, args));
    const record = JSON.stringify({ ...DEPLOYMENTS, sandbox: { ...DEPLOYMENTS, pqApprover: '0'.repeat(64) } });
    const r = await run(
      ['deploy', '--sandbox', '--rotate-pq-approver', '--pq-secret-out', OUT.pq],
      io({
        write,
        exec,
        fetch: ok(),
        read: (path) => (path.endsWith('deployments.json') ? record : JSON.stringify({ publicKey: 'OLDKEY' })),
      }),
    );
    expect(r.code).toBe(0);
    const pq = JSON.parse(written(write, 'sandbox-pq-approver.json')) as { publicKey: string };
    const secret = written(write, 'inflowtrace-pq.txt').trim();
    expect(Buffer.from(ml_dsa44.keygen(Buffer.from(secret, 'hex')).publicKey).toString('hex')).toBe(pq.publicKey);
    expect(exec.mock.calls.map(([, args]) => args.slice(-3).join(' '))).toEqual([
      `add_pq_approver --key ${pq.publicKey}`,
      'remove_pq_approver --key OLDKEY',
    ]);
    const after = JSON.parse(written(write, 'deployments.json')) as {
      sandbox: { pqApprover: string };
      treasury: unknown;
    };
    expect(after.sandbox.pqApprover).toBe(pqKeyId(pq.publicKey));
    expect(after.treasury).toEqual(DEPLOYMENTS.treasury);
    expect(() =>
      verifiedSignatures(
        written(write, 'attack-signatures.json'),
        pq.publicKey,
        DEPLOYMENTS.treasury.id,
        DEPLOYMENTS.treasury.id,
      ),
    ).not.toThrow();
  });

  it('plans the Test mode deploy: two approvers with their limits, never the admin, and the messenger on the receiver', async () => {
    const exec = vi.fn((command: string, args: string[]) => deployExec(command, args));
    const r = await run(
      ['deploy', '--sandbox', ...LIMITS, ...OUT_ARGS],
      io({
        write: vi.fn(),
        exec,
        fetch: ok(),
        read: mainRecord,
      }),
    );
    expect(r.code).toBe(0);
    const sentCommands = exec.mock.calls
      .map(([, args]) => args.slice(args.indexOf('--') + 1))
      .map((args) => args.filter((a) => a.startsWith('--') || a.startsWith('add_') || a.startsWith('bind_')));
    expect(sentCommands.filter((args) => args.includes('add_approver'))).toEqual([
      ['add_approver', '--approver', '--limit'],
    ]);
    const receiver = exec.mock.calls.filter(([, args]) => args[1] === 'deploy')[1]?.[1] ?? [];
    expect(receiver.slice(-2)).toEqual(['--messenger', TESTNET_MESSENGER]);
  });

  it.each([
    [['deploy'], '--approver <address>'],
    [['deploy', '--approver', APPROVER], '--limit <usdc>'],
    [['deploy', '--approver', APPROVER, '--limit', '1.00000001'], '--limit <usdc>'],
    [['deploy', '--sandbox', '--limit', '1.5', ...OUT_ARGS], '--pq-limit <usdc>'],
  ])('refuses %j before running anything', async (args, needed) => {
    const exec = vi.fn();
    const r = await run(
      args,
      io({
        exec,
        write: vi.fn(),
        read: (path) =>
          path.endsWith('deployments.json') && args.includes('--sandbox') ? JSON.stringify(DEPLOYMENTS) : missing(),
      }),
    );
    expect(r.code).toBe(1);
    expect(r.out).toContain(needed);
    expect(exec).not.toHaveBeenCalled();
  });

  it('uses the key from --approver-secret-file for the sandbox approver and needs no secret file for it', async () => {
    const write = vi.fn();
    const pair = Keypair.fromRawEd25519Seed(Buffer.alloc(32, 9));
    const read = (path: string): string =>
      path.endsWith('deployments.json')
        ? JSON.stringify(DEPLOYMENTS)
        : path === 'k.txt'
          ? `${pair.secret()}\n`
          : readFileSync(path, 'utf8');
    const r = await run(
      ['deploy', '--sandbox', ...LIMITS, '--approver-secret-file', 'k.txt', '--pq-secret-out', OUT.pq],
      io({ write, exec: deployExec, fetch: ok(), read }),
    );
    expect(r.code).toBe(0);
    expect(JSON.parse(written(write, 'sandbox-approver.json'))).toMatchObject({ publicKey: pair.publicKey() });
    expect(write.mock.calls.map(([path]) => String(path)).filter((path) => path.startsWith(tmpdir()))).toEqual([
      OUT.pq,
    ]);
  });

  it.each([
    [
      'a key listed in data/approvers.json',
      (publicKey: string): string => JSON.stringify({ approvers: [{ publicKey }] }),
      DEPLOYMENTS,
    ],
    [
      'the deployer',
      (): string => JSON.stringify({ approvers: [] }),
      { ...DEPLOYMENTS, deployer: Keypair.fromRawEd25519Seed(Buffer.alloc(32, 8)).publicKey() },
    ],
  ])('refuses --approver-secret-file naming %s', async (_name, approvers, record) => {
    const write = vi.fn();
    const exec = vi.fn();
    const pair = Keypair.fromRawEd25519Seed(Buffer.alloc(32, 8));
    const read = (path: string): string =>
      path.endsWith('deployments.json')
        ? JSON.stringify(record)
        : path.endsWith('approvers.json')
          ? approvers(pair.publicKey())
          : path === 'k.txt'
            ? pair.secret()
            : readFileSync(path, 'utf8');
    const r = await run(
      ['deploy', '--sandbox', ...LIMITS, '--approver-secret-file', 'k.txt', '--pq-secret-out', OUT.pq],
      io({ write, exec, read }),
    );
    expect(r.code).toBe(1);
    expect(r.out).toContain('public');
    expect(exec).not.toHaveBeenCalled();
    expect(write).not.toHaveBeenCalled();
  });

  it('refuses --approver-secret-file naming the deployer when it rotates the sandbox approver', async () => {
    const write = vi.fn();
    const exec = vi.fn();
    const fetch = ok();
    const pair = Keypair.fromRawEd25519Seed(Buffer.alloc(32, 8));
    const record = JSON.stringify({ ...DEPLOYMENTS, deployer: pair.publicKey(), sandbox: DEPLOYMENTS });
    const read = (path: string): string =>
      path.endsWith('deployments.json')
        ? record
        : path.endsWith('approvers.json')
          ? JSON.stringify({ approvers: [] })
          : path === 'k.txt'
            ? pair.secret()
            : JSON.stringify({ publicKey: 'GOLD' });
    const r = await run(
      ['deploy', '--sandbox', '--rotate-approver', '--approver-secret-file', 'k.txt'],
      io({ write, exec, fetch, read }),
    );
    expect(r.code).toBe(1);
    expect(r.out).toContain('public');
    expect(fetch).not.toHaveBeenCalled();
    expect(exec).not.toHaveBeenCalled();
    expect(write).not.toHaveBeenCalled();
  });

  it.each([
    [
      'deploy',
      ['--sandbox', ...LIMITS],
      ['--approver-secret-out', 'repo', '--pq-secret-out', OUT.pq],
      '--approver-secret-out',
    ],
    [
      'deploy',
      ['--sandbox', ...LIMITS],
      ['--approver-secret-out', OUT.approver, '--pq-secret-out', 'repo'],
      '--pq-secret-out',
    ],
    ['rotate', ['--sandbox', '--rotate-approver'], ['--approver-secret-out', 'repo'], '--approver-secret-out'],
    ['rotate', ['--sandbox', '--rotate-pq-approver'], ['--pq-secret-out', 'repo'], '--pq-secret-out'],
  ])('refuses a secret file inside the repository on %s (%s %s)', async (_name, mode, args, flag) => {
    const inside = fileURLToPath(new URL('../secret.txt', import.meta.url));
    const write = vi.fn();
    const exec = vi.fn();
    const record = JSON.stringify({
      ...DEPLOYMENTS,
      ...(mode.includes('--rotate-approver') || mode.includes('--rotate-pq-approver') ? { sandbox: DEPLOYMENTS } : {}),
    });
    const r = await run(
      ['deploy', ...mode, ...args.map((a) => (a === 'repo' ? inside : a))],
      io({
        write,
        exec,
        fetch: ok(),
        read: (path) => (path.endsWith('deployments.json') ? record : readFileSync(path, 'utf8')),
      }),
    );
    expect(r.code).toBe(1);
    expect(r.out).toContain(flag);
    expect(r.out).toContain('outside the repository');
    expect(exec).not.toHaveBeenCalled();
    expect(write).not.toHaveBeenCalled();
  });

  it('refuses a secret file in a folder of the repository, whatever the path is written like', async () => {
    const tricky = join(fileURLToPath(new URL('../data', import.meta.url)), '..', 'data', 'k.txt');
    const r = await run(
      ['deploy', '--sandbox', ...LIMITS, '--approver-secret-out', tricky, '--pq-secret-out', OUT.pq],
      io({
        write: vi.fn(),
        exec: vi.fn(),
        fetch: ok(),
        read: mainRecord,
      }),
    );
    expect(r.code).toBe(1);
    expect(r.out).toContain('outside the repository');
  });

  it('asks for a secret file before it makes a key, and runs nothing without one', async () => {
    const exec = vi.fn();
    const write = vi.fn();
    const read = (path: string): string =>
      path.endsWith('deployments.json') ? JSON.stringify(DEPLOYMENTS) : readFileSync(path, 'utf8');
    const noApprover = await run(
      ['deploy', '--sandbox', ...LIMITS, '--pq-secret-out', OUT.pq],
      io({ write, exec, read }),
    );
    expect(noApprover.out).toContain('--approver-secret-out <file> is needed');
    const noPq = await run(
      ['deploy', '--sandbox', ...LIMITS, '--approver-secret-out', OUT.approver],
      io({ write, exec, read }),
    );
    expect(noPq.out).toContain('--pq-secret-out <file> is needed');
    const rotate = await run(
      ['deploy', '--sandbox', '--rotate-pq-approver'],
      io({ write, exec, read: () => JSON.stringify({ ...DEPLOYMENTS, sandbox: DEPLOYMENTS }) }),
    );
    expect(rotate.out).toContain('--pq-secret-out <file> is needed');
    expect(exec).not.toHaveBeenCalled();
    expect(write).not.toHaveBeenCalled();
  });

  it('refuses to rotate when the record has no sandbox pair', async () => {
    const exec = vi.fn();
    const r = await run(
      ['deploy', '--sandbox', '--rotate-approver'],
      io({ exec, read: () => JSON.stringify(DEPLOYMENTS) }),
    );
    expect(r.code).toBe(1);
    expect(r.out).toBe('The record has no Test mode pair. Run deploy --sandbox first.');
    expect(exec).not.toHaveBeenCalled();
  });

  it('writes nothing when friendbot cannot fund the sandbox approver', async () => {
    const write = vi.fn();
    const fetch = vi.fn(() => Promise.resolve({ ok: false, status: 503, json: () => Promise.resolve({}) }));
    const r = await run(
      ['deploy', '--sandbox', ...LIMITS, ...OUT_ARGS],
      io({
        write,
        exec: deployExec,
        fetch,
        read: mainRecord,
      }),
    );
    expect(r.code).toBe(1);
    expect(r.out).toContain('Friendbot could not fund the Test mode approver');
    expect(write).not.toHaveBeenCalled();
  });

  it('refuses a second sandbox without --force and a sandbox with no main record', async () => {
    const write = vi.fn();
    const exec = vi.fn();
    const withSandbox = JSON.stringify({ ...DEPLOYMENTS, sandbox: DEPLOYMENTS });
    const twice = await run(['deploy', '--sandbox'], io({ write, exec, read: () => withSandbox }));
    expect(twice.code).toBe(1);
    expect(twice.out).toContain('--force');
    expect((await run(['deploy', '--sandbox'], io({ write, exec, read: missing }))).code).toBe(1);
    expect(exec).not.toHaveBeenCalled();
    expect(write).not.toHaveBeenCalled();
  });

  const recorded = JSON.stringify({ ...DEPLOYMENTS, sandbox: { ...DEPLOYMENTS, history: [DEPLOYMENTS] } });
  const withRecord = (path: string): string =>
    path.endsWith('deployments.json') ? recorded : readFileSync(path, 'utf8');

  it('keeps the Test mode pair it replaces in the history of the new one', async () => {
    const write = vi.fn();
    const say = vi.fn();
    const r = await run(
      ['deploy', '--sandbox', '--force', ...LIMITS, ...OUT_ARGS],
      io({ write, say, exec: deployExec, fetch: ok(), read: withRecord }),
    );
    expect(r.code).toBe(0);
    const { sandbox } = parseDeployments(written(write, 'deployments.json'));
    expect(sandbox?.history?.map((pair) => pair.treasury.id)).toEqual([
      DEPLOYMENTS.treasury.id,
      DEPLOYMENTS.treasury.id,
    ]);
    expect(say).toHaveBeenCalledTimes(3);
  });

  it.each([
    ['--sandbox is run without the key store', ['--sandbox', ...LIMITS, ...OUT_ARGS], undefined],
    ['--sandbox is run with another identity', ['--sandbox', ...LIMITS, ...OUT_ARGS], 'GOTHER'],
    ['the main pair is redeployed without the key store', [...MAIN], undefined],
  ])('sends nothing and makes no key when %s', async (_, args, address) => {
    const write = vi.fn();
    const fetch = ok();
    const exec = vi.fn((__: string, call: string[]) => {
      if (call[1] === 'address' && address === undefined) throw new Error('no identity');
      return { stdout: address ?? '', stderr: '' };
    });
    const r = await run(['deploy', '--force', ...args], io({ write, exec, fetch, read: withRecord }));
    expect(r.code).toBe(1);
    expect(r.out).toContain('Nothing was sent.');
    expect(exec.mock.calls.map(([, call]) => call.slice(0, 2).join(' '))).toEqual(['keys address']);
    expect(fetch).not.toHaveBeenCalled();
    expect(write).not.toHaveBeenCalled();
  });

  it('writes to --out and checks that file for an existing record', async () => {
    const write = vi.fn();
    const read = vi.fn((path: string) => {
      if (path === 'mine.json') throw missingError();
      return '';
    });
    const r = await run(['deploy', ...MAIN, '--out', 'mine.json'], io({ write, exec: deployExec, read }));
    expect(r.code).toBe(0);
    expect(write.mock.calls[0]?.[0]).toBe('mine.json');
    expect(r.out).toContain('written to mine.json');
    expect((await run(['deploy', ...MAIN, '--out', 'other.json'], io({ write, exec: deployExec }))).code).toBe(1);
  });

  it('rejects an unknown deploy flag', async () => {
    expect((await run(['deploy', '--nope'], io())).code).toBe(2);
  });

  it('reads the record named by --deployments for burn and relay', async () => {
    const live = vi.fn(() => fakeLive());
    await run(
      [
        'burn',
        '--deployments',
        'mine.json',
        '--chain',
        'base-sepolia',
        '--amount',
        '1',
        '--customer',
        '43',
        '--dry-run',
      ],
      io({ live }),
    );
    await run(['relay', '--chain', 'base-sepolia', BURN_TX, '--deployments', 'mine.json'], io({ live }));
    await run(['burn', '--chain', 'base-sepolia', '--amount', '1', '--customer', '43', '--dry-run'], io({ live }));
    expect(live.mock.calls).toEqual([['mine.json'], ['mine.json'], [undefined]]);
  });

  it('rejects --deployments without a file, never reading a record', async () => {
    const live = vi.fn(() => fakeLive());
    const burn = ['burn', '--chain', 'base-sepolia', '--amount', '1', '--customer', '43', '--dry-run'];
    for (const args of [
      [...burn, '--deployments'],
      ['--deployments', ...burn],
      [...burn, '--deployments', '--dry-run'],
      ['relay', '--chain', 'base-sepolia', BURN_TX, '--deployments'],
    ]) {
      const r = await run(args, io({ live }));
      expect(r.code).toBe(2);
    }
    expect(live).not.toHaveBeenCalled();
  });

  it('reports a failed deploy', async () => {
    const r = await run(
      ['deploy', '--approver', APPROVER, '--limit', '1.5'],
      io({
        read: missing,
        exec: () => {
          throw new Error('no cli');
        },
      }),
    );
    expect(r).toEqual({ code: 1, out: 'Deploy failed: no cli' });
  });
});

describe('approve on real files', () => {
  const bin = fileURLToPath(new URL('../bin/inflowtrace.js', import.meta.url));
  const signer = Keypair.fromRawEd25519Seed(Buffer.alloc(32, 5));
  const BOM = '\u{FEFF}';

  it('reads files that start with a BOM and clears the lock a dead run left', () => {
    const dir = mkdtempSync(join(tmpdir(), 'approve-'));
    const at = (name: string): string => join(dir, name);
    const stray = {
      txHash: 'tx1',
      sender: `0x${'11'.repeat(20)}`,
      sourceChain: 0,
      asset: 'USDC',
      amount: '1000000',
      reason: 'AMOUNT_DUST',
      candidates: [],
      suggested: { kind: 'hold' },
    };
    writeFileSync(at('d.json'), BOM + JSON.stringify({ customerIds: [], strays: [stray] }));
    writeFileSync(at('a.json'), BOM + JSON.stringify({ approvers: [{ name: 'A', publicKey: signer.publicKey() }] }));
    writeFileSync(at('out.json'), `${BOM}{"approvals": []}`);
    writeFileSync(at('out.json.lock'), 'dead');
    const old = new Date(Date.now() - 60_000);
    utimesSync(at('out.json.lock'), old, old);
    const args = ['approve', at('d.json'), '--tx', 'tx1', '--approvers', at('a.json'), '--out', at('out.json')];
    const r = spawnSync(process.execPath, [bin, ...args], {
      encoding: 'utf8',
      env: { ...process.env, STELLAR_APPROVER_SECRET: signer.secret() },
    });
    expect(r.stdout + r.stderr).toContain('Record written to');
    expect(existsSync(at('out.json.lock'))).toBe(false);
    rmSync(dir, { recursive: true });
  });
});
