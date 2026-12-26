import { Address, xdr } from '@stellar/stellar-sdk';
import { describe, expect, it, vi } from 'vitest';
import { verify, type Fetch } from './check.ts';
import type { Citation } from './links.ts';

const ID = 'CDU5IUAEQ7MBRGOOK3ZUE7RZTZD6VGYHX2PEEOKN5H6HEM2VUJN2SHX4';

const cited = (refused: boolean, network: Citation['network'] = 'stellar-testnet'): Citation => ({
  network,
  hash: 'ab'.repeat(32),
  refused,
  files: ['docs/deployment.md'],
});

const answering =
  (body: unknown, status = 200): Fetch =>
  () =>
    Promise.resolve(Response.json(body, { status }));

const instance = (hash: string): string =>
  xdr.LedgerEntryData.contractData(
    new xdr.ContractDataEntry({
      ext: xdr.ExtensionPoint.v0(),
      contract: new Address(ID).toScAddress(),
      key: xdr.ScVal.scvLedgerKeyContractInstance(),
      durability: xdr.ContractDataDurability.persistent,
      val: xdr.ScVal.scvContractInstance(
        new xdr.ScContractInstance({
          executable: xdr.ContractExecutable.contractExecutableWasm(Buffer.from(hash, 'hex')),
          storage: null,
        }),
      ),
    }),
  ).toXdr('base64');

describe('npm run verify', () => {
  it('passes a success that succeeded and a refusal that failed', async () => {
    expect((await verify([cited(false)], [], answering({ successful: true }))).code).toBe(0);
    expect((await verify([cited(true)], [], answering({ successful: false }))).code).toBe(0);
  });

  it('fails a cited success that failed', async () => {
    const { code, out } = await verify([cited(false)], [], answering({ successful: false }));
    expect(code).toBe(1);
    expect(out).toContain('FAIL    stellar-testnet  abababab');
    expect(out).toMatch(/\n0 of 1 confirmed on chain$/u);
  });

  it('fails a refused attack that succeeded, on an EVM chain too', async () => {
    const answer = answering({ result: { status: '0x1' } });
    const { code, out } = await verify([cited(true, 'base-sepolia')], [], answer);
    expect(code).toBe(1);
    expect(out).toContain('shown as refused, but it succeeded');
  });

  it('fails a transaction no node has', async () => {
    const { out } = await verify([cited(false)], [], answering({}, 404));
    expect(out).toContain('not found on chain');
  });

  it('says what each pass proved', async () => {
    expect((await verify([cited(false)], [], answering({ successful: true }))).out).toContain(': succeeded\n');
    expect((await verify([cited(true)], [], answering({ successful: false }))).out).toContain(': refused, as shown\n');
  });

  it('claims no more than the nodes asked for an EVM transaction', async () => {
    const { out } = await verify([cited(false, 'op-sepolia')], [], answering({ result: null }));
    expect(out).toContain('no node we asked has it');
    expect(out).not.toContain('not found on chain');
  });

  it('fails a link it does not understand and names its address', async () => {
    const url = 'https://www.etherscan.io/tx/0x12';
    const link: Citation = { network: 'unknown', hash: url, refused: false, files: ['README.md'] };
    const { code, out } = await verify([link], [], answering({ successful: true }));
    expect(code).toBe(1);
    expect(out).toContain(`FAIL    ${url}  README.md: link not understood`);
  });

  it('says each line as its check settles', async () => {
    const said: string[] = [];
    let release = (): void => undefined;
    const held = new Promise<void>((resolve) => (release = resolve));
    const fetchFn: Fetch = async (url) => {
      if (url.includes('horizon.stellar.org')) await held;
      return Response.json({ successful: true });
    };
    const running = verify([cited(false, 'stellar-public'), cited(false)], [], fetchFn, (line) => said.push(line));
    await vi.waitFor(() => {
      expect(said).toEqual([expect.stringContaining('stellar-testnet')]);
    });
    release();
    const { out } = await running;
    expect(said.slice(1)).toEqual([expect.stringContaining('stellar-public'), out.split('\n').at(-1)]);
  });

  it('calls an unanswered node unread and not failed', async () => {
    const silent: Fetch = () => Promise.reject(new Error('fetch failed'));
    const { code, out } = await verify([cited(false), cited(false, 'ethereum-sepolia')], [], silent);
    expect(code).toBe(1);
    expect(out).not.toContain('FAIL');
    expect(out).toMatch(/\n0 of 2 confirmed on chain, 2 unread$/u);
  });

  it('compares the wasm hash of a contract with the recorded one', async () => {
    const onChain = '11'.repeat(32);
    const answer = answering({ result: { entries: [{ key: '', xdr: instance(onChain) }], latestLedger: 1 } });
    const target = { label: 'current treasury', id: ID, wasmHash: onChain };
    expect((await verify([], [target], answer)).code).toBe(0);
    const { code, out } = await verify([], [{ ...target, wasmHash: '22'.repeat(32) }], answer);
    expect(code).toBe(1);
    expect(out).toContain(`its wasm hash is ${onChain}`);
  });
});
