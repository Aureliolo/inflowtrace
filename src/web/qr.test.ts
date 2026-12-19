import { expect, it } from 'vitest';
import { qrHtml } from './qr.ts';

it('draws the payment link as an SVG with a label and no script', () => {
  const html = qrHtml('web+stellar:pay?destination=W&amount=1', 'QR code for the Stellar payment');
  expect(html).toContain('role="img" aria-label="QR code for the Stellar payment"');
  expect(html).toContain('<svg');
  expect(html).not.toContain('<script');
});

it('draws a different code for a different link', () => {
  expect(qrHtml('a', 'x')).not.toBe(qrHtml('b', 'x'));
});
