import { readFileSync } from 'node:fs';
import { xdr } from '@stellar/stellar-sdk';
import { vi } from 'vitest';
import type { Deployments } from '../deploy/record.ts';
import type { Live } from './live.ts';

const fixture = JSON.parse(readFileSync(new URL('../../test/fixtures/arrival-tx.json', import.meta.url), 'utf8')) as {
  hash: string;
  contractEventsXdr: string[][];
};

const RECEIVER = 'CC2C5QDACCF6QQE5NFFUHTPU4HSG4ELXEAXKQXHILY55BIPJ5OPCTDVW';
const TREASURY = 'CDHYX4EQACINBOFBWWHE723RY6XKXGTRNIOQGQZQKR4I4FFRKOG2JVJ7';
export const ARRIVAL_HASH = fixture.hash;
export const ARRIVAL_EVENTS = fixture.contractEventsXdr.flat();

const APPROVER = 'GBTBUHPSMZ4XN5RJDKJWFPNHS3KFEVGCG3FUOUYWTG5QVYS5Q5GIVAH3';

const contract = (id: string) => ({ id, wasmHash: 'aa', uploadTx: 'bb', deployTx: 'cc' });
export const DEPLOYMENTS: Deployments = {
  network: 'testnet',
  deployedAt: '2026-12-15T00:00:00.000Z',
  deployer: 'GBP5TNABPM56T6YJ4JMH4VDNC4GYE2PUGPWDOVQS4GIFFFNZVWD4ACPY',
  usdc: 'CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA',
  transmitter: 'CBJ6MTCKKZG73PMDZCJMSFRD7DQEMI4FKDH7CGDSV4W6FHCRBCQAVVJY',
  treasury: contract(TREASURY),
  receiver: contract(RECEIVER),
};

export function fakeLive(overrides: Partial<Live> = {}): Live {
  let burns = 0;
  return {
    deployments: () => DEPLOYMENTS,
    sender: () => '0x9ef2513068b57e791e193d9bb176216ca7182fc6',
    sendBurn: vi.fn(() => Promise.resolve(`0x${String((burns += 1)).repeat(64)}` as const)),
    attest: vi.fn(() => Promise.resolve({ message: '0x0102', attestation: '0x03' })),
    receiveClient: () => ({
      receive: vi.fn(() =>
        Promise.resolve({
          hash: ARRIVAL_HASH,
          events: ARRIVAL_EVENTS.map((e) => xdr.ContractEvent.fromXdr(e, 'base64')),
        }),
      ),
    }),
    depositSweeps: () => undefined,
    attestOnce: vi.fn(() =>
      Promise.resolve({ attestations: [{ message: '0x0102', attestation: '0x03' }], refused: 0 }),
    ),
    fastFeeBps: vi.fn(() => Promise.resolve(1.3)),
    burnReader: () => ({ head: () => Promise.resolve(0n), burns: () => Promise.resolve([]) }),
    preflight: () => APPROVER,
    creditClient: () => ({ settleCredit: vi.fn(() => Promise.resolve({ hash: 'c'.repeat(64), settled: true })) }),
    payClient: () => ({ pay: vi.fn(() => Promise.resolve('f'.repeat(64))) }),
    releaseClient: () => ({
      releasePaid: vi.fn(() => Promise.resolve('d'.repeat(64))),
      releasePaidBatch: vi.fn(() => Promise.resolve('9'.repeat(64))),
      releaseUnrecorded: vi.fn(() => Promise.resolve({ hash: 'e'.repeat(64), settled: true })),
    }),
    refundClient: () => ({
      settle: vi.fn(() => Promise.resolve('success' as const)),
      settleRefund: vi.fn(() => Promise.resolve({ hash: 'b'.repeat(64), settled: true })),
      attest: vi.fn(() => Promise.resolve({ message: '0x0102', attestation: '0x03' })),
      received: vi.fn(() => Promise.resolve(false)),
      receive: vi.fn(() => Promise.resolve(`0x${'e'.repeat(64)}`)),
    }),
    ...overrides,
  };
}
