import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Keypair } from '@stellar/stellar-sdk';
import { describe, expect, it, vi } from 'vitest';
import { run, type Io } from './cli.ts';
import { DEPLOYMENTS, fakeLive } from './live/fake.ts';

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
const missingError = (): Error => Object.assign(new Error('ENOENT'), { code: 'ENOENT' });
const missing = (): string => { throw missingError(); };
const deployExec = vi.fn((_: string, args: string[]) =>
  args[1] === 'upload' ? { stdout: 'aa\n', stderr: `/tx/${'a'.repeat(64)}` } : args[1] === 'deploy' ? { stdout: `${DEPLOYMENTS.receiver.id}\n`, stderr: `/tx/${'b'.repeat(64)}` } : { stdout: 'GX\n', stderr: '' },
);

describe('inflowtrace CLI', () => {
  it.each([['--help'], ['-h'], ['help']])('prints one line per command for %s and exits 0', async (flag) => {
    const r = await run([flag], io());
    expect(r.code).toBe(0);
    const lines = r.out.split('\n').filter((line) => /^ {2}\w+ {2,}\S/.test(line));
    expect(lines.map((line) => line.trim().split(' ')[0])).toEqual(['guard', 'recover', 'approve', 'w', 'burn', 'relay', 'watch', 'refund', 'credit', 'release', 'payout', 'pay', 'scan', 'attack', 'demo', 'deploy']);
    expect(lines.every((line) => line.endsWith('.'))).toBe(true);
  });

  it('starts under plain node, which strips the types itself', () => {
    const r = spawnSync(process.execPath, [fileURLToPath(new URL('../bin/inflowtrace.js', import.meta.url)), '--help'], { encoding: 'utf8' });
    expect(r.status).toBe(0);
    expect(r.stdout).toContain('Commands:');
  }, 30_000);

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
    ['guard', 'inflowtrace guard check <plan.json> [--json]', '--json'],
    ['recover', 'inflowtrace recover <deposits.json> <customers.json> [--html <out.html>] [--decisions <out.json>]', '--decisions <out.json>'],
    ['approve', 'inflowtrace approve <decisions.json> --tx <hash>', '--approvers <file>'],
    ['w', 'inflowtrace w <customerId>', '<customerId>'],
    ['burn', 'inflowtrace burn [--deployments <file>] --chain <ethereum-sepolia|base-sepolia|arbitrum-sepolia|op-sepolia|avalanche-fuji>', '--dry-run'],
    ['relay', 'inflowtrace relay [--deployments <file>] --chain <ethereum-sepolia|base-sepolia|arbitrum-sepolia|op-sepolia|avalanche-fuji> <burnTxHash>', '<burnTxHash>'],
    ['scan', 'inflowtrace scan [--deployments <file>] [--from-ledger <n>] [--merge] --out <deposits.json>', 'seven days'],
    ['attack', 'inflowtrace attack [--deployments <file>]', 'STELLAR_RPC_URL'],
    ['demo', 'inflowtrace demo [--live]', '--record <file>'],
    ['deploy', 'inflowtrace deploy', '--force'],
  ])('prints the usage and options of %s for --help', async (command, usage, option) => {
    for (const flag of ['--help', '-h']) {
      const r = await run([command, flag], io());
      expect(r.code).toBe(0);
      expect(r.out).toContain(`Usage: ${usage}`);
      expect(r.out).toContain('Options:');
      expect(r.out).toContain(option);
    }
  }, 30_000);

  it.each(['guard', 'recover', 'approve', 'w', 'burn', 'relay', 'scan', 'attack', 'demo', 'deploy'])('lists every option of %s in its usage line', async (command) => {
    const { out } = await run([command, '--help'], io());
    const [usage = '', ...rest] = out.split('\n');
    const options = rest.flatMap((line) => /^ {2}(--[a-z-]+)/.exec(line)?.slice(1) ?? []);
    for (const option of options) expect(usage).toContain(option);
  }, 30_000);

  it('lists the positionals of recover before its options', async () => {
    const { out } = await run(['recover', '--help'], io());
    expect(out.indexOf('<customers.json>')).toBeLessThan(out.indexOf('--deployments'));
  });

  it('prints the package version for --version', async () => {
    const { version } = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as { version: string };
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

  it.each([['recover', '--html'], ['demo', '--html'], ['scan', '--out'], ['deploy', '--out'], ['approve', '--tx']])('words a missing value for %s %s itself', async (command, option) => {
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

  it('routes w, burn and relay to the live commands', async () => {
    const noLive = io({ read: () => JSON.stringify(DEPLOYMENTS), live: () => { throw new Error('w needs no live access'); } });
    expect((await run(['w', '43'], noLive)).out).toMatch(/^W/);
    expect((await run(['burn', '--chain', 'base-sepolia', '--amount', '1', '--customer', '43', '--any-customer', '--dry-run'], io())).out).toContain('Dry run');
    expect((await run(['relay', '--chain', 'base-sepolia', BURN_TX], io())).out).toContain('Arrived');
  });

  it('runs the replay demo from the recorded fixtures', async () => {
    const r = await run(['demo'], io({ read: (path) => readFileSync(path, 'utf8') }));
    expect(r.code).toBe(0);
    expect(r.out).toContain('UNMATCHED');
  });

  it('says a missing input file in a plain sentence, with no raw Node error', async () => {
    for (const args of [['guard', 'check', 'nope.json'], ['recover', 'nope.json', 'nope2.json']]) {
      const r = await run(args);
      expect(r.code).toBeGreaterThan(0);
      expect(r.out).toContain('There is no file named nope');
      expect(r.out).not.toMatch(/ENOENT|no such file/);
    }
  });

  it('says a bad --deployments in a plain sentence for recover too', async () => {
    const read = (path: string): string => { if (path === 'nope.json') throw new Error('There is no file named nope.json.', { cause: missingError() }); return ''; };
    for (const args of [['recover', 'd.json', 'c.json', '--deployments', 'nope.json'], ['recover', 'd.json', 'c.json', '--deployments']]) {
      const r = await run(args, io({ read }));
      expect(r.code).toBeGreaterThan(0);
      expect(r.out).toMatch(/There is no file named nope.json|--deployments needs a file name/);
      expect(r.out).not.toMatch(/ENOENT|no such file|\n\s+at /);
    }
  });

  it('counts a transfer from a treasury contract as its own, but never one from the deployer', async () => {
    const sent = (sender: string, extra: object = {}) => JSON.stringify([{ txHash: 'tx1', ledgerTime: 1, sourceChain: 'stellar', sender, amount: '10000000', asset: 'USDC:X', destination: DEPLOYMENTS.treasury.id, memo: null, hookCustomerId: null, ...extra }]);
    const customers = JSON.stringify({ treasury: { assets: ['USDC:X'] }, customers: [] });
    const desk = (sender: string, extra?: object) => run(['recover', 'd.json', 'c.json'], io({ read: (p) => ({ 'd.json': sent(sender, extra), 'c.json': customers })[p] ?? JSON.stringify(DEPLOYMENTS) }));
    const own = await desk(DEPLOYMENTS.treasury.id);
    expect(own.out).toContain('OWN');
    expect(own.out).not.toContain('UNMATCHED');
    expect((await desk(DEPLOYMENTS.deployer)).out).toContain('UNMATCHED');
    expect((await desk('GSTRANGER')).out).toContain('UNMATCHED');
  });

  it('shows a deposit an approver paid out as done in recover, not as an own transfer', async () => {
    const chain = { network: 'testnet', ledger: 1, eventId: 'e', settled: { kind: 'payout', txHash: 'f'.repeat(64) } };
    const deposit = { txHash: 'tx1', ledgerTime: 1, sourceChain: 'stellar', sender: DEPLOYMENTS.deployer, amount: '5000000', asset: 'USDC:X', destination: DEPLOYMENTS.treasury.id, memo: null, hookCustomerId: null, chain };
    const customers = JSON.stringify({ treasury: { assets: ['USDC:X'] }, customers: [] });
    const r = await run(['recover', 'd.json', 'c.json'], io({ read: (p) => ({ 'd.json': JSON.stringify([deposit]), 'c.json': customers })[p] ?? JSON.stringify(DEPLOYMENTS) }));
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

  it('deploys and writes the record to data/deployments.json', async () => {
    const write = vi.fn();
    const r = await run(['deploy'], io({ write, exec: deployExec, read: missing }));
    expect(r.code).toBe(0);
    expect(write.mock.calls[0]?.[0]).toMatch(/data[\\/]deployments\.json$/);
    expect(r.out).toContain(DEPLOYMENTS.receiver.id);
  });

  it('refuses to overwrite an existing deployment record', async () => {
    const write = vi.fn();
    const exec = vi.fn();
    const r = await run(['deploy'], io({ write, exec }));
    expect(r.code).toBe(1);
    expect(r.out).toContain('--force');
    expect(exec).not.toHaveBeenCalled();
    expect(write).not.toHaveBeenCalled();
  });

  it('overwrites the record with --force', async () => {
    const write = vi.fn();
    const r = await run(['deploy', '--force'], io({ write, exec: deployExec }));
    expect(r.code).toBe(0);
    expect(write).toHaveBeenCalledOnce();
  });

  it('keeps the record it overwrites as history', async () => {
    const write = vi.fn();
    const r = await run(['deploy', '--force'], io({ write, exec: deployExec, read: () => JSON.stringify(DEPLOYMENTS) }));
    expect(r.code).toBe(0);
    const written = JSON.parse(write.mock.calls[0]?.[1] as string) as { history: { treasury: { id: string } }[] };
    expect(written.history).toMatchObject([{ treasury: { id: DEPLOYMENTS.treasury.id } }]);
  });

  it('carries the sandbox pair over to the new record and keeps it out of the history', async () => {
    const write = vi.fn();
    const r = await run(['deploy', '--force'], io({ write, exec: deployExec, read: () => JSON.stringify({ ...DEPLOYMENTS, sandbox: DEPLOYMENTS }) }));
    expect(r.code).toBe(0);
    const written = JSON.parse(write.mock.calls[0]?.[1] as string) as { sandbox: { treasury: { id: string } }; history: { sandbox?: unknown }[] };
    expect(written.sandbox.treasury.id).toBe(DEPLOYMENTS.treasury.id);
    expect(written.history[0]?.sandbox).toBeUndefined();
  });

  it('adds a sandbox pair approved only by a fresh key, funds it, writes the key file and leaves the main record as it was', async () => {
    const write = vi.fn();
    const exec = vi.fn((command: string, args: string[]) => deployExec(command, args));
    const main = JSON.stringify(DEPLOYMENTS);
    const fetch = vi.fn(() => Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve({}) }));
    const r = await run(['deploy', '--sandbox'], io({ write, exec, fetch, read: (path) => (path.endsWith('deployments.json') ? main : readFileSync(path, 'utf8')) }));
    expect(r.code).toBe(0);
    const keyWrite = write.mock.calls.find(([path]) => String(path).endsWith('sandbox-approver.json'));
    const key = JSON.parse(keyWrite?.[1] as string) as { publicKey: string; secret: string };
    expect(key.secret).toMatch(/^S[A-Z2-7]{55}$/);
    expect(fetch).toHaveBeenCalledWith(`https://friendbot.stellar.org/?addr=${key.publicKey}`, expect.objectContaining({ method: 'POST' }));
    const written = JSON.parse(write.mock.calls.find(([path]) => String(path).endsWith('deployments.json'))?.[1] as string) as { treasury: unknown; history?: unknown; sandbox: { customerIds: string[] } };
    expect(written.treasury).toEqual(DEPLOYMENTS.treasury);
    expect(written.history).toBeUndefined();
    expect(written.sandbox.customerIds).toEqual(['7', '43']);
    const approvers = exec.mock.calls.filter(([, args]) => args.includes('add_approver')).map(([, args]) => args.at(-1));
    expect(approvers).toEqual([key.publicKey]);
    const pqKeys = exec.mock.calls.filter(([, args]) => args.includes('add_pq_approver')).map(([, args]) => args.at(-1));
    expect(pqKeys).toEqual([(JSON.parse(readFileSync('data/sandbox-pq-approver.json', 'utf8')) as { publicKey: string }).publicKey]);
    expect(written.sandbox).toHaveProperty('pqApprover');
  });

  it('rotates the sandbox approver: funds a new key, adds it, removes the old one, rewrites the key file', async () => {
    const write = vi.fn();
    const exec = vi.fn((command: string, args: string[]) => deployExec(command, args));
    const fetch = vi.fn(() => Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve({}) }));
    const old = JSON.stringify({ publicKey: 'GOLD' });
    const record = JSON.stringify({ ...DEPLOYMENTS, sandbox: DEPLOYMENTS });
    const r = await run(['deploy', '--sandbox', '--rotate-approver'], io({ write, exec, fetch, read: (path) => (path.endsWith('deployments.json') ? record : old) }));
    expect(r.code).toBe(0);
    const key = JSON.parse(write.mock.calls[0]?.[1] as string) as { publicKey: string };
    expect(String(write.mock.calls[0]?.[0])).toMatch(/sandbox-approver\.json$/);
    expect(fetch).toHaveBeenCalledWith(`https://friendbot.stellar.org/?addr=${key.publicKey}`, expect.objectContaining({ method: 'POST' }));
    const calls = exec.mock.calls.map(([, args]) => args.slice(-3).join(' '));
    expect(calls).toEqual([`add_approver --approver ${key.publicKey}`, 'remove_approver --approver GOLD']);
    expect(exec.mock.calls[0]?.[1]).toContain(DEPLOYMENTS.treasury.id);
  });

  it('uses the key from --approver-secret-file for the sandbox approver', async () => {
    const write = vi.fn();
    const fetch = vi.fn(() => Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve({}) }));
    const pair = Keypair.fromRawEd25519Seed(Buffer.alloc(32, 9));
    const secret = pair.secret();
    const read = (path: string): string => (path.endsWith('deployments.json') ? JSON.stringify(DEPLOYMENTS) : path === 'k.txt' ? `${secret}\n` : readFileSync(path, 'utf8'));
    const r = await run(['deploy', '--sandbox', '--approver-secret-file', 'k.txt'], io({ write, exec: deployExec, fetch, read }));
    expect(r.code).toBe(0);
    const key = JSON.parse(write.mock.calls.find(([path]) => String(path).endsWith('sandbox-approver.json'))?.[1] as string) as { publicKey: string; secret: string };
    expect(key).toMatchObject({ secret, publicKey: pair.publicKey() });
  });

  it.each([
    ['a key listed in data/approvers.json', (): string => (JSON.parse(readFileSync(fileURLToPath(new URL('../test/fixtures/demo/demo-approver.secret.json', import.meta.url)), 'utf8')) as { secret: string }).secret, DEPLOYMENTS],
    ['the deployer', (): string => Keypair.fromRawEd25519Seed(Buffer.alloc(32, 8)).secret(), { ...DEPLOYMENTS, deployer: Keypair.fromRawEd25519Seed(Buffer.alloc(32, 8)).publicKey() }],
  ])('refuses --approver-secret-file naming %s', async (_name, secretOf, record) => {
    const write = vi.fn();
    const exec = vi.fn();
    const read = (path: string): string => (path.endsWith('deployments.json') ? JSON.stringify(record) : path === 'k.txt' ? secretOf() : readFileSync(path, 'utf8'));
    const r = await run(['deploy', '--sandbox', '--approver-secret-file', 'k.txt'], io({ write, exec, read }));
    expect(r.code).toBe(1);
    expect(r.out).toContain('public');
    expect(exec).not.toHaveBeenCalled();
    expect(write).not.toHaveBeenCalled();
  });

  it('refuses to rotate when the record has no sandbox pair', async () => {
    const exec = vi.fn();
    const r = await run(['deploy', '--sandbox', '--rotate-approver'], io({ exec, read: () => JSON.stringify(DEPLOYMENTS) }));
    expect(r.code).toBe(1);
    expect(r.out).toBe('The record has no Test mode pair. Run deploy --sandbox first.');
    expect(exec).not.toHaveBeenCalled();
  });

  it('writes nothing when friendbot cannot fund the sandbox approver', async () => {
    const write = vi.fn();
    const fetch = vi.fn(() => Promise.resolve({ ok: false, status: 503, json: () => Promise.resolve({}) }));
    const r = await run(['deploy', '--sandbox'], io({ write, exec: deployExec, fetch, read: (path) => (path.endsWith('deployments.json') ? JSON.stringify(DEPLOYMENTS) : readFileSync(path, 'utf8')) }));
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

  it('writes to --out and checks that file for an existing record', async () => {
    const write = vi.fn();
    const read = vi.fn((path: string) => { if (path === 'mine.json') throw missingError(); return ''; });
    const r = await run(['deploy', '--out', 'mine.json'], io({ write, exec: deployExec, read }));
    expect(r.code).toBe(0);
    expect(write.mock.calls[0]?.[0]).toBe('mine.json');
    expect(r.out).toContain('written to mine.json');
    expect((await run(['deploy', '--out', 'other.json'], io({ write, exec: deployExec }))).code).toBe(1);
  });

  it('rejects an unknown deploy flag', async () => {
    expect((await run(['deploy', '--nope'], io())).code).toBe(2);
  });

  it('reads the record named by --deployments for burn and relay', async () => {
    const live = vi.fn(() => fakeLive());
    await run(['burn', '--deployments', 'mine.json', '--chain', 'base-sepolia', '--amount', '1', '--customer', '43', '--dry-run'], io({ live }));
    await run(['relay', '--chain', 'base-sepolia', BURN_TX, '--deployments', 'mine.json'], io({ live }));
    await run(['burn', '--chain', 'base-sepolia', '--amount', '1', '--customer', '43', '--dry-run'], io({ live }));
    expect(live.mock.calls).toEqual([['mine.json'], ['mine.json'], [undefined]]);
  });

  it('rejects --deployments without a file, never reading a record', async () => {
    const live = vi.fn(() => fakeLive());
    const burn = ['burn', '--chain', 'base-sepolia', '--amount', '1', '--customer', '43', '--dry-run'];
    for (const args of [[...burn, '--deployments'], ['--deployments', ...burn], [...burn, '--deployments', '--dry-run'], ['relay', '--chain', 'base-sepolia', BURN_TX, '--deployments']]) {
      const r = await run(args, io({ live }));
      expect(r.code).toBe(2);
    }
    expect(live).not.toHaveBeenCalled();
  });

  it('reports a failed deploy', async () => {
    const r = await run(['deploy'], io({ read: missing, exec: () => { throw new Error('no cli'); } }));
    expect(r).toEqual({ code: 1, out: 'Deploy failed: no cli' });
  });
});
