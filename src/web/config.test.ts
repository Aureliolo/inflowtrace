import { afterEach, describe, expect, it, vi } from 'vitest';

async function endpoints(hostname: string): Promise<string[]> {
  vi.resetModules();
  vi.stubGlobal('location', { hostname });
  const config = await import('./config.ts');
  return [
    config.TEST_PAYMENT_ENDPOINT,
    config.RELAY_ENDPOINT,
    config.WEBHOOKS_ENDPOINT,
    config.SETTLE_ENDPOINT,
    config.REFUND_LEG_ENDPOINT,
  ];
}

const paths = ['/test-payment', '/relay', '/webhooks', '/settle', '/refund-leg'];

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('server endpoints', () => {
  it.each(['inflowtrace.paradisia.ch', 'inflowtrace.pages.dev'])('go through /api on %s', async (host) => {
    expect(await endpoints(host)).toEqual(paths.map((path) => `/api${path}`));
  });

  it.each(['localhost', '127.0.0.1'])('go to the Worker itself on %s', async (host) => {
    expect(await endpoints(host)).toEqual(paths.map((path) => `https://inflowtrace-relayer.auroso.workers.dev${path}`));
  });
});
