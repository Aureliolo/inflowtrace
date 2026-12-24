import { execFileSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { filesIn, freshBuild, root } from './built.ts';

describe('the CLI from an install', () => {
  const cache = join(root, 'node_modules', '.cache');
  let project = '';

  beforeAll(() => {
    mkdirSync(cache, { recursive: true });
    project = mkdtempSync(join(cache, 'install-'));
    for (const part of ['package.json', 'bin', 'data', 'dist/cli', 'src'])
      cpSync(join(root, part), join(project, 'node_modules', 'inflowtrace', part), { recursive: true });
  });
  afterAll(() => {
    rmSync(project, { recursive: true, force: true });
  });

  const run = (...args: string[]): string =>
    execFileSync(process.execPath, [join(project, 'node_modules', 'inflowtrace', 'bin', 'inflowtrace.js'), ...args], {
      cwd: project,
      encoding: 'utf8',
    });

  it('runs under node_modules, where Node will not strip types', () => {
    expect(run('memos', '--help')).toContain('inflowtrace memos <G address>');
  });

  it('reads its data and style sheets from the package, not from the current folder', () => {
    const inPackage = (path: string): string => join(project, 'node_modules', 'inflowtrace', path);
    run('recover', inPackage('data/desk-snapshot.json'), inPackage('data/customers.json'), '--html', 'desk.html');
    expect(readFileSync(join(project, 'desk.html'), 'utf8')).toContain('<style>');
    expect(run('w', '43')).toMatch(/^W[A-Z2-7]+/);
  });

  it('ships a build that matches the source', () => {
    expect(filesIn(join(root, 'dist', 'cli')), 'run npm run build:cli and commit dist').toEqual(
      freshBuild('tsconfig.cli.json'),
    );
  }, 120_000);
});
