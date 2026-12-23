import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  AttestationTimeout,
  checkAttestation,
  checkAttestationsTo,
  waitForAttestation,
  type Clock,
  type FetchResponse,
} from './attestation.ts';

const reply = (status: number, body: unknown = {}): FetchResponse => ({
  status,
  ok: status >= 200 && status < 300,
  json: () => Promise.resolve(body),
});
const pending = reply(200, { messages: [{ status: 'pending_confirmations', message: '0x', attestation: 'PENDING' }] });
const complete = reply(200, { messages: [{ status: 'complete', message: '0xaa', attestation: '0xbb' }] });

function setup(responses: FetchResponse[]) {
  let time = 0;
  const urls: string[] = [];
  const clock: Clock = {
    now: () => time,
    sleep: (ms) => {
      time += ms;
      return Promise.resolve();
    },
  };
  const fetchFn = (url: string) => {
    urls.push(url);
    return Promise.resolve(responses[Math.min(urls.length - 1, responses.length - 1)] ?? pending);
  };
  return { clock, fetchFn, urls, elapsed: () => time };
}

describe('checkAttestation', () => {
  it('looks once and says undefined while the burn is unknown or pending', async () => {
    await expect(checkAttestation(setup([reply(404)]).fetchFn, 0, '0xtx')).resolves.toBeUndefined();
    await expect(checkAttestation(setup([pending]).fetchFn, 0, '0xtx')).resolves.toBeUndefined();
  });
  it('returns the attestation once complete and fails on a server error', async () => {
    await expect(checkAttestation(setup([complete]).fetchFn, 0, '0xtx')).resolves.toEqual({
      message: '0xaa',
      attestation: '0xbb',
    });
    await expect(checkAttestation(setup([reply(500)]).fetchFn, 0, '0xtx')).rejects.toThrow('500');
  });
});

