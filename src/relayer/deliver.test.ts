import { readFileSync } from 'node:fs';
import { Account, Keypair, Networks, xdr, type rpc } from '@stellar/stellar-sdk';
import { describe, expect, it, vi } from 'vitest';
import { deliver, type ReceiveClient } from './deliver.ts';
import { createReceiveClient } from './stellar.ts';

const fixture = JSON.parse(readFileSync(new URL('../../test/fixtures/arrival-tx.json', import.meta.url), 'utf8')) as {
  hash: string;
  receiver: string;
  contractEventsXdr: string[][];
};
const events = fixture.contractEventsXdr.flat().map((e) => xdr.ContractEvent.fromXdr(e, 'base64'));
const bytes = new Uint8Array([1, 2, 3]);

describe('deliver', () => {
  it('returns the hash and the decoded arrival on success', async () => {
    const client: ReceiveClient = { receive: () => Promise.resolve({ hash: fixture.hash, events }) };
    const result = await deliver(client, bytes, bytes);
    expect(result).toMatchObject({
      status: 'delivered',
      hash: fixture.hash,
      arrival: { amount: 10_000_000n, toMuxedId: 43n },
    });
  });

  it('still reports delivered when no arrival event can be read', async () => {
    const result = await deliver({ receive: () => Promise.resolve({ hash: 'h', events: [] }) }, bytes, bytes);
    expect(result).toEqual({ status: 'delivered', hash: 'h' });
  });

  it('treats NonceAlreadyUsed as already delivered', async () => {
    const client: ReceiveClient = { receive: () => Promise.reject(new Error('HostError: Error(Contract, #6908)')) };
    await expect(deliver(client, bytes, bytes)).resolves.toEqual({ status: 'already-delivered' });
  });

  it('treats any other error as a failure', async () => {
    const client: ReceiveClient = { receive: () => Promise.reject(new Error('HostError: Error(Contract, #6906)')) };
    await expect(deliver(client, bytes, bytes)).resolves.toEqual({
      status: 'failed',
      error: 'HostError: Error(Contract, #6906)',
    });
  });

  it('submits once per call, so a second run on the same burn moves nothing', async () => {
    const receive = vi
      .fn()
      .mockResolvedValueOnce({ hash: 'h', events })
      .mockRejectedValueOnce(new Error('Error(Contract, #6908)'));
    const client = { receive } as ReceiveClient;
    expect((await deliver(client, bytes, bytes)).status).toBe('delivered');
    expect((await deliver(client, bytes, bytes)).status).toBe('already-delivered');
  });
});

describe('createReceiveClient', () => {
  const signer = Keypair.random();
  const fakeServer = (prepareError?: Error) => {
    const sent: unknown[] = [];
    const server = {
      getAccount: () => Promise.resolve(new Account(signer.publicKey(), '1')),
      prepareTransaction: (tx: unknown) => (prepareError ? Promise.reject(prepareError) : Promise.resolve(tx)),
      sendTransaction: (tx: unknown) => {
        sent.push(tx);
        return Promise.resolve({ status: 'PENDING', hash: 'abc' });
      },
      pollTransaction: () => Promise.resolve({ status: 'SUCCESS', events: { contractEventsXdr: [events] } }),
    };
    return { server: server as unknown as rpc.Server, sent };
  };

  it('signs and sends one receive call and returns the events', async () => {
    const { server, sent } = fakeServer();
    const client = createReceiveClient({
      server,
      receiver: fixture.receiver,
      signer,
      networkPassphrase: Networks.TESTNET,
    });
    const result = await client.receive(bytes, bytes);
    expect(result).toEqual({ hash: 'abc', events });
    expect(sent).toHaveLength(1);
    const tx = sent[0] as { toXdr(): string; signatures: unknown[] };
    expect(tx.toXdr()).toContain('cmVjZWl2ZQ');
    expect(tx.signatures).toHaveLength(1);
  });

  it('lets a simulation error reach deliver as already delivered', async () => {
    const { server, sent } = fakeServer(new Error('simulation failed: HostError: Error(Contract, #6908)'));
    const client = createReceiveClient({
      server,
      receiver: fixture.receiver,
      signer,
      networkPassphrase: Networks.TESTNET,
    });
    await expect(deliver(client, bytes, bytes)).resolves.toEqual({ status: 'already-delivered' });
    expect(sent).toHaveLength(0);
  });
});
