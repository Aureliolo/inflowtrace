import { StrKey } from '@stellar/stellar-sdk';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { filesIn, freshBuild, root } from '../built.ts';

const dist = join(root, 'dist');
const scratch = join(dist, 'package-test');
const doc = readFileSync(join(root, 'docs', 'guard.md'), 'utf8');
const blocks = [...doc.matchAll(/```(?:ts|js)\n([\s\S]*?)```/gu)].map(([, code = '']) => code);
const [example = '', lookup = '', ownAccount = '', burn = '', attest = ''] = blocks;
const account = StrKey.encodeEd25519PublicKey(Buffer.alloc(32, 1));

function run(source: string, ...args: string[]): string {
  const file = join(scratch, 'example.mts');
  writeFileSync(file, source);
  return execFileSync(process.execPath, [file, ...args], { encoding: 'utf8' }).trim();
}

describe('the guard as a package', () => {
  beforeAll(() => {
    mkdirSync(scratch, { recursive: true });
  });
  afterAll(() => {
    rmSync(scratch, { recursive: true, force: true });
  });

  it('ships a build that matches the source, so a git install needs no build step', () => {
    expect(filesIn(dist, [scratch, join(dist, 'cli')]), 'run npm run build:guard and commit dist').toEqual(
      freshBuild('tsconfig.guard.json'),
    );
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

  it('checks a muxed address on the account the reader passes, as docs/guard.md shows', () => {
    expect(ownAccount).toContain("from 'inflowtrace/guard'");
    const unchecked = 'The recipient account may have no USDC trustline.';
    expect(run(ownAccount, account).split('\n')).toEqual(['safe to burn', unchecked]);
    expect(run(ownAccount.replace("'43'", "'443'"), account).split('\n')).toEqual(['UNKNOWN_CUSTOMER_ID', unchecked]);
    const trusted = ownAccount.replace('issuedCustomerIds:', 'hasTrustline: true, issuedCustomerIds:');
    expect(run(trusted, account)).toBe('safe to burn');
  });

  it('type-checks every block of docs/guard.md as the reader pastes them', () => {
    expect(blocks).toHaveLength(5);
    const pasted = { 'example.mts': example + lookup, 'check.mts': ownAccount + burn, 'attest.mts': attest };
    for (const [name, code] of Object.entries(pasted)) writeFileSync(join(scratch, name), code);
    const config = { extends: '../../tsconfig.json', include: [], files: Object.keys(pasted) };
    writeFileSync(join(scratch, 'tsconfig.json'), JSON.stringify(config));
    const tsc = join(root, 'node_modules', 'typescript', 'bin', 'tsc');
    expect(spawnSync(process.execPath, [tsc, '-p', scratch], { encoding: 'utf8' }).stdout).toBe('');
  }, 120_000);

  it('runs the live lookup pasted under the first block as far as the network', () => {
    const offline = "globalThis.fetch = () => Promise.reject(new Error('offline'));\n";
    expect(() => run(offline + example + lookup)).toThrow(/Error: offline/u);
  });

  it('prints the message and attestation for mint_and_forward once Iris has them', () => {
    const message = { status: 'complete', message: '0xaa', attestation: '0xbb' };
    const iris = `globalThis.fetch = async () => Response.json({ messages: [${JSON.stringify(message)}] });\n`;
    expect(run(iris + attest, '0x01').split('\n')).toEqual(['MESSAGE=aa', 'ATTESTATION=bb']);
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

  it('loads no viem on import, only on the first lookup', () => {
    const seen = new Set<string>();
    const bare: string[] = [];
    const walk = (path: string): void => {
      if (seen.has(path)) return;
      seen.add(path);
      const statics = /^(?:import|export)\s+(?!type\b)(?:[^;'"]*?\sfrom\s+)?'([^']+)'/gmu;
      for (const [, name = ''] of readFileSync(path, 'utf8').matchAll(statics)) {
        if (name.startsWith('.')) walk(join(path, '..', name));
        else bare.push(name);
      }
    };
    walk(join(root, 'src', 'guard', 'index.ts'));
    expect(bare).toContain('@stellar/stellar-sdk/base');
    expect(bare.filter((name) => name.startsWith('viem'))).toEqual([]);
  });

  it('exposes only the guard subpath, so the CLI and web app stay out of reach', () => {
    const source = "import('inflowtrace/guard').then(() => import('inflowtrace')).catch((e) => console.log(e.code));";
    expect(run(source)).toBe('ERR_PACKAGE_PATH_NOT_EXPORTED');
  });
});
