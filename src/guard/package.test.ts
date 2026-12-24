import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const root = fileURLToPath(new URL('../../', import.meta.url));
const dist = join(root, 'dist');
const scratch = join(dist, 'package-test');
const tsc = [join(root, 'node_modules', 'typescript', 'bin', 'tsc'), '-p', 'tsconfig.guard.json'];
const doc = readFileSync(join(root, 'docs', 'guard.md'), 'utf8');
const example = /## Use the guard in your own sender[\s\S]*?```js\n([\s\S]*?)```/u.exec(doc)?.[1] ?? '';

const readme = readFileSync(join(root, 'README.md'), 'utf8');
const snippets = [
  ...(/## Add it to your stack\n([\s\S]*?)\n## /u.exec(readme)?.[1] ?? '').matchAll(/```js\n([\s\S]*?)```/gu),
];

const build = (dir: string): Record<string, string> =>
  Object.fromEntries(
    readdirSync(dir, { recursive: true, withFileTypes: true })
      .filter((e) => e.isFile())
      .map((e) => join(e.parentPath, e.name))
      .filter((path) => !path.startsWith(scratch))
      .map((path) => [relative(dir, path), readFileSync(path, 'utf8')]),
  );

function run(source: string): string {
  const file = join(scratch, 'example.mjs');
  writeFileSync(file, source);
  return execFileSync(process.execPath, [file], { encoding: 'utf8' }).trim();
}

describe('the guard as a package', () => {
  beforeAll(() => {
    mkdirSync(scratch, { recursive: true });
  });
  afterAll(() => {
    rmSync(scratch, { recursive: true, force: true });
  });

  it('ships a build that matches the source, so a git install needs no build step', () => {
    const fresh = mkdtempSync(join(tmpdir(), 'guard-build-'));
    try {
      execFileSync(process.execPath, [...tsc, '--outDir', fresh], { cwd: root });
      expect(build(dist), 'run npm run build:guard and commit dist').toEqual(build(fresh));
    } finally {
      rmSync(fresh, { recursive: true, force: true });
    }
  }, 120_000);

  it('refuses an unsafe plan when imported by its package name, as docs/guard.md shows', () => {
    expect(example).toContain("from 'inflowtrace/guard'");
    expect(run(example)).toBe('DESTINATION_CALLER_NOT_RECEIVER');
  });

  it('passes the same plan once destinationCaller is the receiver', () => {
    expect(run(example.replace('destinationCaller: new Uint8Array(32)', 'destinationCaller: receiverBytes'))).toBe(
      'safe to burn',
    );
  });

  it('warns in the docs/guard.md example once the issued ids are left out', () => {
    const unlisted = example.replace('issuedCustomerIds: [7n, 43n, 258n],', '');
    expect(run(unlisted)).toContain('could not check that customer id 43 was issued');
  });

  it('runs the README snippets as written', () => {
    expect(snippets.map((found) => run(found[1] ?? ''))).toEqual(['safe to burn']);
  });

  it('runs the verify function of docs/webhooks.md', () => {
    const webhooks = readFileSync(join(root, 'docs', 'webhooks.md'), 'utf8');
    const verify = /```js\n([\s\S]*?)```/u.exec(webhooks)?.[1] ?? '';
    const sample = `
const t = Math.floor(Date.now() / 1000);
const v1 = createHmac('sha256', 's').update(t + '.{}').digest('hex');
console.log(verify('s', '{}', 't=' + t + ',v1=' + v1), verify('s', '{} ', 't=' + t + ',v1=' + v1));
`;
    expect(run(verify + sample)).toBe('true false');
  });

  it('exposes only the guard subpath, so the CLI and web app stay out of reach', () => {
    const source = "import('inflowtrace/guard').then(() => import('inflowtrace')).catch((e) => console.log(e.code));";
    expect(run(source)).toBe('ERR_PACKAGE_PATH_NOT_EXPORTED');
  });
});
