import { readFileSync, readdirSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const webDir = new URL('./', import.meta.url);
const sources = readdirSync(webDir).filter((name) => name.endsWith('.ts') && !name.endsWith('.test.ts'));
const LITERAL = /'(?:[^'\\\n]|\\.)*'|`(?:[^`\\]|\\.)*`/g;

describe('wallet name in user-facing copy', () => {
  it('never says Freighter in web copy without Varial beside it', () => {
    const offenders = sources.flatMap((name) =>
      (readFileSync(new URL(name, webDir), 'utf8').match(LITERAL) ?? [])
        .filter((text) => /\bFreighter\b/.test(text) && !text.includes('Varial'))
        .map((text) => `${name}: ${text}`),
    );
    expect(offenders).toEqual([]);
  });

  it.each(['README.md', 'docs/reference.md'])('says formerly Freighter at the first mention in %s', (name) => {
    const prose = readFileSync(new URL(`../../${name}`, import.meta.url), 'utf8').replace(/`[^`\n]*`/g, '');
    const first = prose.search(/\bFreighter\b/);
    expect(prose.slice(first - 'Varial (formerly '.length, first)).toMatch(/Varial[ ,] ?\(?formerly $/);
  });
});
