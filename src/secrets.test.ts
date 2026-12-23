import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const root = fileURLToPath(new URL('..', import.meta.url));
const SEED = /\bS[A-Z2-7]{55}\b/;
const SECRET_NAME = /secret|private|seed|mnemonic/i;

const walk = (dir: string): string[] =>
  readdirSync(join(root, dir), { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? walk(join(dir, e.name)) : [join(dir, e.name)],
  );
const read = (file: string): string => readFileSync(join(root, file), 'utf8');

function secretFields(value: unknown, path = ''): string[] {
  if (typeof value !== 'object' || value === null) return [];
  return Object.entries(value).flatMap(([key, inner]) => [
    ...(SECRET_NAME.test(key) ? [`${path}/${key}`] : []),
    ...secretFields(inner, `${path}/${key}`),
  ]);
}

const json = [...walk('data'), ...walk('test/fixtures'), ...walk('examples')].filter((f) => f.endsWith('.json'));
const webSources = walk('src/web').filter((f) => f.endsWith('.ts') && !f.endsWith('.test.ts'));

describe('the repository holds no private key', () => {
  it.each(json)('%s has no secret field and no Stellar secret seed', (file) => {
    const text = read(file);
    expect(secretFields(JSON.parse(text) as unknown)).toEqual([]);
    expect(text).not.toMatch(SEED);
  });

  it('keeps the browser bundle input free of secret data', () => {
    const imported = webSources.flatMap((file) =>
      [...read(file).matchAll(/from '([^']+\.json[^']*)'/g)].map(([, spec]) => ({ file, spec: spec ?? '' })),
    );
    expect(imported.length).toBeGreaterThan(0);
    for (const { file, spec } of imported) {
      const text = readFileSync(join(root, dirname(file), spec.replace(/\?.*$/, '')), 'utf8');
      expect(secretFields(JSON.parse(text) as unknown), spec).toEqual([]);
      expect(text, spec).not.toMatch(SEED);
    }
    for (const file of webSources) expect(read(file), file).not.toMatch(/TEST_MODE_\w*SECRET|Keypair\.fromSecret/);
  });
});