describe('checkAttestationsTo', () => {
  const RECEIVER = `0x${'ab'.repeat(32)}`;
  const fixture = JSON.parse(
    readFileSync(new URL('../../test/fixtures/iris-stellar-burn.json', import.meta.url), 'utf8'),
  ) as { messages: { message: string }[] };
  const realHeader = Buffer.from(fixture.messages[0]?.message.slice(2) ?? '', 'hex').subarray(0, 148);
  const raw = (domain: number, caller: string, recipient: string, burn = true): string => {
    const bytes = Buffer.alloc(300);
    if (burn) realHeader.copy(bytes);
    bytes.writeUInt32BE(domain, 8);
    Buffer.from(caller.slice(2), 'hex').copy(bytes, 108);
    Buffer.from(recipient.slice(2), 'hex').copy(bytes, 184);
    return `0x${bytes.toString('hex')}`;
  };
  const message = (
    destinationDomain: string,
    status: string,
    tag: string,
    mintRecipient = RECEIVER,
    destinationCaller = RECEIVER,
    burn = true,
  ) => ({
    status,
    message: raw(Number(destinationDomain), destinationCaller, mintRecipient, burn),
    attestation: tag,
    decodedMessage: { destinationDomain, destinationCaller: null, decodedMessageBody: { mintRecipient: null } },
  });
  const body = (...messages: unknown[]) => reply(200, { messages });

  it('skips a message bound elsewhere, even when it comes first', async () => {
    const got = await checkAttestationsTo(
      setup([body(message('3', 'complete', '0xaa'), message('27', 'complete', '0xbb'))]).fetchFn,
      0,
      '0xtx',
      27,
      RECEIVER,
    );
    expect(got?.attestations.map((item) => item.attestation)).toEqual(['0xbb']);
  });
  it('ignores a message to another recipient or caller, so a mixed transaction still settles', async () => {
    const other = `0x${'cd'.repeat(32)}`;
    const zero = `0x${'00'.repeat(32)}`;
    const got = await checkAttestationsTo(
      setup([
        body(
          message('27', 'complete', '0xaa'),
          message('27', 'complete', '0xbb', other),
          message('27', 'complete', '0xcc', RECEIVER, other),
          message('27', 'complete', '0xdd', RECEIVER, zero),
        ),
      ]).fetchFn,
      0,
      '0xtx',
      27,
      RECEIVER.toUpperCase().replace('0X', '0x'),
    );
    expect(got?.attestations.map((item) => item.attestation)).toEqual(['0xaa', '0xdd']);
  });
  it('takes the real Iris answer for a Stellar burn, where every decoded address is null', async () => {
    const answer = JSON.parse(
      readFileSync(new URL('../../test/fixtures/iris-stellar-burn.json', import.meta.url), 'utf8'),
    ) as unknown;
    const receiver = '0x41afd8ffdac538686708b0890aebed13bf3caf947163c19147288148130c1e99';
    const got = await checkAttestationsTo(setup([reply(200, answer)]).fetchFn, 0, '0xtx', 27, receiver);
    expect(got?.attestations).toHaveLength(1);
    await expect(
      checkAttestationsTo(setup([reply(200, answer)]).fetchFn, 0, '0xtx', 27, RECEIVER),
    ).resolves.toBeUndefined();
  });
  it('returns every message to the destination', async () => {
    const got = await checkAttestationsTo(
      setup([body(message('27', 'complete', '0xaa'), message('27', 'complete', '0xbb'))]).fetchFn,
      0,
      '0xtx',
      27,
      RECEIVER,
    );
    expect(got?.attestations).toHaveLength(2);
  });
  // The shape Iris sends for a message not attested yet, read live: no message bytes at all.
  const unattested = {
    attestation: 'PENDING',
    message: null,
    eventNonce: '0x5b9c',
    cctpVersion: 2,
    status: 'pending_confirmations',
    decodedMessage: null,
    delayReason: null,
  };
  it('waits while another message of the transaction is not attested, since Iris sends it with message null', async () => {
    const answerWith = (...extra: unknown[]) => setup([body(message('27', 'complete', '0xaa'), ...extra)]).fetchFn;
    await expect(checkAttestationsTo(answerWith(unattested), 0, '0xtx', 27, RECEIVER)).resolves.toBeUndefined();
    await expect(checkAttestationsTo(answerWith(), 0, '0xtx', 27, RECEIVER)).resolves.toMatchObject({
      attestations: [{ attestation: '0xaa' }],
    });
  });
  it('takes a message that names our receiver but is not a USDC burn as refused, never as ours', async () => {
    const got = await checkAttestationsTo(
      setup([body(message('27', 'complete', '0xaa'), message('27', 'complete', '0xbb', RECEIVER, RECEIVER, false))])
        .fetchFn,
      0,
      '0xtx',
      27,
      RECEIVER,
    );
    expect(got).toEqual({ attestations: [{ message: expect.any(String) as string, attestation: '0xaa' }], refused: 1 });
    const only = await checkAttestationsTo(
      setup([body(message('27', 'complete', '0xbb', RECEIVER, RECEIVER, false))]).fetchFn,
      0,
      '0xtx',
      27,
      RECEIVER,
    );
    expect(only).toEqual({ attestations: [], refused: 1 });
  });
  it('waits while any message to the destination is pending, or none is found', async () => {
    await expect(
      checkAttestationsTo(
        setup([body(message('27', 'complete', '0xaa'), message('27', 'pending_confirmations', '0xbb'))]).fetchFn,
        0,
        '0xtx',
        27,
        RECEIVER,
      ),
    ).resolves.toBeUndefined();
    await expect(
      checkAttestationsTo(setup([body(message('3', 'complete', '0xaa'))]).fetchFn, 0, '0xtx', 27, RECEIVER),
    ).resolves.toBeUndefined();
    await expect(checkAttestationsTo(setup([reply(404)]).fetchFn, 0, '0xtx', 27, RECEIVER)).resolves.toBeUndefined();
    await expect(checkAttestationsTo(setup([reply(500)]).fetchFn, 0, '0xtx', 27, RECEIVER)).rejects.toThrow('500');
  });
});

describe('waitForAttestation', () => {
  it('keeps polling through 404 and pending until complete', async () => {
    const s = setup([reply(404), pending, complete]);
    await expect(
      waitForAttestation(s.fetchFn, 0, '0xtx', { intervalMs: 10, timeoutMs: 1000, clock: s.clock }),
    ).resolves.toEqual({ message: '0xaa', attestation: '0xbb' });
    expect(s.urls).toHaveLength(3);
    expect(s.urls[0]).toBe('https://iris-api-sandbox.circle.com/v2/messages/0?transactionHash=0xtx');
    expect(s.elapsed()).toBe(20);
  });

  it('times out with a typed error when it never completes', async () => {
    const s = setup([pending]);
    await expect(
      waitForAttestation(s.fetchFn, 6, '0xtx', { intervalMs: 10, timeoutMs: 35, clock: s.clock }),
    ).rejects.toBeInstanceOf(AttestationTimeout);
    expect(s.elapsed()).toBeLessThanOrEqual(35);
  });

  it('times out when the burn is never indexed', async () => {
    const s = setup([reply(404)]);
    await expect(
      waitForAttestation(s.fetchFn, 0, '0xtx', { intervalMs: 10, timeoutMs: 30, clock: s.clock }),
    ).rejects.toBeInstanceOf(AttestationTimeout);
  });

  it('fails fast on a server error', async () => {
    const s = setup([reply(500)]);
    await expect(
      waitForAttestation(s.fetchFn, 0, '0xtx', { intervalMs: 10, timeoutMs: 1000, clock: s.clock }),
    ).rejects.toThrow('500');
    expect(s.urls).toHaveLength(1);
  });
});
