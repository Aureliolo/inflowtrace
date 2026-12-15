import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { loadDotEnv } from './env.ts';

const KEY = 'INFLOWTRACE_ENV_TEST';
const SET = 'INFLOWTRACE_ENV_TEST_SET';

describe('loadDotEnv', () => {
  afterEach(() => {
    Reflect.deleteProperty(process.env, KEY);
    Reflect.deleteProperty(process.env, SET);
  });

  it('loads variables from the file', () => {
    const file = join(mkdtempSync(join(tmpdir(), 'env-')), '.env');
    writeFileSync(file, `${KEY}=from-file\n`);
    expect(loadDotEnv(file)).toBe(true);
    expect(process.env[KEY]).toBe('from-file');
  });

  it('keeps a variable already set in the shell', () => {
    const file = join(mkdtempSync(join(tmpdir(), 'env-')), '.env');
    writeFileSync(file, `${SET}=from-file\n`);
    process.env[SET] = 'from-shell';
    loadDotEnv(file);
    expect(process.env[SET]).toBe('from-shell');
  });

  it('does nothing when the file is missing', () => {
    expect(loadDotEnv(join(tmpdir(), 'no-such-dir', '.env'))).toBe(false);
  });
});
