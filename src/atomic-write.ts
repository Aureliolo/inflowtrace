import { randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

export function writeFileAtomic(path: string, text: string): void {
  mkdirSync(dirname(path), { recursive: true });
  const part = `${path}.part`;
  writeFileSync(part, text);
  renameSync(part, path);
}

const STALE_MS = 10_000;

export class FileBusyError extends Error {}

export function withFileLock<T>(path: string, run: () => T, waitMs = STALE_MS + 2000): T {
  const lock = `${path}.lock`;
  const token = randomUUID();
  mkdirSync(dirname(path), { recursive: true });
  const end = Date.now() + waitMs;
  for (;;) {
    try {
      writeFileSync(lock, token, { flag: 'wx' });
      break;
    } catch (error) {
      // Windows answers EPERM, not EEXIST, while the last holder's lock is still being deleted.
      const { code } = error as { code?: unknown };
      if (code !== 'EEXIST' && code !== 'EPERM') throw error;
      if (Date.now() > end && code === 'EPERM') throw error;
      if (Date.now() > end)
        throw new FileBusyError(
          `Another run is writing ${path}, so nothing was written. Run this again. If no other run is going, delete ${lock}.`,
        );
      removeStale(lock);
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 50);
    }
  }
  try {
    return run();
  } finally {
    rmSync(lock, { force: true });
  }
}

// Only one waiter may remove a given stale lock, or a second one would remove the new holder's lock.
function removeStale(lock: string): void {
  try {
    // Read before the age check, so a lock replaced in between is seen as fresh or fails the second read.
    const held = readFileSync(lock, 'utf8');
    if (Date.now() - statSync(lock).mtimeMs < STALE_MS) return;
    const claim = `${lock}.stale-${held}`;
    writeFileSync(claim, '', { flag: 'wx' });
    if (readFileSync(lock, 'utf8') === held) rmSync(lock);
    rmSync(claim);
  } catch {
    return;
  }
}
