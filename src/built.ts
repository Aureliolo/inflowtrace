import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

export const root = fileURLToPath(new URL('../', import.meta.url));

export const filesIn = (dir: string, skip: string[] = []): Record<string, string> =>
  Object.fromEntries(
    readdirSync(dir, { recursive: true, withFileTypes: true })
      .filter((e) => e.isFile())
      .map((e) => join(e.parentPath, e.name))
      .filter((path) => !skip.some((skipped) => path === skipped || path.startsWith(skipped + sep)))
      .map((path) => [relative(dir, path), readFileSync(path, 'utf8')]),
  );

export function freshBuild(config: string): Record<string, string> {
  const fresh = mkdtempSync(join(tmpdir(), 'build-'));
  try {
    execFileSync(
      process.execPath,
      [join(root, 'node_modules', 'typescript', 'bin', 'tsc'), '-p', config, '--outDir', fresh],
      { cwd: root },
    );
    return filesIn(fresh);
  } finally {
    rmSync(fresh, { recursive: true, force: true });
  }
}
