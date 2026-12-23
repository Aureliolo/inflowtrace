import { createHmac } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { signPayload, TOLERANCE_SECONDS, verifySignature } from './sign.ts';

const secret = 'whsec_test';
const body = '{"id":"evt_1","type":"deposit.credited"}';
const now = 1_800_000_000;
const mac = (t: number, text: string, key = secret): string =>
  createHmac('sha256', key)
    .update(`${String(t)}.${text}`)
    .digest('hex');

describe('signing a webhook', () => {
  it('signs the timestamp and the raw body as t=<seconds>,v1=<hex>', async () => {
    expect(await signPayload(secret, body, now)).toBe(`t=${String(now)},v1=${mac(now, body)}`);
  });
});

describe('verifying a webhook', () => {
  it('accepts a header it signed', async () => {
    expect(await verifySignature(secret, body, await signPayload(secret, body, now), now)).toBe(true);
  });

  it('refuses a changed body', async () => {
    expect(await verifySignature(secret, `${body} `, await signPayload(secret, body, now), now)).toBe(false);
  });

  it('refuses another secret', async () => {
    expect(await verifySignature('whsec_other', body, await signPayload(secret, body, now), now)).toBe(false);
  });

  it('refuses a timestamp outside the tolerance and accepts one on its edge', async () => {
    const header = await signPayload(secret, body, now);
    expect(await verifySignature(secret, body, header, now + TOLERANCE_SECONDS)).toBe(true);
    expect(await verifySignature(secret, body, header, now + TOLERANCE_SECONDS + 1)).toBe(false);
    expect(await verifySignature(secret, body, header, now - TOLERANCE_SECONDS - 1)).toBe(false);
  });

  it('takes a tolerance of its own', async () => {
    expect(await verifySignature(secret, body, await signPayload(secret, body, now), now + 60, 30)).toBe(false);
  });

  it('refuses a header that moves the timestamp but keeps the old signature', async () => {
    expect(await verifySignature(secret, body, `t=${String(now + 1)},v1=${mac(now, body)}`, now)).toBe(false);
  });

  it('accepts any one of several v1 signatures, as during a secret rotation', async () => {
    expect(
      await verifySignature(secret, body, `t=${String(now)},v1=${mac(now, body, 'old')},v1=${mac(now, body)}`, now),
    ).toBe(true);
  });

  it.each([
    '',
    'garbage',
    `t=${String(now)}`,
    `v1=${mac(now, body)}`,
    `t=abc,v1=${mac(now, body)}`,
    `t=${String(now)},v1=zz`,
    `t=${String(now)},v1=${mac(now, body).toUpperCase()}`,
  ])('refuses the malformed header %j', async (header) => {
    expect(await verifySignature(secret, body, header, now)).toBe(false);
  });
});
