import { readFileSync } from 'node:fs';
import ts from 'typescript';
import { describe, expect, it, vi } from 'vitest';
import { onRequest } from '../../pages/functions/api/[[path]].ts';
import deployments from '../../data/deployments.json' with { type: 'json' };
import { parseDeployments } from '../deploy/record.ts';
import { fetchPublic } from './relayer.ts';
import { WORKER_PATHS } from './routes.ts';

const SITE = 'https://inflowtrace.paradisia.ch';
const OLD_SITE = 'https://inflowtrace.pages.dev';
const EDGE_IP = '203.0.113.7';
const SPOOFS = {
  'x-forwarded-for': '198.51.100.1',
  'x-real-ip': '198.51.100.2',
  'true-client-ip': '198.51.100.3',
  forwarded: 'for=198.51.100.4',
};

const worker = () => {
  const keys: string[] = [];
  const limit = ({ key }: { key: string }) => {
    keys.push(key);
    return Promise.resolve({ success: false });
  };
  const bindings = {
    SEND_GATE: {} as never,
    TEST_PAYMENT_LIMIT: { limit },
    REFUND_LEG_LIMIT: { limit },
    SETTLE_LIMIT: { limit },
  };
  const fetch = (request: Request) =>
    fetchPublic(
      request,
      { EVM_PRIVATE_KEY: '', STELLAR_SECRET_KEY: '' },
      bindings,
      parseDeployments(JSON.stringify(deployments)),
    );
  return { keys, fetch };
};

describe('the site /api function', () => {
  it('passes method, path, query, headers, body and status through', async () => {
    const seen: Request[] = [];
    const answer = new Response('later', { status: 429, headers: { 'retry-after': '60' } });
    const fetch = vi.fn((request: Request) => {
      seen.push(request);
      return Promise.resolve(answer);
    });
    const response = await onRequest({
      request: new Request(`${SITE}/api/relay?chain=base-sepolia&tx=0x1`, {
        method: 'POST',
        body: '{"a":1}',
        headers: { origin: SITE, 'cf-connecting-ip': EDGE_IP },
      }),
      env: { RELAYER: { fetch } },
    });
    expect(response).toBe(answer);
    expect(seen[0]?.method).toBe('POST');
    expect(seen[0]?.url).toBe(`${SITE}/relay?chain=base-sepolia&tx=0x1`);
    expect(seen[0]?.headers.get('origin')).toBe(SITE);
    expect(seen[0]?.headers.get('cf-connecting-ip')).toBe(EDGE_IP);
    expect(await seen[0]?.text()).toBe('{"a":1}');
  });

  it('is bound to the Worker under the name it calls', () => {
    const config = (path: string): unknown =>
      ts.parseConfigFileTextToJson(path, readFileSync(new URL(path, import.meta.url), 'utf8')).config;
    const worker = config('../../wrangler.jsonc') as { name: string };
    expect(config('../../pages/wrangler.jsonc')).toMatchObject({
      services: [{ binding: 'RELAYER', service: worker.name }],
    });
  });

  it('serves every Worker route and refuses any other path', async () => {
    const fetch = vi.fn(() => Promise.resolve(new Response('ok')));
    const ask = (path: string) => onRequest({ request: new Request(SITE + path), env: { RELAYER: { fetch } } });
    for (const path of WORKER_PATHS) expect((await ask(`/api${path}`)).status).toBe(200);
    expect(fetch).toHaveBeenCalledTimes(WORKER_PATHS.length);
    for (const path of ['/api', '/api/', '/api/admin', '/api/relay/more', '/api/../desk.png'])
      expect((await ask(path)).status).toBe(404);
    expect(fetch).toHaveBeenCalledTimes(WORKER_PATHS.length);
  });

  it('limits a visitor by the address Cloudflare sets, directly and through the function', async () => {
    const { keys, fetch } = worker();
    const headers = { ...SPOOFS, origin: SITE, 'cf-connecting-ip': EDGE_IP };
    await fetch(new Request(`https://relayer.example/webhooks`, { headers }));
    await onRequest({ request: new Request(`${SITE}/api/webhooks`, { headers }), env: { RELAYER: { fetch } } });
    expect(keys).toEqual([`hooks:${EDGE_IP}`, `hooks:${EDGE_IP}`]);
  });
});

describe('the Worker origins', () => {
  const ask = (origin: string) =>
    worker().fetch(new Request('https://relayer.example/webhooks', { headers: { origin } }));

  it.each([SITE, OLD_SITE])('accepts %s and names it back', async (origin) => {
    const response = await ask(origin);
    expect(response.status).toBe(429);
    expect(response.headers.get('access-control-allow-origin')).toBe(origin);
    expect(response.headers.get('vary')).toBe('Origin');
  });

  it('refuses a third origin without a wildcard', async () => {
    const response = await ask('https://evil.example');
    expect(response.status).toBe(403);
    expect(response.headers.get('access-control-allow-origin')).toBe(SITE);
    expect(response.headers.get('vary')).toBe('Origin');
  });
});
