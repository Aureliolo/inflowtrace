import { readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const invariants = readFileSync(new URL('../docs/invariants.md', import.meta.url), 'utf8');

const readme = readFileSync(new URL('../README.md', import.meta.url), 'utf8');
const deployment = readFileSync(new URL('../docs/deployment.md', import.meta.url), 'utf8');

function section(heading: string): string {
  const start = readme.indexOf(`## ${heading}\n`);
  expect(start).toBeGreaterThan(0);
  return readme.slice(start, readme.indexOf('\n## ', start));
}

describe('README wasm verification', () => {
  it('names the exact toolchain that the wasm hash depends on', () => {
    expect(deployment).toMatch(/exactly stellar CLI 30\.0\.1, Rust 1\.99\.1/);
  });
});

describe('README quick start', () => {
  it('opens with the quick path before any long section', () => {
    const at = readme.indexOf('## Three links, two minutes');
    expect(at).toBeGreaterThan(0);
    expect(at).toBeLessThan(readme.indexOf('## How it works'));
    const block = section('Three links, two minutes');
    expect(block).toContain('https://inflowtrace.paradisia.ch');
    expect(section('How to run and test')).toContain('npm run demo');
    expect(block).toContain('https://inflowtrace.paradisia.ch/#sandbox');
    expect(block).not.toContain('settle an unmatched deposit yourself');
  });

  it('runs the guard on a real stranded transfer', () => {
    expect(readme).toContain('npm run guard -- examples/stranded/2026-10-03-base-20.json');
  });

  it('limits the guard claim to an inbound burn plan and links the deployment doc', () => {
    expect(readme).toContain('The guard checks that burn before anything is sent.');
    expect(readme).toContain('[docs/deployment.md](docs/deployment.md)');
  });

  it('keeps the README short and links the long reference', () => {
    expect(readme.length).toBeLessThan(30000);
    for (const doc of ['reference', 'deployment', 'market']) expect(readme).toContain(`docs/${doc}.md`);
  });
});

function sources(folder: string, suffix: string): string[] {
  const root = new URL(`../${folder}/`, import.meta.url);
  return readdirSync(root, { recursive: true, encoding: 'utf8' })
    .filter((path) => path.endsWith(suffix))
    .map((path) => readFileSync(new URL(path.replaceAll('\\', '/'), root), 'utf8'));
}

describe('test names in the invariants', () => {
  it('each name a test that exists', () => {
    const rust = ['contracts/receiver/src', 'contracts/treasury/src']
      .flatMap((folder) => sources(folder, '.rs'))
      .flatMap((text) => [...text.matchAll(/#\[test\]\s*(?:#\[[^\]]*\]\s*)*fn (\w+)/gu)]);
    const typescript = ['src', 'contracts/evm/test']
      .flatMap((folder) => sources(folder, '.test.ts'))
      .flatMap((text) => [...text.matchAll(/(?:\b(?:it|test)|\]\))\(\s*(['"`])(.*?)\1,/gu)]);
    const existing = new Set([...rust.map((m) => m[1]), ...typescript.map((m) => m[2])]);
    const lists = [...invariants.matchAll(/Tests?:((?:,?(?: and in the receiver)? `[^`]+`)+)(?:\.|, which)/gu)];
    expect(lists).toHaveLength([...invariants.matchAll(/Tests?:/gu)].length);
    const named = lists.flatMap((list) => [...(list[1] ?? '').matchAll(/`([^`]+)`/gu)].map((m) => m[1] ?? ''));
    expect(named.filter((name) => !existing.has(name))).toEqual([]);
    const all = ['contracts/receiver/src', 'contracts/treasury/src'].flatMap((folder) => sources(folder, '.rs'));
    expect(all.join('\n')).not.toMatch(/#\[ignore/u);
  });
});

describe('receiver invariants spec', () => {
  it('names who may call the arrival path and how hookData is proven', () => {
    expect(invariants).toMatch(/I7 Proven arrival[^\n]*receive_message/);
  });

  it('rules out an admin and an upgrade path', () => {
    expect(invariants).toMatch(/I8 No admin, no upgrade[^\n]*update_current_contract_wasm/);
    expect(invariants).not.toMatch(/admin included/);
  });
});
