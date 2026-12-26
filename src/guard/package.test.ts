import { StrKey } from '@stellar/stellar-sdk';
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { filesIn, freshBuild, root } from '../built.ts';

const dist = join(root, 'dist');
const scratch = join(dist, 'package-test');
const doc = readFileSync(join(root, 'docs', 'guard.md'), 'utf8');
const example = /## Use the guard in your own sender[\s\S]*?```js\n([\s\S]*?)```/u.exec(doc)?.[1] ?? '';
const ownAccount = /## On the account you already have[\s\S]*?```js\n([\s\S]*?)```/u.exec(doc)?.[1] ?? '';
const withdrawal =
  /## Check a withdrawal[\s\S]*?```js\n([\s\S]*?)```/u.exec(
    readFileSync(join(root, 'docs', 'reference.md'), 'utf8'),
  )?.[1] ?? '';
const recorded = join(root, 'test', 'fixtures', 'withdrawal', 'mainnet.json');
const account = StrKey.encodeEd25519PublicKey(Buffer.alloc(32, 1));
const kraken = 'GA5XIGA5C7QTPTWXQHY6MCJRMTRZDOSHR6EFIBNDQTCQHG262N4GGKTM';

function run(source: string, ...args: string[]): string {
  const file = join(scratch, 'example.mjs');
  writeFileSync(file, source);
  return execFileSync(process.execPath, [file, ...args], { encoding: 'utf8' }).trim();
}

describe('the guard and the memo checks as a package', () => {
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

  it('runs the withdrawal example of docs/reference.md against recorded answers', () => {
    expect(withdrawal).toContain("from 'inflowtrace/memos'");
    const stub = `
import { readFileSync } from 'node:fs';
const { kraken } = JSON.parse(readFileSync(${JSON.stringify(recorded)}, 'utf8'));
globalThis.fetch = async (url) => Response.json(String(url).includes('stellar.expert') ? kraken.listing : kraken.account);
`;
    expect(run(stub + withdrawal, kraken, '7')).toBe('send');
    expect(run(stub + withdrawal, kraken).split('\n')).toEqual([expect.stringMatching(/^MEMO_REQUIRED /u), 'hold']);
  });

  it('checks a refund when imported as inflowtrace/memos, and refuses bad input before any read', () => {
    const source = `
import { checkSendBack } from 'inflowtrace/memos';
globalThis.fetch = async () => new Response('{}', { status: 404 });
const found = await checkSendBack({ account: process.argv[2], hash: 'ab'.repeat(32) }, { network: 'testnet' });
const bad = await checkSendBack({ account: 'G', hash: 'ab' }).catch((error) => error.name);
console.log(found.code, bad);
`;
    expect(run(source, account)).toBe('unread TypeError');
  });

  it('exposes only the guard and memos subpaths, so the CLI and web app stay out of reach', () => {
    const source = "import('inflowtrace/guard').then(() => import('inflowtrace')).catch((e) => console.log(e.code));";
    expect(run(source)).toBe('ERR_PACKAGE_PATH_NOT_EXPORTED');
  });
});
