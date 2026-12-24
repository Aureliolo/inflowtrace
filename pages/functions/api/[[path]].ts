import { WORKER_PATHS } from '../../../src/worker/routes.ts';

interface Context {
  request: Request;
  env: { RELAYER: { fetch: (request: Request) => Promise<Response> } };
}

export function onRequest({ request, env }: Context): Promise<Response> {
  const url = new URL(request.url);
  url.pathname = url.pathname.slice('/api'.length);
  if (!WORKER_PATHS.includes(url.pathname)) return Promise.resolve(new Response('Not found.', { status: 404 }));
  return env.RELAYER.fetch(new Request(url, request));
}
