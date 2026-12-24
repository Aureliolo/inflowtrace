import { execFileSync, execSync, spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { filesIn, freshBuild, root } from './built.ts';
import { run as cloneRun } from './cli.ts';

const manifest = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as {
  version: string;
  scripts: Record<string, string>;
};

describe('the CLI from an install', () => {
  const cache = join(root, 'node_modules', '.cache');
  let project = '';

  beforeAll(() => {
    mkdirSync(cache, { recursive: true });
    project = mkdtempSync(join(cache, 'install-'));
    for (const part of ['package.json', 'bin', 'dist/cli'])
      cpSync(join(root, part), join(project, 'node_modules', 'inflowtrace', part), { recursive: true });
  });
  afterAll(() => {
    rmSync(project, { recursive: true, force: true });
  });

  const bin = (): string => join(project, 'node_modules', 'inflowtrace', 'bin', 'inflowtrace.js');
  const run = (...args: string[]): string =>
    execFileSync(process.execPath, [bin(), ...args], { cwd: project, encoding: 'utf8' });

  it('runs memos under node_modules, where Node will not strip types', () => {
    expect(run('memos', '--help')).toContain('inflowtrace memos <G address>');
  });

  it('names only the commands that run from an install', () => {
    const listed = run('--help')
      .split('\n')
      .filter((line) => /^ {2}\S/u.test(line));
    expect(listed).toEqual([expect.stringMatching(/^ {2}memos /u)]);
  });

  const attempt = (...args: string[]) =>
    spawnSync(process.execPath, [bin(), ...args], { cwd: project, encoding: 'utf8' });

  it('sends every command of a clone to a clone, in one line', async () => {
    const names = [...(await cloneRun(['--help'])).out.matchAll(/^ {2}(\S+)/gmu)]
      .map((found) => found[1] ?? '')
      .filter((name) => name !== 'memos');
    expect(names.length).toBeGreaterThan(10);
    for (const name of names) {
      const refused = attempt(name);
      expect(refused.status, name).toBe(2);
      expect(refused.stdout, name).toBe('');
      expect(refused.stderr.trimEnd().split('\n'), name).toEqual([
        expect.stringContaining(`inflowtrace ${name} needs a clone`),
      ]);
      expect(refused.stderr).toContain('git clone https://github.com/Aureliolo/inflowtrace.git');
    }
  }, 60_000);

  it.each(['memo', '--json', 'toString'])('calls %s unknown and lists the commands, as a clone does', (name) => {
    const refused = attempt(name);
    expect(refused.status).toBe(2);
    expect(refused.stdout.startsWith(`Unknown command: ${name}\n`)).toBe(true);
    expect(refused.stdout).toMatch(/^ {2}memos /mu);
    expect(refused.stderr).toBe('');
  });

  it('prints the version of the installed package', () => {
    expect(run('--version').trim()).toBe(manifest.version);
  });

  it('runs memos against Horizon and prints what it found', () => {
    const account = 'GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN';
    const from = 'GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5';
    const deposit = (id: number, memo?: string) => ({
      paging_token: String((BigInt(id) << 32n) + 1n),
      type: 'payment',
      transaction_successful: true,
      created_at: `2026-12-${String(id)}T01:00:00Z`,
      transaction_hash: `h${String(id)}`,
      from,
      to: account,
      amount: '12.5000000',
      asset_type: 'native',
      transaction: memo === undefined ? { memo_type: 'none' } : { memo_type: 'text', memo },
    });
    const records = [deposit(23), deposit(22, '42'), deposit(21, '42')];
    const stub = join(project, 'horizon.mjs');
    writeFileSync(
      stub,
      `globalThis.fetch = async (url) => {
        const { pathname } = new URL(url);
        const body = pathname === '/ledgers'
          ? { _embedded: { records: [{ sequence: 100, closed_at: '2026-12-24T12:00:00Z' }] } }
          : pathname.startsWith('/ledgers/')
            ? { closed_at: '2026-12-20T00:00:00Z' }
            : { _embedded: { records: ${JSON.stringify(records)} } };
        return { ok: true, status: 200, json: async () => body };
      };`,
    );
    const found = (...more: string[]): string =>
      execFileSync(
        process.execPath,
        [
          '--import',
          pathToFileURL(stub).href,
          bin(),
          'memos',
          account,
          '--from',
          '2026-12-20',
          '--to',
          '2026-12-24',
          ...more,
        ],
        { cwd: project, encoding: 'utf8' },
      );
    expect(found()).toContain('from GBBD47IF6L...LLFLA5');
    const json = found('--json');
    expect(() => JSON.parse(json) as unknown).not.toThrow();
    expect(json).toContain(from);
  });

  it('ships a build that matches the source', () => {
    expect(filesIn(join(root, 'dist', 'cli')), 'run npm run build:cli and commit dist').toEqual(
      freshBuild('tsconfig.cli.json'),
    );
  }, 120_000);
});

describe('a clone after npm ci', () => {
  it('has no script that makes npm install dev tools before a git install', () => {
    // The scripts that make pacote prepare a git dependency (pacote lib/git.js).
    const preparing = ['postinstall', 'build', 'preinstall', 'install', 'prepack', 'prepare'];
    expect(Object.keys(manifest.scripts).filter((name) => preparing.includes(name))).toEqual([]);
  });

  it('still patches the dev tools', () => {
    const clone = mkdtempSync(join(tmpdir(), 'clone-'));
    const put = (path: string, text: string): void => {
      mkdirSync(join(clone, path, '..'), { recursive: true });
      writeFileSync(join(clone, path), text);
    };
    try {
      put(
        'package.json',
        JSON.stringify({
          name: 'clone',
          version: '1.0.0',
          type: 'module',
          scripts: manifest.scripts,
          devDependencies: { 'patch-package': 'file:stub' },
        }),
      );
      put('stub/package.json', '{"name":"patch-package","version":"1.0.0"}');
      put('stub/index.js', "require('node:fs').writeFileSync('patched', '');");
      cpSync(join(root, 'scripts', 'patch.js'), join(clone, 'scripts', 'patch.js'));
      for (const command of ['npm install --package-lock-only --offline', 'npm ci --offline'])
        execSync(command, { cwd: clone, stdio: 'pipe' });
      expect(existsSync(join(clone, 'patched'))).toBe(true);
    } finally {
      rmSync(clone, { recursive: true, force: true });
    }
  }, 120_000);
});

describe('filesIn', () => {
  it('skips the named folder and not a file that only shares its prefix', () => {
    const dir = mkdtempSync(join(tmpdir(), 'skip-'));
    try {
      mkdirSync(join(dir, 'cli'));
      writeFileSync(join(dir, 'cli', 'a.js'), 'a');
      writeFileSync(join(dir, 'client.js'), 'b');
      expect(filesIn(dir, [join(dir, 'cli')])).toEqual({ 'client.js': 'b' });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
