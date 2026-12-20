import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const root = fileURLToPath(new URL('../../', import.meta.url));
const scratch = join(root, 'dist', 'package-test');
const readme = readFileSync(join(root, 'README.md'), 'utf8');
const example = /## Use the guard in your own sender[\s\S]*?```js\n([\s\S]*?)```/u.exec(readme)?.[1] ?? '';

function run(source: string): string {
  const file = join(scratch, 'example.mjs');
  writeFileSync(file, source);
  return execFileSync(process.execPath, [file], { encoding: 'utf8' }).trim();
}

describe('the guard as a package', () => {
  beforeAll(() => {
    mkdirSync(scratch, { recursive: true });
    execFileSync(process.execPath, [join(root, 'node_modules', 'typescript', 'bin', 'tsc'), '-p', 'tsconfig.guard.json'], { cwd: root });
  }, 120_000);
  afterAll(() => {
    rmSync(scratch, { recursive: true, force: true });
  });

  it('refuses a stranded plan when imported by its package name, as the README shows', () => {
    expect(example).toContain("from 'inflowtrace/guard'");
    expect(run(example)).toBe('DESTINATION_CALLER_NOT_RECEIVER');
  });

  it('passes the same plan once destinationCaller is the receiver', () => {
    expect(run(example.replace('destinationCaller: new Uint8Array(32)', 'destinationCaller: receiverBytes'))).toBe('safe to burn');
  });

  it('exposes only the guard subpath, so the CLI and web app stay out of reach', () => {
    const source = "import('inflowtrace/guard').then(() => import('inflowtrace')).catch((e) => console.log(e.code));";
    expect(run(source)).toBe('ERR_PACKAGE_PATH_NOT_EXPORTED');
  });
});
