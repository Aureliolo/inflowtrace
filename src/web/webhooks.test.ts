import { describe, expect, it } from 'vitest';
import type { Delivery } from '../worker/send-lock.ts';
import { deliveriesHtml, readDeliveries } from './webhooks.ts';

const delivery = (over: Partial<Delivery> = {}): Delivery => ({
  id: 'deposit.credited:aa',
  type: 'deposit.credited',
  at: 1_797_333_998,
  valid: true,
  body: '{"id":"deposit.credited:aa","data":{"amount":"1.20"}}',
  ...over,
});

describe('the webhook deliveries on the Sandbox page', () => {
  it('shows the event, the time and a valid signature, with the payload behind Details', () => {
    const html = deliveriesHtml([delivery()]);
    expect(html).toContain('deposit.credited');
    expect(html).toContain('Signature valid');
    expect(html).toContain('UTC');
    expect(html).toMatch(
      /<details class="dt" id="delivery-[^"]+"><summary>.*Details<\/summary><pre>[\s\S]*&quot;amount&quot;: &quot;1.20&quot;/,
    );
  });

  it('marks an invalid signature', () => {
    expect(deliveriesHtml([delivery({ valid: false })])).toContain('Signature invalid');
  });

  it('escapes whatever a sender put in the body, the id and the type', () => {
    const html = deliveriesHtml([delivery({ id: '<img src=x>', type: '<b>', body: '<script>alert(1)</script>' })]);
    expect(html).not.toContain('<script>');
    expect(html).not.toContain('<img');
    expect(html).not.toContain('<b>');
  });

  it('says so when nothing has arrived yet, without implying that only the Worker posts', () => {
    expect(deliveriesHtml([])).toContain('No deliveries yet. The Worker also sends');
  });

  it('warns above the list that anyone can post with the public test secret', () => {
    const html = deliveriesHtml([delivery()]);
    const warning = html.indexOf('The test signing secret is public, so anyone can post an event here');
    expect(warning).toBeGreaterThan(-1);
    expect(warning).toBeLessThan(html.indexOf('class="hist"'));
    expect(html).toContain('means only that it was signed with that secret.');
  });

  it('reads the list and gives undefined when the Worker cannot be reached or refuses', async () => {
    expect(
      await readDeliveries(() => Promise.resolve(Response.json([delivery()])), 'https://w.example/webhooks'),
    ).toEqual([delivery()]);
    expect(
      await readDeliveries(() => Promise.resolve(new Response('', { status: 429 })), 'https://w.example/webhooks'),
    ).toBeUndefined();
    expect(
      await readDeliveries(() => Promise.reject(new Error('offline')), 'https://w.example/webhooks'),
    ).toBeUndefined();
  });
});
