import { mkdtempSync, readdirSync, readFileSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { FileBusyError, withFileLock, writeFileAtomic } from './atomic-write.ts';

describe('writeFileAtomic', () => {
  it('replaces the file whole, makes the folder and leaves no part file behind', () => {
    const dir = mkdtempSync(join(tmpdir(), 'atomic-'));
    const target = join(dir, 'deep', 'state.json');
    writeFileAtomic(target, 'one');
    writeFileSync(join(dir, 'deep', 'state.json.part'), 'stale half');
    writeFileAtomic(target, 'two');
    expect(readFileSync(target, 'utf8')).toBe('two');
    expect(readdirSync(join(dir, 'deep'))).toEqual(['state.json']);
  });
});

describe('withFileLock', () => {
  const fresh = () => {
    const dir = mkdtempSync(join(tmpdir(), 'lock-'));
    return { dir, target: join(dir, 'approvals.json') };
  };

  it('holds the lock while it runs and leaves nothing behind', () => {
    const { dir, target } = fresh();
    expect(withFileLock(target, () => readdirSync(dir))).toEqual(['approvals.json.lock']);
    expect(readdirSync(dir)).toEqual([]);
  });

  it('runs nothing while another run holds the lock, and says so', () => {
    const { dir, target } = fresh();
    writeFileSync(`${target}.lock`, 'other');
    let ran = false;
    expect(() => {
      withFileLock(
        target,
        () => {
          ran = true;
        },
        100,
      );
    }).toThrow(FileBusyError);
    expect(ran).toBe(false);
    expect(readdirSync(dir)).toEqual(['approvals.json.lock']);
  });

  it('takes over a stale lock', () => {
    const { dir, target } = fresh();
    writeFileSync(`${target}.lock`, 'crashed');
    const old = new Date(Date.now() - 60_000);
    utimesSync(`${target}.lock`, old, old);
    expect(withFileLock(target, () => 'ran', 1000)).toBe('ran');
    expect(readdirSync(dir)).toEqual([]);
  });
});
