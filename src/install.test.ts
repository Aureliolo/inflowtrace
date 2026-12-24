import { execFileSync, spawnSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { filesIn, freshBuild, root } from './built.ts';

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

  it('sends every other command to a clone, in one line', () => {
    const refused = spawnSync(process.execPath, [bin(), 'w', '43'], { cwd: project, encoding: 'utf8' });
    expect(refused.status).toBe(2);
    expect(refused.stdout).toBe('');
    expect(refused.stderr.trimEnd().split('\n')).toEqual([expect.stringContaining('needs a clone')]);
    expect(refused.stderr).toContain('git clone https://github.com/Aureliolo/inflowtrace.git');
  });

  it('ships a build that matches the source', () => {
    expect(filesIn(join(root, 'dist', 'cli')), 'run npm run build:cli and commit dist').toEqual(
      freshBuild('tsconfig.cli.json'),
    );
  }, 120_000);
});
